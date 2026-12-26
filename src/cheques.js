'use strict';

/**
 * Movimientos de cheques.
 *
 *   RECIBIDO: cheque de un cliente. En la fecha de cobro ENTRA plata.
 *   EMITIDO:  cheque propio a un proveedor. En la fecha de cobro SALE plata.
 *
 * Lo que importa de verdad es la fecha: saber que dia hay que ir al banco a
 * depositar, y que dia tiene que haber fondos en la cuenta.
 */

const { db } = require('./db');

const ESTADOS = {
  recibido: [
    { codigo: 'en_cartera', nombre: 'En cartera',  final: false },
    { codigo: 'depositado', nombre: 'Depositado',  final: false },
    { codigo: 'cobrado',    nombre: 'Cobrado',     final: true  },
    { codigo: 'endosado',   nombre: 'Endosado',    final: true  },
    { codigo: 'rechazado',  nombre: 'Rechazado',   final: true  },
  ],
  emitido: [
    { codigo: 'entregado',  nombre: 'Entregado',   final: false },
    { codigo: 'debitado',   nombre: 'Debitado',    final: true  },
    { codigo: 'rechazado',  nombre: 'Rechazado',   final: true  },
    { codigo: 'anulado',    nombre: 'Anulado',     final: true  },
  ],
};

const ESTADO_INICIAL = { recibido: 'en_cartera', emitido: 'entregado' };

/** Estados en los que el cheque todavia esta "vivo" y hay que estar atento. */
const PENDIENTES = ['en_cartera', 'depositado', 'entregado'];

/**
 * Estados en los que el cheque mueve (o movio) plata en su fecha de cobro. Un
 * rechazado, un endosado o un anulado no entran ni salen de la cuenta.
 */
const MUEVEN_PLATA = [...PENDIENTES, 'cobrado', 'debitado'];

