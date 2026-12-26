'use strict';

const { db, asegurarFilasDeStock } = require('./db');

/**
 * Motivos permitidos por tipo de movimiento.
 * Todo movimiento necesita un motivo: no existe el "cambio de stock porque si".
 */
const MOTIVOS = {
  entrada: [
    { codigo: 'compra',                nombre: 'Compra / recepción' },
    { codigo: 'devolucion_cliente',    nombre: 'Devolución de cliente' },
    { codigo: 'transferencia_entrada', nombre: 'Transferencia de entrada', solo_sistema: true },
    { codigo: 'sobrante_inventario',   nombre: 'Sobrante de inventario' },
  ],
  salida: [
    { codigo: 'venta',                 nombre: 'Venta' },
    { codigo: 'pedido',                nombre: 'Pedido / entrega en obra' },
    { codigo: 'transferencia_salida',  nombre: 'Transferencia de salida', solo_sistema: true },
    { codigo: 'consumo_interno',       nombre: 'Consumo interno' },
    { codigo: 'devolucion_proveedor',  nombre: 'Devolución a proveedor' },
    { codigo: 'rotura',                nombre: 'Rotura' },
    { codigo: 'merma',                 nombre: 'Merma' },
    { codigo: 'perdida',               nombre: 'Pérdida / faltante' },
    { codigo: 'muestra',               nombre: 'Muestra' },
  ],
  ajuste: [
    { codigo: 'inventario',            nombre: 'Recuento físico' },
    { codigo: 'correccion_carga',      nombre: 'Corrección de carga' },
  ],
};

const TIPOS = Object.keys(MOTIVOS);

function motivoValido(tipo, motivo) {
  return (MOTIVOS[tipo] || []).some((m) => m.codigo === motivo);
}

/** Los motivos de transferencia los genera el sistema, no se eligen a mano. */
function motivoDeSistema(tipo, motivo) {
  return (MOTIVOS[tipo] || []).some((m) => m.codigo === motivo && m.solo_sistema);
}

function redondear(n) {
  return Math.round(n * 10000) / 10000;
}

/**
 * Convierte una cantidad expresada en bultos a la unidad de stock del producto.
 * Esta es LA regla que evita el error clasico de mezclar "1 caja" con "1 unidad".
 */
function aUnidadDeStock(producto, cantidad, ingresadaEn) {
  // Vacio no es cero: en un ajuste, tomarlo como cero dejaba el stock en cero
  const n = cantidad === null || cantidad === undefined || cantidad === '' ? NaN : Number(cantidad);
  if (!Number.isFinite(n)) throw new Error('La cantidad no es un número válido');
  if (ingresadaEn === 'bulto') {
    const porBulto = Number(producto.unidades_por_bulto) || 1;
    if (porBulto <= 0) throw new Error('El producto tiene unidades por bulto inválidas');
    return redondear(n * porBulto);
  }
  return redondear(n);
}

// ---------- consultas base ----------

const getProducto = db.prepare('SELECT * FROM productos WHERE id = ?');
const getDeposito = db.prepare('SELECT * FROM depositos WHERE id = ? AND activo = 1');
const getStock = db.prepare(
  'SELECT * FROM stock_deposito WHERE producto_id = ? AND deposito_id = ?'
);

const insMovimiento = db.prepare(`
  INSERT INTO movimientos
    (fecha, producto_id, deposito_id, tipo, motivo, cantidad, unidad,
     stock_anterior, stock_posterior, documento, proveedor, responsable,
     costo_unitario, observaciones, transferencia_id)
  VALUES
    (@fecha, @producto_id, @deposito_id, @tipo, @motivo, @cantidad, @unidad,
     @stock_anterior, @stock_posterior, @documento, @proveedor, @responsable,
     @costo_unitario, @observaciones, @transferencia_id)
`);

const updStock = db.prepare(`
  UPDATE stock_deposito
     SET stock_actual = @stock,
         fecha_ultimo_movimiento = @fecha
   WHERE producto_id = @producto_id AND deposito_id = @deposito_id
`);

const updCostoProducto = db.prepare(`
  UPDATE productos
     SET ultimo_costo = COALESCE(@costo, ultimo_costo),
         fecha_ultima_compra = @fecha,
         actualizado_en = datetime('now','localtime')
   WHERE id = @id
`);

const { ahora } = require('./fechas');

/**
 * Nucleo: aplica un movimiento sobre el stock de UN deposito.
 * Se usa desde registrarMovimiento y desde registrarTransferencia.
 * Tiene que llamarse siempre dentro de una transaccion de SQLite.
 */
