'use strict';

/**
 * Cuenta corriente de clientes (el fiado y las obras).
 *
 * La deuda se lleva en MERCADERIA, no en pesos:
 *
 *   CARGO: lo que el cliente se llevo, renglon por renglon (10 bolsas de
 *          cemento, 3 caños...). Lo que debe se calcula con el precio de
 *          venta de HOY: si sube el precio, sube la deuda.
 *   PAGO:  plata que trajo. Cancela mercaderia al precio del dia en que paga,
 *          empezando por lo mas viejo. Lo que cancelo ya no se actualiza.
 *
 * Lo que no es un producto (un flete, un cheque rechazado) queda con su
 * importe fijo. Si paga de mas, le queda saldo a favor, que se usa solo
 * cuando se lleve algo nuevo.
 *
 * Nada se borra: un renglon mal cargado se ANULA y queda a la vista quien lo
 * anulo y por que. Saldo positivo = el cliente debe. Negativo = tiene a favor.
 */

const { db } = require('./db');
const { ahora, hoy, fechaValida, mesQueViene } = require('./fechas');
const cheques = require('./cheques');

const FORMAS_DE_PAGO = ['Efectivo', 'Transferencia', 'Tarjeta de débito', 'Tarjeta de crédito', 'QR', 'Cheque'];
const CASI_CERO = 1e-6;