function limpiar(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

const { hoy, fechaValida } = require('./fechas');

function estadoValido(tipo, estado) {
  return (ESTADOS[tipo] || []).some((e) => e.codigo === estado);
}

const insCheque = db.prepare(`
  INSERT INTO cheques
    (tipo, numero, banco, importe, fecha_emision, fecha_cobro, contraparte,
     cliente_id, deposito_id, documento_id, estado, fecha_estado, observaciones)
  VALUES
    (@tipo, @numero, @banco, @importe, @fecha_emision, @fecha_cobro, @contraparte,
     @cliente_id, @deposito_id, @documento_id, @estado, @fecha_estado, @observaciones)
`);

function normalizar(datos) {
  const tipo = datos.tipo === 'emitido' ? 'emitido' : 'recibido';

  const numero = limpiar(datos.numero);
  if (!numero) throw new Error('Falta el número del cheque');

  const banco = limpiar(datos.banco);
  if (!banco) throw new Error('Falta el banco');

  const importe = Number(datos.importe);
  if (!Number.isFinite(importe) || importe <= 0) throw new Error('El importe tiene que ser mayor a cero');

  const fechaCobro = limpiar(datos.fecha_cobro);
  if (!fechaValida(fechaCobro)) {
    throw new Error('La fecha de cobro es obligatoria y va en formato AAAA-MM-DD');
  }

  const fechaEmision = limpiar(datos.fecha_emision);
  if (fechaEmision && !fechaValida(fechaEmision)) throw new Error('La fecha de emisión no es válida');
  if (fechaEmision && fechaEmision > fechaCobro) {
    throw new Error('La fecha de cobro no puede ser anterior a la de emisión');
  }

  const estado = limpiar(datos.estado) || ESTADO_INICIAL[tipo];
  if (!estadoValido(tipo, estado)) {
    throw new Error(`El estado "${estado}" no corresponde a un cheque ${tipo}`);
  }

  return {
    tipo,
    numero,
    banco,
    importe: Math.round(importe * 100) / 100,
    fecha_emision: fechaEmision,
    fecha_cobro: fechaCobro,
    contraparte: limpiar(datos.contraparte),
    cliente_id: datos.cliente_id ? Number(datos.cliente_id) : null,
    deposito_id: datos.deposito_id ? Number(datos.deposito_id) : null,
    documento_id: datos.documento_id ? Number(datos.documento_id) : null,
    estado,
    fecha_estado: hoy(),
    observaciones: limpiar(datos.observaciones),
  };
}

function crearCheque(datos) {
  const c = normalizar(datos);

  // Dos cheques del mismo banco con el mismo numero casi siempre son el mismo
  // cheque cargado dos veces. Mejor avisar que duplicar plata.
  const repetido = db.prepare(
    'SELECT id FROM cheques WHERE numero = ? AND banco = ? COLLATE NOCASE AND tipo = ?'
  ).get(c.numero, c.banco, c.tipo);
  if (repetido) {
    throw new Error(`Ya hay un cheque ${c.tipo} N° ${c.numero} del ${c.banco} cargado`);
  }

  const info = insCheque.run(c);
  return obtenerCheque(info.lastInsertRowid);
}

function cambiarEstado(id, estado, observaciones) {
  const c = db.prepare('SELECT * FROM cheques WHERE id = ?').get(id);
  if (!c) throw new Error('El cheque no existe');
  if (!estadoValido(c.tipo, estado)) {
    throw new Error(`El estado "${estado}" no corresponde a un cheque ${c.tipo}`);
  }
  if (c.estado === estado) throw new Error(`El cheque ya estaba en "${estado}"`);

  db.prepare(`
    UPDATE cheques
       SET estado = ?, fecha_estado = ?,
           observaciones = COALESCE(?, observaciones)
     WHERE id = ?
  `).run(estado, hoy(), limpiar(observaciones), id);

  return obtenerCheque(id);
}

function eliminarCheque(id) {
  const c = db.prepare('SELECT * FROM cheques WHERE id = ?').get(id);
  if (!c) throw new Error('El cheque no existe');
  if (!PENDIENTES.includes(c.estado)) {
    throw new Error('Solo se pueden borrar cheques que todavía están pendientes. Los cerrados quedan como historial.');
  }
  // Si con este cheque se pago una cuenta corriente, borrarlo dejaria el pago
  // sin respaldo: hay que anular el pago, que se lleva el cheque con el.
  const pago = db.prepare(`
    SELECT m.id, cl.nombre FROM cc_movimientos m JOIN clientes cl ON cl.id = m.cliente_id
     WHERE m.cheque_id = ? AND m.anulado = 0
  `).get(id);
  if (pago) {
    throw new Error(`Con este cheque se pagó la cuenta corriente de ${pago.nombre}. Anulá ese pago desde su cuenta y el cheque se borra solo.`);
  }
  db.prepare('UPDATE cc_movimientos SET cheque_id = NULL WHERE cheque_id = ?').run(id);
  db.prepare('DELETE FROM cheques WHERE id = ?').run(id);
  return { id };
}

function obtenerCheque(id) {
  return db.prepare(`
    SELECT ch.*, cl.nombre AS cliente_nombre, d.nombre AS deposito_nombre
      FROM cheques ch
      LEFT JOIN clientes  cl ON cl.id = ch.cliente_id
      LEFT JOIN depositos d  ON d.id = ch.deposito_id
     WHERE ch.id = ?
  `).get(id);
}

/**
 * Listado con filtros. `pendientes` deja solo los que siguen vivos.
 */
function filtroDeCheques(filtros) {
  const where = [];
  const params = {};

  if (filtros.tipo && ESTADOS[filtros.tipo]) {
    where.push('ch.tipo = @tipo');
    params.tipo = filtros.tipo;
  }
  if (filtros.estado) {
    where.push('ch.estado = @estado');
    params.estado = filtros.estado;
  }
  if (filtros.pendientes) {
    where.push(`ch.estado IN ('${PENDIENTES.join("','")}')`);
  }
  if (filtros.desde) {
    where.push('ch.fecha_cobro >= @desde');
    params.desde = filtros.desde;
  }
  if (filtros.hasta) {
    where.push('ch.fecha_cobro <= @hasta');
    params.hasta = filtros.hasta;
  }
  if (filtros.q) {
    where.push('(ch.numero LIKE @q OR ch.banco LIKE @q OR ch.contraparte LIKE @q)');
    params.q = `%${filtros.q}%`;
  }
  return { donde: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

function contarCheques(filtros = {}) {
  const { donde, params } = filtroDeCheques(filtros);
  return db.prepare(`SELECT COUNT(*) AS n FROM cheques ch ${donde}`).get(params).n;
}

/** `tramo` = { cuantos, saltear } para traer un pedazo. Sin eso, todos. */
function listarCheques(filtros = {}, tramo = null) {
  const { donde, params } = filtroDeCheques(filtros);
  return db.prepare(`
    SELECT ch.*, cl.nombre AS cliente_nombre, d.nombre AS deposito_nombre
      FROM cheques ch
      LEFT JOIN clientes  cl ON cl.id = ch.cliente_id
      LEFT JOIN depositos d  ON d.id = ch.deposito_id
     ${donde}
     ORDER BY ch.fecha_cobro, ch.id
     ${tramo ? 'LIMIT @cuantos OFFSET @saltear' : ''}
  `).all({ ...params, ...tramo }).map((ch) => ({ ...ch, mueve_plata: MUEVEN_PLATA.includes(ch.estado) }));
}

/**
 * Datos del calendario de un mes: cuanto entra y cuanto sale cada dia.
 * @param {number} anio
 * @param {number} mes  1 a 12
 */
function calendario(anio, mes) {
  const a = Number(anio);
  const m = Number(mes);
  if (!Number.isInteger(a) || a < 2000 || a > 2100) throw new Error('Año inválido');
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new Error('Mes inválido');

  const dosDigitos = (n) => String(n).padStart(2, '0');
  const desde = `${a}-${dosDigitos(m)}-01`;
  const ultimoDia = new Date(a, m, 0).getDate();
  const hasta = `${a}-${dosDigitos(m)}-${dosDigitos(ultimoDia)}`;

  const cheques = listarCheques({ desde, hasta });

  const dias = {};
  for (const ch of cheques) {
    const dia = ch.fecha_cobro;
    if (!dias[dia]) {
      dias[dia] = { fecha: dia, entra: 0, sale: 0, cantidad: 0, pendientes: 0, cheques: [] };
    }
    const d = dias[dia];
    d.cantidad++;
    if (PENDIENTES.includes(ch.estado)) d.pendientes++;
    if (!ch.mueve_plata) { /* se ve en el dia, pero no suma */ }
    else if (ch.tipo === 'recibido') d.entra += Number(ch.importe);
    else d.sale += Number(ch.importe);
    d.cheques.push(ch);
  }

  return {
    anio: a,
    mes: m,
    desde,
    hasta,
    dias_en_el_mes: ultimoDia,
    // 0 = domingo, para dibujar la grilla
    dia_semana_del_1: new Date(a, m - 1, 1).getDay(),
    dias: Object.values(dias).sort((x, y) => x.fecha.localeCompare(y.fecha)),
  };
}

/** Cuantos siguen pendientes y a cuantos ya se les paso la fecha. */
function contarPendientes() {
  return db.prepare(`
    SELECT COUNT(*) AS pendientes,
           COALESCE(SUM(CASE WHEN fecha_cobro < date('now','localtime') THEN 1 ELSE 0 END), 0) AS vencidos
      FROM cheques WHERE estado IN ('${PENDIENTES.join("','")}')
  `).get();
}

/** Totales para las tarjetas de arriba. */
function resumen() {
  const base = db.prepare(`
    SELECT
      SUM(CASE WHEN tipo = 'recibido' AND estado IN ('en_cartera','depositado') THEN importe ELSE 0 END) AS a_cobrar,
      SUM(CASE WHEN tipo = 'recibido' AND estado IN ('en_cartera','depositado') THEN 1 ELSE 0 END)       AS cant_a_cobrar,
      SUM(CASE WHEN tipo = 'emitido'  AND estado = 'entregado' THEN importe ELSE 0 END)                  AS a_pagar,
      SUM(CASE WHEN tipo = 'emitido'  AND estado = 'entregado' THEN 1 ELSE 0 END)                        AS cant_a_pagar,
      SUM(CASE WHEN estado = 'rechazado' THEN importe ELSE 0 END)                                        AS rechazados,
      SUM(CASE WHEN estado = 'rechazado' THEN 1 ELSE 0 END)                                              AS cant_rechazados
    FROM cheques
  `).get();

  const vencidos = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(importe),0) AS importe
      FROM cheques
     WHERE estado IN ('${PENDIENTES.join("','")}')
       AND fecha_cobro < date('now','localtime')
  `).get();

  const proximos = db.prepare(`
    SELECT ch.*, cl.nombre AS cliente_nombre
      FROM cheques ch LEFT JOIN clientes cl ON cl.id = ch.cliente_id
     WHERE ch.estado IN ('${PENDIENTES.join("','")}')
       AND ch.fecha_cobro >= date('now','localtime')
       AND ch.fecha_cobro <= date('now','localtime','+30 days')
     ORDER BY ch.fecha_cobro LIMIT 20
  `).all();

  return {
    a_cobrar: base.a_cobrar || 0,
    cant_a_cobrar: base.cant_a_cobrar || 0,
    a_pagar: base.a_pagar || 0,
    cant_a_pagar: base.cant_a_pagar || 0,
    rechazados: base.rechazados || 0,
    cant_rechazados: base.cant_rechazados || 0,
    vencidos_cantidad: vencidos.n || 0,
    vencidos_importe: vencidos.importe || 0,
    proximos,
  };
}

module.exports = {
  ESTADOS,
  PENDIENTES,
  crearCheque,
  cambiarEstado,
  eliminarCheque,
  obtenerCheque,
  listarCheques, contarCheques,
  calendario,
  contarPendientes,
  resumen,
};