function aplicarMovimiento(mov, opciones = {}) {
  const p = getProducto.get(mov.producto_id);
  if (!p) throw new Error('El producto no existe');

  const d = getDeposito.get(mov.deposito_id);
  if (!d) throw new Error('El depósito no existe o está inactivo');

  if (!TIPOS.includes(mov.tipo)) throw new Error(`Tipo de movimiento inválido: ${mov.tipo}`);
  if (!motivoValido(mov.tipo, mov.motivo)) {
    throw new Error(`El motivo "${mov.motivo}" no es válido para un movimiento de ${mov.tipo}`);
  }
  if (motivoDeSistema(mov.tipo, mov.motivo) && !opciones.desdeTransferencia) {
    throw new Error('Las transferencias se registran desde la pantalla de transferencias, no como movimiento suelto');
  }

  asegurarFilasDeStock(p.id);
  const s = getStock.get(p.id, d.id);
  if (!s) throw new Error('No hay ficha de stock para ese producto en ese depósito');
  if (!s.se_maneja && mov.tipo !== 'entrada') {
    throw new Error(`"${p.nombre}" no se maneja en ${d.nombre}`);
  }

  const cantidadStock = aUnidadDeStock(p, mov.cantidad, mov.ingresada_en || 'unidad');
  const stockAnterior = redondear(Number(s.stock_actual));

  let delta;
  let stockPosterior;

  if (mov.tipo === 'ajuste') {
    // En un ajuste, "cantidad" es el stock fisico contado: se fija ese valor.
    if (cantidadStock < 0) throw new Error('El stock contado no puede ser negativo');
    stockPosterior = cantidadStock;
    delta = redondear(stockPosterior - stockAnterior);
    if (delta === 0) {
      throw new Error('El recuento coincide con el stock registrado: no hay ajuste que hacer');
    }
  } else {
    if (cantidadStock <= 0) throw new Error('La cantidad debe ser mayor a cero');
    delta = mov.tipo === 'entrada' ? cantidadStock : -cantidadStock;
    stockPosterior = redondear(stockAnterior + delta);
  }

  if (stockPosterior < 0) {
    throw new Error(
      `Stock insuficiente en ${d.nombre}: hay ${stockAnterior} ${p.unidad} ` +
      `y se intentan sacar ${cantidadStock} ${p.unidad}`
    );
  }

  const fecha = mov.fecha || ahora();

  const info = insMovimiento.run({
    fecha,
    producto_id: p.id,
    deposito_id: d.id,
    tipo: mov.tipo,
    motivo: mov.motivo,
    cantidad: delta,
    unidad: p.unidad,
    stock_anterior: stockAnterior,
    stock_posterior: stockPosterior,
    documento: mov.documento || null,
    proveedor: mov.proveedor || null,
    responsable: mov.responsable || null,
    costo_unitario: mov.costo_unitario != null ? Number(mov.costo_unitario) : null,
    observaciones: mov.observaciones || null,
    transferencia_id: mov.transferencia_id || null,
  });

  updStock.run({ producto_id: p.id, deposito_id: d.id, stock: stockPosterior, fecha });

  // El costo es del producto, no del local: una compra lo actualiza para los dos.
  if (mov.tipo === 'entrada' && mov.motivo === 'compra') {
    updCostoProducto.run({
      id: p.id,
      costo: mov.costo_unitario != null ? Number(mov.costo_unitario) : null,
      fecha,
    });
  }

  // Si el local no manejaba el articulo y le entro mercaderia, pasa a manejarlo.
  if (!s.se_maneja && mov.tipo === 'entrada') {
    db.prepare('UPDATE stock_deposito SET se_maneja = 1 WHERE producto_id = ? AND deposito_id = ?')
      .run(p.id, d.id);
  }

  return {
    movimiento_id: info.lastInsertRowid,
    producto: p.nombre,
    deposito: d.nombre,
    stock_anterior: stockAnterior,
    stock_posterior: stockPosterior,
    delta,
    unidad: p.unidad,
  };
}

const registrarMovimiento = db.transaction((mov) => aplicarMovimiento(mov));

/**
 * Transferencia entre locales. Son DOS movimientos hermanos que se graban
 * juntos o no se graban: si la salida no da por falta de stock, no queda
 * mercaderia colgada en el aire.
 */
const registrarTransferencia = db.transaction((t) => {
  const origen = Number(t.deposito_origen);
  const destino = Number(t.deposito_destino);

  if (!origen || !destino) throw new Error('Hay que elegir el depósito de origen y el de destino');
  if (origen === destino) throw new Error('El origen y el destino no pueden ser el mismo depósito');

  const dOrigen = getDeposito.get(origen);
  const dDestino = getDeposito.get(destino);
  if (!dOrigen || !dDestino) throw new Error('Alguno de los depósitos no existe o está inactivo');

  // Id compartido por los dos lados. Se arma con el ultimo id de movimiento
  // para no depender del reloj.
  const ultimo = db.prepare('SELECT COALESCE(MAX(id),0) AS n FROM movimientos').get().n;
  const transferenciaId = `TR-${String(ultimo + 1).padStart(6, '0')}`;
  const fecha = t.fecha || ahora();

  const comun = {
    producto_id: Number(t.producto_id),
    cantidad: t.cantidad,
    ingresada_en: t.ingresada_en,
    documento: t.documento || transferenciaId,
    responsable: t.responsable,
    observaciones: t.observaciones,
    transferencia_id: transferenciaId,
    fecha,
  };

  // Primero la salida: si no hay stock, todo se cae aca y no se graba nada.
  const salida = aplicarMovimiento(
    { ...comun, deposito_id: origen, tipo: 'salida', motivo: 'transferencia_salida',
      proveedor: `Hacia ${dDestino.nombre}` },
    { desdeTransferencia: true }
  );

  const entrada = aplicarMovimiento(
    { ...comun, deposito_id: destino, tipo: 'entrada', motivo: 'transferencia_entrada',
      proveedor: `Desde ${dOrigen.nombre}` },
    { desdeTransferencia: true }
  );

  return { transferencia_id: transferenciaId, salida, entrada };
});

module.exports = {
  MOTIVOS,
  TIPOS,
  registrarMovimiento,
  registrarTransferencia,
  aUnidadDeStock,
  redondear,
};