function limpiar(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

function redondear(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function importeValido(v) {
  const n = redondear(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error('El importe tiene que ser mayor a cero');
  if (n > 1e12) throw new Error('El importe es demasiado grande');
  return n;
}

/** Acepta "2026-11-16" (le pone la hora actual) o una fecha y hora completa. */
function fechaDeMovimiento(texto) {
  const t = limpiar(texto);
  if (!t) return ahora();
  const dia = t.slice(0, 10);
  if (!fechaValida(dia)) throw new Error('La fecha no es válida');
  if (dia > hoy()) throw new Error('La fecha no puede ser futura');
  return dia === hoy() ? ahora() : `${dia} 12:00:00`;
}

function clienteActivo(id) {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(id));
  if (!c) throw new Error('El cliente no existe');
  return c;
}

// ---------------- el valor de cada renglon, hoy ----------------

const qItemsPendientes = db.prepare(`
  SELECT i.*, m.fecha, m.concepto, p.precio_venta, p.unidades_por_bulto, p.nombre AS producto_nombre
    FROM cc_items i
    JOIN cc_movimientos m ON m.id = i.movimiento_id
    LEFT JOIN productos p ON p.id = i.producto_id
   WHERE i.cliente_id = ? AND m.anulado = 0 AND i.pendiente > ${CASI_CERO}
   ORDER BY m.fecha, m.id, i.orden, i.id
`);

/**
 * Precio unitario de un renglon HOY. Se actualiza en la misma proporcion que
 * el precio de lista del producto: si se vendio con descuento, el descuento
 * se respeta. Sin precio de venta cargado, queda el original. Si el producto
 * no tenia precio ese dia, el primero que se le cargue pasa a ser la base
 * (lo anota el disparador trg_cc_primer_precio): lo que se arreglo de palabra
 * no salta solo por completar la ficha, y de ahi en mas sigue a la lista.
 */
function precioDeHoy(it) {
  if (it.precio_fijo || !it.producto_id || !(Number(it.precio_venta) > 0)) return Number(it.precio_original);
  const lista = Number(it.precio_venta) * (it.ingresada_en === 'bulto' ? Number(it.unidades_por_bulto || 1) : 1);
  if (!(Number(it.precio_lista) > 0)) return Number(it.precio_original);
  return Number(it.precio_original) * lista / Number(it.precio_lista);
}

/** Plata de pagos que todavia no cancelo nada (saldo a favor). */
function creditoDe(clienteId) {
  const f = db.prepare(`
    SELECT COALESCE(SUM(m.importe), 0) - COALESCE((
             SELECT SUM(a.importe) FROM cc_aplicaciones a
               JOIN cc_movimientos p ON p.id = a.pago_id
              WHERE p.cliente_id = @c AND p.anulado = 0), 0) AS credito
      FROM cc_movimientos m
     WHERE m.cliente_id = @c AND m.tipo = 'pago' AND m.anulado = 0
  `).get({ c: Number(clienteId) });
  return redondear(f.credito);
}

/** Lo que debe hoy, renglon por renglon, con el precio de hoy. */
function pendientesDe(clienteId) {
  return qItemsPendientes.all(Number(clienteId)).map((it) => {
    const precio = precioDeHoy(it);
    return {
      id: it.id,
      movimiento_id: it.movimiento_id,
      fecha: it.fecha,
      concepto: it.concepto,
      producto_id: it.producto_id,
      descripcion: it.descripcion,
      unidad: it.ingresada_en === 'bulto' ? 'bulto' : it.unidad,
      cantidad: it.cantidad,
      pendiente: Math.round(it.pendiente * 10000) / 10000,
      precio_original: it.precio_original,
      precio_hoy: redondear(precio),
      importe_hoy: redondear(it.pendiente * precio),
      se_actualiza: !it.precio_fijo && !!it.producto_id,
    };
  });
}

function saldoDe(clienteId) {
  const deuda = pendientesDe(clienteId).reduce((a, p) => a + p.importe_hoy, 0);
  return redondear(deuda - creditoDe(clienteId));
}

// ---------------- aplicar pagos ----------------

const insAplicacion = db.prepare('INSERT INTO cc_aplicaciones (pago_id, item_id, cantidad, importe, fecha) VALUES (?,?,?,?,?)');
const updPendiente = db.prepare('UPDATE cc_items SET pendiente = MAX(0, pendiente - ?) WHERE id = ?');

/** Usa `monto` del pago para cancelar lo mas viejo, al precio de hoy. Devuelve lo que sobro. */
function aplicar(pagoId, clienteId, monto) {
  let resto = redondear(monto);
  const fecha = ahora();
  for (const it of qItemsPendientes.all(Number(clienteId))) {
    if (resto <= 0.004) break;
    const precio = precioDeHoy(it);
    if (!(precio > 0)) continue;
    const deuda = redondear(it.pendiente * precio);
    if (resto >= deuda - 0.004) {
      insAplicacion.run(pagoId, it.id, it.pendiente, deuda, fecha);
      updPendiente.run(it.pendiente, it.id);
      resto = redondear(resto - deuda);
    } else {
      const cantidad = resto / precio;
      insAplicacion.run(pagoId, it.id, cantidad, resto, fecha);
      updPendiente.run(cantidad, it.id);
      resto = 0;
    }
  }
  return resto;
}

/** El saldo a favor que haya se usa para cancelar lo que quede debiendo. */
function usarCredito(clienteId) {
  const pagos = db.prepare(`
    SELECT m.id, m.importe - COALESCE((SELECT SUM(a.importe) FROM cc_aplicaciones a WHERE a.pago_id = m.id), 0) AS libre
      FROM cc_movimientos m
     WHERE m.cliente_id = ? AND m.tipo = 'pago' AND m.anulado = 0
     ORDER BY m.fecha, m.id
  `).all(Number(clienteId));
  for (const p of pagos) {
    if (p.libre > 0.004) aplicar(p.id, clienteId, p.libre);
  }
}

/** Saca lo que cancelo un pago (o lo que se cancelo de un cargo) y devuelve lo pendiente. */
function deshacerAplicaciones(where, param) {
  const apl = db.prepare(`SELECT * FROM cc_aplicaciones WHERE ${where}`).all(param);
  const sumar = db.prepare('UPDATE cc_items SET pendiente = MIN(cantidad, pendiente + ?) WHERE id = ?');
  for (const a of apl) sumar.run(a.cantidad, a.item_id);
  db.prepare(`DELETE FROM cc_aplicaciones WHERE ${where}`).run(param);
}

// ---------------- movimientos ----------------

const insMovimiento = db.prepare(`
  INSERT INTO cc_movimientos
    (cliente_id, fecha, tipo, concepto, importe, forma_pago, documento_id, cheque_id,
     deposito_id, observaciones, responsable)
  VALUES
    (@cliente_id, @fecha, @tipo, @concepto, @importe, @forma_pago, @documento_id, @cheque_id,
     @deposito_id, @observaciones, @responsable)
`);

const insItem = db.prepare(`
  INSERT INTO cc_items (movimiento_id, cliente_id, orden, producto_id, descripcion, cantidad, unidad,
                        ingresada_en, precio_original, precio_lista, precio_fijo, pendiente)
  VALUES (@movimiento_id, @cliente_id, @orden, @producto_id, @descripcion, @cantidad, @unidad,
          @ingresada_en, @precio_original, @precio_lista, @precio_fijo, @cantidad)
`);

function obtenerMovimiento(id) {
  return db.prepare('SELECT * FROM cc_movimientos WHERE id = ?').get(id);
}

/**
 * Prepara los renglones de un cargo. Cada uno es un producto (se actualiza
 * con el precio) o algo con importe fijo (descripcion + precio_unitario, sin
 * producto).
 */
function prepararItems(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Cargá al menos un producto de lo que se llevó');
  const getProducto = db.prepare('SELECT * FROM productos WHERE id = ?');
  return items.map((it, i) => {
    const cantidad = Number(it.cantidad);
    if (!Number.isFinite(cantidad) || cantidad <= 0) throw new Error(`El renglón ${i + 1} tiene una cantidad inválida`);
    const ingresada = it.ingresada_en === 'bulto' ? 'bulto' : 'unidad';
    if (it.producto_id) {
      const p = getProducto.get(Number(it.producto_id));
      if (!p) throw new Error(`El producto del renglón ${i + 1} no existe`);
      const lista = Number(p.precio_venta) > 0
        ? Number(p.precio_venta) * (ingresada === 'bulto' ? Number(p.unidades_por_bulto || 1) : 1) : null;
      let precio = it.precio_unitario !== undefined && it.precio_unitario !== null && it.precio_unitario !== ''
        ? Number(it.precio_unitario) : null;
      if (precio === null) {
        if (!lista) throw new Error(`"${p.nombre}" no tiene precio de venta cargado: cargalo en la ficha del producto`);
        precio = lista;
      }
      if (!(precio >= 0)) throw new Error(`El renglón ${i + 1} no tiene un precio válido`);
      return {
        orden: i, producto_id: p.id, descripcion: limpiar(it.descripcion) || p.nombre, cantidad,
        unidad: limpiar(it.unidad) || p.unidad, ingresada_en: ingresada, precio_original: precio, precio_lista: lista, precio_fijo: 0,
      };
    }
    const descripcion = limpiar(it.descripcion);
    if (!descripcion) throw new Error(`Al renglón ${i + 1} le falta qué es`);
    const precio = importeValido(it.precio_unitario);
    return {
      orden: i, producto_id: null, descripcion, cantidad, unidad: limpiar(it.unidad) || 'un',
      ingresada_en: 'unidad', precio_original: precio, precio_lista: null, precio_fijo: 1,
    };
  });
}

/**
 * Anota lo que el cliente se llevo y quedo debiendo. Lo usa la venta en
 * cuenta corriente y tambien se carga a mano (lo que ya debia en el cuaderno).
 *
 * `datos.items` = renglones. Por compatibilidad, `datos.importe` sin items
 * es un solo renglon de importe fijo con el concepto.
 */
const registrarCargo = db.transaction((clienteId, datos) => {
  const c = clienteActivo(clienteId);
  let items;
  if (Array.isArray(datos.items) && datos.items.length) {
    items = prepararItems(datos.items);
  } else {
    const concepto = limpiar(datos.concepto);
    if (!concepto) throw new Error('Cargá al menos un producto de lo que se llevó');
    items = prepararItems([{ descripcion: concepto, cantidad: 1, precio_unitario: datos.importe }]);
  }
  const total = redondear(items.reduce((a, it) => a + it.cantidad * it.precio_original, 0));
  if (!(total > 0)) throw new Error('Lo que se llevó tiene que valer más de cero');
  const concepto = limpiar(datos.concepto) ||
    (items.length === 1 ? items[0].descripcion : `${items[0].descripcion} y ${items.length - 1} más`);

  const info = insMovimiento.run({
    cliente_id: c.id,
    fecha: datos.fecha_exacta || fechaDeMovimiento(datos.fecha),
    tipo: 'cargo',
    concepto,
    importe: total,
    forma_pago: null,
    documento_id: datos.documento_id ? Number(datos.documento_id) : null,
    cheque_id: null,
    deposito_id: datos.deposito_id ? Number(datos.deposito_id) : (c.deposito_id || null),
    observaciones: limpiar(datos.observaciones),
    responsable: limpiar(datos.responsable),
  });
  const movId = info.lastInsertRowid;
  for (const it of items) insItem.run({ ...it, movimiento_id: movId, cliente_id: c.id });
  // Si tenia plata a favor, se usa para esto que se llevo
  usarCredito(c.id);
  return { movimiento: obtenerMovimiento(movId), saldo: saldoDe(c.id) };
});

/**
 * Registra un pago y cancela con el lo mas viejo. Si paga con cheque y
 * vienen los datos del cheque, lo carga tambien en Cheques (recibido, en
 * cartera) y los deja vinculados.
 */
const registrarPago = db.transaction((clienteId, datos) => {
  const c = clienteActivo(clienteId);
  const importe = importeValido(datos.importe);
  const forma = limpiar(datos.forma_pago) || 'Efectivo';
  if (!FORMAS_DE_PAGO.includes(forma)) throw new Error(`Forma de pago desconocida: ${forma}`);
  const fecha = datos.fecha_exacta || fechaDeMovimiento(datos.fecha);

  let chequeId = null;
  let concepto = limpiar(datos.concepto) || `Pago · ${forma}`;

  if (forma === 'Cheque') {
    const ch = datos.cheque || {};
    if (!limpiar(ch.numero) || !limpiar(ch.banco) || !limpiar(ch.fecha_cobro)) {
      throw new Error('Para un pago con cheque hacen falta el número, el banco y la fecha de cobro');
    }
    const cheque = cheques.crearCheque({
      tipo: 'recibido',
      numero: ch.numero,
      banco: ch.banco,
      importe,
      fecha_emision: limpiar(ch.fecha_emision),
      fecha_cobro: ch.fecha_cobro,
      contraparte: limpiar(ch.contraparte) || c.nombre,
      cliente_id: c.id,
      deposito_id: datos.deposito_id,
      observaciones: 'Pago de cuenta corriente',
    });
    chequeId = cheque.id;
    if (!limpiar(datos.concepto)) concepto = `Pago · Cheque N° ${cheque.numero} ${cheque.banco}`;
  }

  const info = insMovimiento.run({
    cliente_id: c.id,
    fecha,
    tipo: 'pago',
    concepto,
    importe,
    forma_pago: forma,
    documento_id: datos.documento_id ? Number(datos.documento_id) : null,
    cheque_id: chequeId,
    deposito_id: datos.deposito_id ? Number(datos.deposito_id) : (c.deposito_id || null),
    observaciones: limpiar(datos.observaciones),
    responsable: limpiar(datos.responsable),
  });
  aplicar(info.lastInsertRowid, c.id, importe);
  return { movimiento: obtenerMovimiento(info.lastInsertRowid), saldo: saldoDe(c.id), cliente: c };
});

function marcarAnulado(m, motivo, quien) {
  db.prepare(`
    UPDATE cc_movimientos SET anulado = 1, anulado_en = ?, anulado_por = ?, anulado_motivo = ? WHERE id = ?
  `).run(ahora(), limpiar(quien), limpiar(motivo), m.id);
  if (m.tipo === 'pago') {
    deshacerAplicaciones('pago_id = ?', m.id);
  } else {
    // Lo que se habia pagado de este cargo vuelve a ser plata a favor
    deshacerAplicaciones('item_id IN (SELECT id FROM cc_items WHERE movimiento_id = ?)', m.id);
  }
  usarCredito(m.cliente_id);
}

/** Anula un renglon. No se borra: deja de contar en el saldo y queda tachado. */
const anularMovimiento = db.transaction((id, motivo, quien) => {
  const m = obtenerMovimiento(Number(id));
  if (!m) throw new Error('Ese movimiento no existe');
  if (m.anulado) throw new Error('Ese movimiento ya estaba anulado');
  if (m.tipo === 'cargo' && m.documento_id) {
    const doc = db.prepare('SELECT estado, numero FROM documentos WHERE id = ?').get(m.documento_id);
    if (doc && doc.estado !== 'anulada') {
      throw new Error(`Este cargo viene de la venta N° ${doc.numero}. Para sacarlo hay que anular la venta, así también vuelve el stock.`);
    }
  }
  if (m.cheque_id) {
    const ch = db.prepare('SELECT * FROM cheques WHERE id = ?').get(m.cheque_id);
    if (ch && !cheques.PENDIENTES.includes(ch.estado) && ch.estado !== 'rechazado') {
      throw new Error(`El cheque N° ${ch.numero} de este pago ya figura como ${ch.estado}. Un pago cobrado no se anula.`);
    }
    // La deuda ya volvio con el cargo del cheque: sacar ademas el pago la cobraria dos veces
    if (ch && ch.estado === 'rechazado' && recargaDe(ch, m)) {
      throw new Error(`El cheque N° ${ch.numero} de este pago ya figura rechazado y su importe ya se volvió a cargar en la cuenta. No hace falta anular el pago.`);
    }
    if (ch && cheques.PENDIENTES.includes(ch.estado)) {
      db.prepare('UPDATE cc_movimientos SET cheque_id = NULL WHERE id = ?').run(m.id);
      cheques.eliminarCheque(ch.id);
    }
  }
  marcarAnulado(m, motivo, quien);
  return { movimiento: obtenerMovimiento(m.id), saldo: saldoDe(m.cliente_id) };
});

const conceptoRechazo = (cheque) => `Cheque rechazado N° ${cheque.numero} ${cheque.banco}`;

function pagoConCheque(chequeId) {
  return db.prepare("SELECT * FROM cc_movimientos WHERE cheque_id = ? AND tipo = 'pago' AND anulado = 0").get(chequeId);
}

/**
 * El cargo con que volvio a la cuenta un cheque rechazado, si sigue en pie.
 * Se compara tambien el importe: un cargo a mano con el mismo texto no alcanza.
 */
function recargaDe(cheque, pago) {
  return db.prepare(
    "SELECT * FROM cc_movimientos WHERE cliente_id = ? AND tipo = 'cargo' AND anulado = 0 AND concepto = ? AND importe = ?"
  ).get(pago.cliente_id, conceptoRechazo(cheque), pago.importe);
}

/**
 * El cheque figuraba rechazado y al final se cobro (o se habia marcado por
 * error): el cargo que se le habia vuelto a hacer al cliente se anula.
 */
const chequeDejaDeEstarRechazado = db.transaction((cheque, quien) => {
  const pago = pagoConCheque(cheque.id);
  const recarga = pago && recargaDe(cheque, pago);
  if (!recarga) return null;
  marcarAnulado(recarga, 'El cheque dejó de figurar como rechazado', quien);
  return { importe: recarga.importe, saldo: saldoDe(pago.cliente_id) };
});

/**
 * Un cheque con el que se habia pagado la cuenta volvio rechazado: esa plata
 * no entro. Se anota como cargo nuevo de importe fijo (no se toca el pago
 * original) para que la historia se pueda leer.
 */
function chequeRechazado(cheque, quien) {
  const pago = pagoConCheque(cheque.id);
  if (!pago) return null;
  const concepto = conceptoRechazo(cheque);
  // Si ya se habia vuelto a cargar (lo marcaron rechazado, lo corrigieron y lo
  // marcaron de nuevo), no se le cobra dos veces el mismo cheque.
  if (recargaDe(cheque, pago)) return null;
  return registrarCargo(pago.cliente_id, {
    concepto,
    items: [{ descripcion: concepto, cantidad: 1, precio_unitario: pago.importe }],
    deposito_id: pago.deposito_id,
    responsable: quien,
    observaciones: 'Se vuelve a cargar el importe del pago que no se acreditó',
  });
}

/** Cuando se anula una venta en cuenta corriente, su cargo deja de contar. */
function anularCargoDeDocumento(documentoId, motivo, quien) {
  const cargos = db.prepare("SELECT * FROM cc_movimientos WHERE documento_id = ? AND tipo = 'cargo' AND anulado = 0")
    .all(Number(documentoId));
  for (const m of cargos) marcarAnulado(m, motivo || 'Anulación de la venta', quien);
  return cargos.length;
}

/** Fecha de lo mas viejo que todavia debe, o null. */
function debeDesdeCliente(clienteId) {
  const f = db.prepare(`
    SELECT MIN(m.fecha) AS f FROM cc_items i JOIN cc_movimientos m ON m.id = i.movimiento_id
     WHERE i.cliente_id = ? AND m.anulado = 0 AND i.pendiente > ${CASI_CERO}
  `).get(Number(clienteId)).f;
  return f ? String(f).slice(0, 10) : null;
}

function diasEntre(desde, hasta) {
  const a = new Date(desde + 'T12:00:00');
  const b = new Date(hasta + 'T12:00:00');
  return Math.round((b - a) / 86400000);
}

/**
 * Saldo y fecha de lo mas viejo sin pagar de TODOS los clientes, por id. La
 * misma cuenta que saldoDe, pero de una sola pasada: el listado la necesita
 * entera en cada pantalla, y pedirla cliente por cliente se hacia lento.
 */
function saldosDeTodos() {
  const mapa = new Map();
  const de = (id) => {
    if (!mapa.has(id)) mapa.set(id, { deuda: 0, credito: 0, desde: null });
    return mapa.get(id);
  };
  const items = db.prepare(`
    SELECT i.cliente_id, i.pendiente, i.producto_id, i.precio_fijo, i.precio_original, i.precio_lista, i.ingresada_en,
           m.fecha, p.precio_venta, p.unidades_por_bulto
      FROM cc_items i
      JOIN cc_movimientos m ON m.id = i.movimiento_id
      LEFT JOIN productos p ON p.id = i.producto_id
     WHERE m.anulado = 0 AND i.pendiente > ${CASI_CERO}
  `).all();
  for (const it of items) {
    const c = de(it.cliente_id);
    c.deuda += redondear(it.pendiente * precioDeHoy(it));
    if (!c.desde || it.fecha < c.desde) c.desde = it.fecha;
  }
  const creditos = db.prepare(`
    SELECT cliente_id, SUM(importe) - SUM(usado) AS credito FROM (
      SELECT m.cliente_id, m.importe,
             COALESCE((SELECT SUM(a.importe) FROM cc_aplicaciones a WHERE a.pago_id = m.id), 0) AS usado
        FROM cc_movimientos m WHERE m.tipo = 'pago' AND m.anulado = 0)
     GROUP BY cliente_id
  `).all();
  for (const f of creditos) de(f.cliente_id).credito = redondear(f.credito);
  return mapa;
}

function totalesDe(lista) {
  const deben = lista.filter((c) => c.saldo > 0.005);
  return {
    a_cobrar: redondear(deben.reduce((a, c) => a + c.saldo, 0)),
    clientes_con_deuda: deben.length,
    a_favor: redondear(-lista.filter((c) => c.saldo < -0.005).reduce((a, c) => a + c.saldo, 0)),
  };
}

/** Clientes activos con su saldo. Con `q` busca entre todos; si no, los que tienen cuenta. */
function clientesConSaldo(dep, q, saldos) {
  const dia = hoy();
  return db.prepare(`
    SELECT c.*, dep.nombre AS deposito_nombre,
           COUNT(m.id) AS movimientos,
           MAX(m.fecha) AS ultimo_movimiento,
           MAX(CASE WHEN m.tipo = 'pago' THEN m.fecha END) AS ultimo_pago
      FROM clientes c
      LEFT JOIN depositos dep ON dep.id = c.deposito_id
      LEFT JOIN cc_movimientos m ON m.cliente_id = c.id AND m.anulado = 0
     WHERE c.activo = 1
       ${dep ? 'AND c.deposito_id = @dep' : ''}
       ${q ? 'AND (c.nombre LIKE @q OR c.cuit LIKE @q OR c.telefono LIKE @q)' : ''}
     GROUP BY c.id
     ${q ? '' : 'HAVING COUNT(m.id) > 0 OR c.deposito_id IS NOT NULL'}
     ORDER BY c.nombre
  `).all({ q: `%${q}%`, dep }).map((c) => {
    const s = saldos.get(c.id) || { deuda: 0, credito: 0, desde: null };
    const saldo = redondear(s.deuda - s.credito);
    const desde = saldo > 0.005 && s.desde ? String(s.desde).slice(0, 10) : null;
    return { ...c, saldo, debe_desde: desde, dias_de_deuda: desde ? diasEntre(desde, dia) : 0 };
  });
}

/** Cuanto deben en total, sin armar el listado. */
function totalesDeCuentas(dep = 0) {
  const saldos = saldosDeTodos();
  const clientes = db.prepare(`SELECT id FROM clientes WHERE activo = 1 ${dep ? 'AND deposito_id = @dep' : ''}`).all({ dep });
  return totalesDe(clientes.filter((c) => saldos.has(c.id)).map((c) => {
    const s = saldos.get(c.id);
    return { saldo: redondear(s.deuda - s.credito) };
  }));
}

/**
 * Una fila por cliente con cuenta, y los totales de arriba.
 * `deposito`: id de la sucursal, o 0 / vacio para todas.
 */
function listarCuentas(filtros = {}) {
  const q = limpiar(filtros.q);
  const dep = Number(filtros.deposito) || 0;
  const dia = hoy();
  const saldos = saldosDeTodos();

  // Totales de la sucursal elegida (o de todas), antes de filtrar por nombre o "los que deben"
  const universo = clientesConSaldo(dep, null, saldos);
  let cuentas = q ? clientesConSaldo(dep, q, saldos) : universo;
  if (filtros.solo_deuda) cuentas = cuentas.filter((c) => c.saldo > 0.005);
  cuentas = cuentas.slice().sort((a, b) => b.saldo - a.saldo || a.nombre.localeCompare(b.nombre));

  const mes = dia.slice(0, 7) + '-01';
  const delMes = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN m.tipo = 'pago'  THEN m.importe END), 0) AS cobrado,
      COALESCE(SUM(CASE WHEN m.tipo = 'cargo' THEN m.importe END), 0) AS fiado
    FROM cc_movimientos m JOIN clientes c ON c.id = m.cliente_id
    LEFT JOIN cheques ch ON ch.id = m.cheque_id
    WHERE m.anulado = 0 AND COALESCE(ch.estado, '') <> 'rechazado' AND m.concepto NOT LIKE 'Cheque rechazado N° %'
      AND m.fecha >= @mes AND m.fecha < @mes_que_viene ${dep ? 'AND c.deposito_id = @dep' : ''}
  `).get({ mes, mes_que_viene: mesQueViene(mes), dep });

  // Con "todos los depositos": cuanto se debe en cada sucursal
  let porSucursal = null;
  if (!dep) {
    porSucursal = db.prepare('SELECT id, nombre FROM depositos WHERE activo = 1 ORDER BY orden, id').all().map((d) => ({
      deposito_id: d.id, nombre: d.nombre, ...totalesDe(universo.filter((c) => c.deposito_id === d.id)),
    }));
    const sin = universo.filter((c) => !c.deposito_id && Math.abs(c.saldo) > 0.005);
    if (sin.length) porSucursal.push({ deposito_id: null, nombre: 'Sin sucursal', ...totalesDe(sin) });
  }

  return {
    cuentas,
    totales: {
      ...totalesDe(universo),
      cobrado_este_mes: redondear(delMes.cobrado),
      fiado_este_mes: redondear(delMes.fiado),
    },
    por_sucursal: porSucursal,
    formas_de_pago: FORMAS_DE_PAGO,
  };
}

/** Total que deben todos los clientes (o los de una sucursal). Lo usa el balance. */
function totalAdeudado(depositoId = 0) {
  return totalesDeCuentas(Number(depositoId) || 0).a_cobrar;
}

/**
 * La cuenta de un cliente: lo que debe hoy (a precio de hoy) y la historia
 * de lo que se llevo y lo que pago. Con `desde`/`hasta`, la historia se corta.
 */
function cuentaDe(clienteId, filtros = {}) {
  const c = clienteActivo(clienteId);
  const desde = limpiar(filtros.desde);
  const hasta = limpiar(filtros.hasta);
  if (desde && !fechaValida(desde)) throw new Error('La fecha "desde" no es válida');
  if (hasta && !fechaValida(hasta)) throw new Error('La fecha "hasta" no es válida');

  const todos = db.prepare(`
    SELECT m.*, d.numero AS documento_numero, d.tipo AS documento_tipo, d.estado AS documento_estado,
           dep.nombre AS deposito_nombre, dep.codigo AS deposito_codigo,
           ch.numero AS cheque_numero, ch.banco AS cheque_banco, ch.estado AS cheque_estado,
           ch.fecha_cobro AS cheque_fecha_cobro
      FROM cc_movimientos m
      LEFT JOIN documentos d  ON d.id = m.documento_id
      LEFT JOIN depositos dep ON dep.id = m.deposito_id
      LEFT JOIN cheques ch    ON ch.id = m.cheque_id
     WHERE m.cliente_id = ?
     ORDER BY m.fecha, m.id
  `).all(c.id);
  const itemsDe = new Map();
  for (const it of db.prepare('SELECT * FROM cc_items WHERE cliente_id = ? ORDER BY orden, id').all(c.id)) {
    if (!itemsDe.has(it.movimiento_id)) itemsDe.set(it.movimiento_id, []);
    itemsDe.get(it.movimiento_id).push(it);
  }

  let cargos = 0;
  let pagos = 0;
  const movimientos = [];
  for (const m of todos) {
    const dia = String(m.fecha).slice(0, 10);
    if ((desde && dia < desde) || (hasta && dia > hasta)) continue;
    if (!m.anulado) {
      if (m.tipo === 'cargo') cargos = redondear(cargos + m.importe);
      else pagos = redondear(pagos + m.importe);
    }
    movimientos.push({ ...m, items: itemsDe.get(m.id) || [] });
  }

  const pendientes = pendientesDe(c.id);
  const credito = creditoDe(c.id);
  const saldo = redondear(pendientes.reduce((a, p) => a + p.importe_hoy, 0) - credito);
  const debeDesde = saldo > 0.005 ? debeDesdeCliente(c.id) : null;
  const deposito = c.deposito_id ? db.prepare('SELECT id, nombre FROM depositos WHERE id = ?').get(c.deposito_id) : null;

  return {
    cliente: { ...c, deposito_nombre: deposito ? deposito.nombre : null },
    saldo,                               // lo que debe HOY, a precio de hoy
    pendientes,                          // renglon por renglon
    credito,                             // plata a favor sin usar
    cargos,                              // del tramo, a precio de cuando se lo llevo
    pagos,
    desde,
    hasta,
    debe_desde: debeDesde,
    dias_de_deuda: debeDesde ? diasEntre(debeDesde, hoy()) : 0,
    movimientos,
    formas_de_pago: FORMAS_DE_PAGO,
    emitido_en: ahora(),
  };
}

/**
 * Las cuentas que se cargaron antes de que la deuda fuera en mercaderia
 * tienen cargos sin renglones: se les arma un renglon de importe fijo y se
 * vuelven a aplicar sus pagos. Corre una sola vez por cargo.
 */
function migrarCuentasViejas() {
  const viejos = db.prepare(`
    SELECT m.* FROM cc_movimientos m
     WHERE m.tipo = 'cargo' AND NOT EXISTS (SELECT 1 FROM cc_items i WHERE i.movimiento_id = m.id)
  `).all();
  if (!viejos.length) return 0;
  db.transaction(() => {
    const clientes = new Set();
    for (const m of viejos) {
      insItem.run({
        movimiento_id: m.id, cliente_id: m.cliente_id, orden: 0, producto_id: null, descripcion: m.concepto,
        cantidad: 1, unidad: 'un', ingresada_en: 'unidad', precio_original: m.importe, precio_lista: null, precio_fijo: 1,
      });
      clientes.add(m.cliente_id);
    }
    for (const id of clientes) usarCredito(id);
  })();
  return viejos.length;
}
migrarCuentasViejas();

module.exports = {
  FORMAS_DE_PAGO,
  saldoDe,
  creditoDe,
  pendientesDe,
  registrarCargo,
  registrarPago,
  anularMovimiento,
  anularCargoDeDocumento,
  chequeRechazado,
  chequeDejaDeEstarRechazado,
  listarCuentas,
  totalAdeudado,
  totalesDeCuentas,
  cuentaDe,
};
