'use strict';

/**
 * Presupuestos y ventas.
 *
 * La diferencia entre los dos es una sola, pero es la importante:
 *   - El PRESUPUESTO es una promesa. No toca el stock.
 *   - La VENTA es un hecho. Descuenta el stock y deja movimientos en el kardex.
 *
 * Por eso comparten tabla y estructura: un presupuesto aceptado se convierte
 * en venta sin volver a cargar nada.
 */

const { db } = require('./db');
const { registrarMovimiento, redondear } = require('./stock');
const ctacte = require('./ctacte');
const cheques = require('./cheques');

const CUENTA_CORRIENTE = 'Cuenta corriente';
const CHEQUE = 'Cheque';
const FORMAS_DE_VENTA = [...ctacte.FORMAS_DE_PAGO, CUENTA_CORRIENTE];

const VALIDEZ_POR_DEFECTO = 15;

const CONDICIONES_POR_DEFECTO = [
  'Los precios están expresados en pesos argentinos (ARS) e incluyen IVA.',
  'El presupuesto tiene una validez de {validez} días corridos desde la fecha de emisión.',
  'Formas de pago aceptadas: efectivo, transferencia bancaria, tarjetas de débito/crédito y QR.',
  'Los precios podrán ajustarse ante variaciones significativas de costos una vez vencida la validez de la oferta.',
];

const { ahora } = require('./fechas');

function limpiar(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

/** El proximo numero de este tipo de documento EN ESTE LOCAL. */
function proximoNumero(tipo, depositoId) {
  const fila = db.prepare(
    'SELECT COALESCE(MAX(numero), 0) AS n FROM documentos WHERE tipo = ? AND deposito_id = ?'
  ).get(tipo, depositoId);
  return fila.n + 1;
}

/**
 * Prepara los renglones: resuelve producto, unidad y precio, y calcula subtotales.
 * Si el renglon trae producto_id, hereda nombre, unidad y precio de venta salvo
 * que se hayan escrito a mano.
 */
function prepararItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('El documento tiene que tener al menos un renglón');
  }

  const getProducto = db.prepare('SELECT * FROM productos WHERE id = ?');
  const preparados = [];

  items.forEach((it, i) => {
    const cantidad = Number(it.cantidad);
    if (!Number.isFinite(cantidad) || cantidad <= 0) {
      throw new Error(`El renglón ${i + 1} tiene una cantidad inválida`);
    }

    const productoId = it.producto_id ? Number(it.producto_id) : null;
    let p = null;
    if (productoId) {
      p = getProducto.get(productoId);
      if (!p) throw new Error(`El producto del renglón ${i + 1} no existe`);
    }

    const descripcion = limpiar(it.descripcion) || (p ? p.nombre : null);
    if (!descripcion) throw new Error(`El renglón ${i + 1} no tiene descripción`);

    const ingresadaEn = it.ingresada_en === 'bulto' ? 'bulto' : 'unidad';
    const unidad = limpiar(it.unidad) || (p ? p.unidad : 'un');

    // El precio unitario es SIEMPRE por la unidad en que se expresa la cantidad.
    // Si se vende por bulto, el precio del bulto = precio unitario x unidades por bulto.
    let precio = it.precio_unitario !== undefined && it.precio_unitario !== null && it.precio_unitario !== ''
      ? Number(it.precio_unitario)
      : null;
    if (precio === null && p) {
      // Muchos productos se cargan solo con el costo: sin precio no se vende a $ 0, se avisa
      const base = Number(p.precio_venta) || 0;
      if (!(base > 0)) throw new Error(`"${p.nombre}" no tiene precio de venta cargado: escribí a cuánto va`);
      precio = ingresadaEn === 'bulto' ? base * Number(p.unidades_por_bulto || 1) : base;
    }
    if (!Number.isFinite(precio) || precio < 0) {
      throw new Error(`El renglón ${i + 1} no tiene un precio válido`);
    }
    if (cantidad > 1e9 || cantidad * precio > 1e12) {
      throw new Error(`El renglón ${i + 1} tiene una cantidad o un precio demasiado grande`);
    }

    preparados.push({
      orden: i,
      producto_id: productoId,
      descripcion,
      detalle: limpiar(it.detalle) || (p ? p.presentacion : null),
      cantidad: redondear(cantidad),
      unidad,
      ingresada_en: ingresadaEn,
      precio_unitario: redondear(precio),
      subtotal: redondear(cantidad * precio),
    });
  });

  return preparados;
}

const insDocumento = db.prepare(`
  INSERT INTO documentos
    (tipo, numero, deposito_id, fecha, cliente_id, cliente_nombre, estado,
     validez_dias, forma_pago, total, observaciones, responsable, presupuesto_id)
  VALUES
    (@tipo, @numero, @deposito_id, @fecha, @cliente_id, @cliente_nombre, @estado,
     @validez_dias, @forma_pago, @total, @observaciones, @responsable, @presupuesto_id)
`);

const insItem = db.prepare(`
  INSERT INTO documento_items
    (documento_id, orden, producto_id, descripcion, detalle, cantidad, unidad,
     ingresada_en, precio_unitario, subtotal)
  VALUES
    (@documento_id, @orden, @producto_id, @descripcion, @detalle, @cantidad, @unidad,
     @ingresada_en, @precio_unitario, @subtotal)
`);

/** Busca o crea el cliente por nombre. Un cliente ocasional no necesita ficha. */
function resolverCliente(datos) {
  const nombre = limpiar(datos.cliente_nombre) || limpiar(datos.cliente);
  if (!nombre) throw new Error('Hay que poner a nombre de quién va el documento');

  if (datos.cliente_id) {
    const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(datos.cliente_id));
    if (c) return { id: c.id, nombre: c.nombre };
  }

  // Si ya existe uno con ese nombre exacto, lo reutiliza en vez de duplicarlo
  const existente = db.prepare('SELECT * FROM clientes WHERE nombre = ? COLLATE NOCASE').get(nombre);
  if (existente) return { id: existente.id, nombre: existente.nombre };

  if (datos.guardar_cliente) {
    const info = db.prepare(
      'INSERT INTO clientes (nombre, cuit, telefono, email, direccion) VALUES (?,?,?,?,?)'
    ).run(nombre, limpiar(datos.cuit), limpiar(datos.telefono), limpiar(datos.email), limpiar(datos.direccion));
    return { id: info.lastInsertRowid, nombre };
  }

  return { id: null, nombre };
}

/**
 * Crea un presupuesto. No toca el stock: es una cotizacion.
 */
const crearPresupuesto = db.transaction((datos) => {
  const depositoId = Number(datos.deposito_id);
  const d = db.prepare('SELECT * FROM depositos WHERE id = ? AND activo = 1').get(depositoId);
  if (!d) throw new Error('Hay que elegir en qué local se emite el presupuesto');

  const cliente = resolverCliente(datos);
  const items = prepararItems(datos.items);
  const total = redondear(items.reduce((a, it) => a + it.subtotal, 0));

  const info = insDocumento.run({
    tipo: 'presupuesto',
    numero: proximoNumero('presupuesto', depositoId),
    deposito_id: depositoId,
    fecha: datos.fecha || ahora(),
    cliente_id: cliente.id,
    cliente_nombre: cliente.nombre,
    estado: 'emitido',
    validez_dias: Math.min(365, Math.max(1, Math.round(Number(datos.validez_dias)) || VALIDEZ_POR_DEFECTO)),
    forma_pago: limpiar(datos.forma_pago) || 'Efectivo · Transferencia · Tarjetas · QR',
    total,
    observaciones: limpiar(datos.observaciones),
    responsable: limpiar(datos.responsable),
    presupuesto_id: null,
  });

  const id = info.lastInsertRowid;
  for (const it of items) insItem.run({ ...it, documento_id: id });

  return { id, tipo: 'presupuesto', total };
});

/**
 * Registra una venta: crea el documento Y descuenta el stock de cada renglon
 * que tenga producto. Todo en una transaccion: si un renglon no tiene stock,
 * no se vende nada y no queda documento colgado.
 */
const crearVenta = db.transaction((datos) => {
  const depositoId = Number(datos.deposito_id);
  const d = db.prepare('SELECT * FROM depositos WHERE id = ? AND activo = 1').get(depositoId);
  if (!d) throw new Error('Hay que elegir en qué local se hace la venta');

  // Fiar es a nombre de alguien: una venta en cuenta corriente necesita un
  // cliente con ficha, porque el cargo se anota en SU cuenta.
  const enCuenta = limpiar(datos.forma_pago) === CUENTA_CORRIENTE;
  if (enCuenta) {
    const nombre = limpiar(datos.cliente_nombre);
    if (!nombre || /^consumidor final$/i.test(nombre)) {
      throw new Error('Para vender en cuenta corriente hay que poner el nombre del cliente');
    }
  }

  const cliente = resolverCliente({
    ...datos,
    cliente_nombre: datos.cliente_nombre || 'Consumidor final',
    guardar_cliente: datos.guardar_cliente || enCuenta,
  });
  const items = prepararItems(datos.items);
  const total = redondear(items.reduce((a, it) => a + it.subtotal, 0));
  const numero = proximoNumero('venta', depositoId);

  const conCheque = limpiar(datos.forma_pago) === CHEQUE;
  const datosCheque = datos.cheque || {};
  if (conCheque && (!limpiar(datosCheque.numero) || !limpiar(datosCheque.banco) || !limpiar(datosCheque.fecha_cobro))) {
    throw new Error('Para cobrar con cheque hacen falta el número, el banco y la fecha de cobro');
  }

  const entrega = enCuenta && datos.entrega !== undefined && datos.entrega !== '' ? Number(datos.entrega) : 0;
  if (enCuenta) {
    if (!(total > 0)) throw new Error('Una venta en cuenta corriente tiene que tener un total mayor a cero');
    if (!Number.isFinite(entrega) || entrega < 0) throw new Error('La entrega no es un importe válido');
    if (entrega > total) throw new Error('La entrega no puede ser mayor al total de la venta');
  }
  const fecha = datos.fecha || ahora();

  const info = insDocumento.run({
    tipo: 'venta',
    numero,
    deposito_id: depositoId,
    fecha,
    cliente_id: cliente.id,
    cliente_nombre: cliente.nombre,
    estado: 'emitida',
    validez_dias: null,
    forma_pago: limpiar(datos.forma_pago),
    total,
    observaciones: limpiar(datos.observaciones),
    responsable: limpiar(datos.responsable),
    presupuesto_id: datos.presupuesto_id ? Number(datos.presupuesto_id) : null,
  });

  const id = info.lastInsertRowid;
  const comprobante = `V-${d.codigo}-${String(numero).padStart(6, '0')}`;

  for (const it of items) {
    insItem.run({ ...it, documento_id: id });

    // Solo se descuenta lo que existe en el maestro. Un renglon escrito a mano
    // (un flete, una mano de obra) no mueve stock.
    if (it.producto_id) {
      registrarMovimiento({
        producto_id: it.producto_id,
        deposito_id: depositoId,
        tipo: 'salida',
        motivo: 'venta',
        cantidad: it.cantidad,
        ingresada_en: it.ingresada_en,
        documento: comprobante,
        proveedor: cliente.nombre,
        responsable: limpiar(datos.responsable),
        fecha,
      });
    }
  }

  if (conCheque && limpiar(datosCheque.importe) !== null && Number(datosCheque.importe) < total - 0.005) {
    throw new Error('El cheque es por menos que la venta. Anotala en cuenta corriente y cargá el cheque como pago: así queda lo que falta');
  }

  // Cobrada con cheque: queda en Cheques, en cartera, y aparece en el calendario
  if (conCheque) {
    cheques.crearCheque({
      tipo: 'recibido',
      numero: datosCheque.numero,
      banco: datosCheque.banco,
      importe: limpiar(datosCheque.importe) ?? total,
      fecha_cobro: datosCheque.fecha_cobro,
      contraparte: limpiar(datosCheque.contraparte) || cliente.nombre,
      cliente_id: cliente.id,
      deposito_id: depositoId,
      documento_id: id,
      observaciones: `Venta N° ${String(numero).padStart(3, '0')} · ${d.nombre}`,
    });
  }

  // En cuenta corriente: el total queda cargado en la cuenta del cliente. Si
  // dejo una entrega, entra como pago en el mismo momento.
  let saldo = null;
  if (enCuenta) {
    // El cliente de cuenta corriente queda en la sucursal donde se le fio por primera vez
    db.prepare('UPDATE clientes SET deposito_id = ? WHERE id = ? AND deposito_id IS NULL').run(depositoId, cliente.id);
    ctacte.registrarCargo(cliente.id, {
      concepto: `Venta N° ${String(numero).padStart(3, '0')} · ${d.nombre}`,
      items: items.filter((it) => it.subtotal > 0).map((it) => ({
        producto_id: it.producto_id, descripcion: it.descripcion, cantidad: it.cantidad, unidad: it.unidad,
        ingresada_en: it.ingresada_en, precio_unitario: it.precio_unitario,
      })),
      documento_id: id,
      deposito_id: depositoId,
      fecha_exacta: fecha,
      responsable: limpiar(datos.responsable),
    });
    if (entrega > 0) {
      const formaEntrega = limpiar(datos.entrega_forma) || 'Efectivo';
      if (formaEntrega === 'Cheque') {
        throw new Error('Una entrega con cheque se carga después, desde la cuenta del cliente, con los datos del cheque');
      }
      ctacte.registrarPago(cliente.id, {
        concepto: `Entrega al retirar · Venta N° ${String(numero).padStart(3, '0')} · ${formaEntrega}`,
        importe: entrega,
        forma_pago: formaEntrega,
        documento_id: id,
        deposito_id: depositoId,
        fecha_exacta: fecha,
        responsable: limpiar(datos.responsable),
      });
    }
    saldo = ctacte.saldoDe(cliente.id);
  }

  return { id, tipo: 'venta', numero, comprobante, total, saldo_cuenta: saldo };
});

/**
 * Convierte un presupuesto aceptado en venta, con los mismos renglones.
 */
const convertirEnVenta = db.transaction((presupuestoId, extra = {}) => {
  const p = db.prepare("SELECT * FROM documentos WHERE id = ? AND tipo = 'presupuesto'").get(presupuestoId);
  if (!p) throw new Error('El presupuesto no existe');
  if (p.estado === 'anulado') throw new Error('El presupuesto está anulado');
  if (p.venta_id) {
    const v = db.prepare('SELECT numero FROM documentos WHERE id = ?').get(p.venta_id);
    throw new Error(`Este presupuesto ya se convirtió en la venta N° ${v ? v.numero : p.venta_id}`);
  }

  const items = db.prepare('SELECT * FROM documento_items WHERE documento_id = ? ORDER BY orden')
    .all(presupuestoId);

  const venta = crearVenta({
    deposito_id: extra.deposito_id || p.deposito_id,
    cliente_id: p.cliente_id,
    cliente_nombre: p.cliente_nombre,
    // El presupuesto dice las formas que se aceptan, no con cual pago
    forma_pago: extra.forma_pago || (FORMAS_DE_VENTA.includes(p.forma_pago) ? p.forma_pago : null),
    cheque: extra.cheque,
    entrega: extra.entrega,
    entrega_forma: extra.entrega_forma,
    responsable: extra.responsable || p.responsable,
    observaciones: extra.observaciones || `Generada desde el presupuesto N° ${p.numero}`,
    presupuesto_id: p.id,
    items: items.map((it) => ({
      producto_id: it.producto_id,
      descripcion: it.descripcion,
      detalle: it.detalle,
      cantidad: it.cantidad,
      unidad: it.unidad,
      ingresada_en: it.ingresada_en,
      precio_unitario: it.precio_unitario,
    })),
  });

  db.prepare("UPDATE documentos SET estado = 'aceptado', venta_id = ? WHERE id = ?")
    .run(venta.id, p.id);

  return venta;
});

/**
 * Lo que salio del deposito con esta venta, en unidades de stock. Se lee del
 * kardex y no de los renglones: si despues se corrigio cuantas unidades trae el
 * bulto, tienen que volver las que salieron ese dia.
 */
function salidasDeVenta(doc, comprobante) {
  return db.prepare(`
    SELECT producto_id, SUM(-cantidad) AS cantidad FROM movimientos
     WHERE documento = ? AND deposito_id = ? AND tipo = 'salida' AND motivo = 'venta' AND fecha = ?
     GROUP BY producto_id ORDER BY MIN(id)
  `).all(comprobante, doc.deposito_id, doc.fecha);
}

/** Anula un documento. Una venta anulada devuelve el stock al depósito. */
const anularDocumento = db.transaction((id, motivo, quien) => {
  const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(id);
  if (!doc) throw new Error('El documento no existe');
  if (doc.estado === 'anulado' || doc.estado === 'anulada') {
    throw new Error('El documento ya estaba anulado');
  }

  let chequeQueQueda = null;
  if (doc.tipo === 'venta') {
    const dep = db.prepare('SELECT codigo FROM depositos WHERE id = ?').get(doc.deposito_id);
    const comprobante = `V-${dep.codigo}-${String(doc.numero).padStart(6, '0')}`;
    for (const it of salidasDeVenta(doc, comprobante)) {
      registrarMovimiento({
        producto_id: it.producto_id,
        deposito_id: doc.deposito_id,
        tipo: 'entrada',
        motivo: 'devolucion_cliente',
        cantidad: it.cantidad,
        documento: `ANULA ${comprobante}`,
        proveedor: doc.cliente_nombre,
        observaciones: motivo || 'Anulación de venta',
        responsable: quien || null,
      });
    }
    // El cheque con que se cobro: si sigue en cartera se le devuelve al cliente.
    // Si ya se deposito, se cobro o se endoso, queda y hay que arreglarlo a mano.
    for (const ch of db.prepare("SELECT * FROM cheques WHERE documento_id = ? AND tipo = 'recibido'").all(id)) {
      if (ch.estado === 'en_cartera') cheques.eliminarCheque(ch.id);
      else chequeQueQueda = { numero: ch.numero, banco: ch.banco, estado: ch.estado };
    }
    // Si se habia fiado, el cargo deja de contar en la cuenta del cliente.
    // Una entrega que haya dejado queda como saldo a favor: esa plata entro.
    ctacte.anularCargoDeDocumento(id, motivo, quien);
    db.prepare("UPDATE documentos SET estado = 'anulada' WHERE id = ?").run(id);
    // Si venia de un presupuesto, ese presupuesto vuelve a quedar disponible
    if (doc.presupuesto_id) {
      db.prepare("UPDATE documentos SET estado = 'emitido', venta_id = NULL WHERE id = ?")
        .run(doc.presupuesto_id);
    }
  } else {
    db.prepare("UPDATE documentos SET estado = 'anulado' WHERE id = ?").run(id);
  }

  return { id, estado: doc.tipo === 'venta' ? 'anulada' : 'anulado', cheque: chequeQueQueda };
});

/** Documento completo, listo para mostrar o imprimir. */
function obtenerDocumento(id) {
  const doc = db.prepare(`
    SELECT d.*, dep.nombre AS deposito_nombre, dep.codigo AS deposito_codigo,
           dep.direccion AS deposito_direccion, dep.telefono AS deposito_telefono
      FROM documentos d JOIN depositos dep ON dep.id = d.deposito_id
     WHERE d.id = ?
  `).get(id);
  if (!doc) return null;

  doc.items = db.prepare(`
    SELECT i.*, p.sku
      FROM documento_items i
      LEFT JOIN productos p ON p.id = i.producto_id
     WHERE i.documento_id = ? ORDER BY i.orden
  `).all(id);

  doc.cliente = doc.cliente_id
    ? db.prepare('SELECT * FROM clientes WHERE id = ?').get(doc.cliente_id)
    : null;

  doc.condiciones = CONDICIONES_POR_DEFECTO.map((c) =>
    c.replace('{validez}', String(doc.validez_dias || VALIDEZ_POR_DEFECTO)));

  // Numero visible: "001" del local que corresponde
  doc.numero_texto = String(doc.numero).padStart(3, '0');

  if (doc.venta_id) {
    doc.venta = db.prepare('SELECT id, numero, fecha FROM documentos WHERE id = ?').get(doc.venta_id);
  }
  if (doc.presupuesto_id) {
    doc.presupuesto = db.prepare('SELECT id, numero, fecha FROM documentos WHERE id = ?').get(doc.presupuesto_id);
  }

  doc.cheque = db.prepare('SELECT id, numero, banco, importe, fecha_cobro, estado FROM cheques WHERE documento_id = ?').get(doc.id) || null;

  // Venta fiada: cuanto dejo de entrega y cuanto debe hoy el cliente en total
  if (doc.tipo === 'venta' && doc.forma_pago === CUENTA_CORRIENTE && doc.cliente_id) {
    const entrega = db.prepare(`
      SELECT COALESCE(SUM(importe), 0) AS n FROM cc_movimientos
       WHERE documento_id = ? AND tipo = 'pago' AND anulado = 0
    `).get(doc.id).n;
    doc.cuenta = { entrega, saldo: ctacte.saldoDe(doc.cliente_id) };
  }

  return doc;
}

/** Marca como vencidos los presupuestos que pasaron su validez. */
function vencerPresupuestos() {
  const vencido = `tipo = 'presupuesto' AND estado = 'emitido'
       AND date(fecha, '+' || COALESCE(validez_dias, 15) || ' days') < date('now','localtime')`;
  // Se llama al abrir cada listado: se mira antes, para no pedir turno de escritura por nada
  if (!db.prepare(`SELECT 1 FROM documentos WHERE ${vencido} LIMIT 1`).get()) return 0;
  return db.prepare(`UPDATE documentos SET estado = 'vencido' WHERE ${vencido}`).run().changes;
}

module.exports = {
  crearPresupuesto,
  crearVenta,
  convertirEnVenta,
  anularDocumento,
  obtenerDocumento,
  vencerPresupuestos,
  proximoNumero,
  VALIDEZ_POR_DEFECTO,
  CUENTA_CORRIENTE,
};
