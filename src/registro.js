'use strict';

/**
 * Registro de actividad: quien entro, quien intento entrar, quien cambio un
 * precio, un usuario o un cheque, y que se vendio por debajo de la lista.
 * Lo ve solamente el dueño. Desde las pantallas no se puede borrar ni corregir.
 *
 * Las ventas, los cobros y los movimientos de stock no se repiten aca: esos ya
 * quedan firmados en su propia tabla.
 */

const { db } = require('./db');
const { ahora } = require('./fechas');

const GRUPOS = {
  ingresos: ['ingreso', 'ingreso_fallido', 'salida', 'sesion', 'clave'],
  precios: ['precio', 'venta_rebajada'],
  productos: ['producto'],
  usuarios: ['usuario'],
  otros: ['cheque', 'cliente', 'local', 'facturacion'],
};

// Cuantos se guardan. Los fallidos van aparte: alguien probando claves desde
// afuera no tiene que poder empujar hacia el olvido el resto del registro.
const TOPE_FALLIDOS = 3000;
const TOPE = 100000;

const insertar = db.prepare('INSERT INTO registro (fecha, usuario, accion, detalle, origen) VALUES (?,?,?,?,?)');

/** `usuario` es la fila del usuario (o null si no se sabe quien fue). */
function anotar(usuario, accion, detalle, origen = null) {
  const quien = usuario ? `${usuario.nombre} (${usuario.usuario})` : null;
  const { lastInsertRowid: id } = insertar.run(ahora(), quien, accion, detalle ? String(detalle).slice(0, 1000) : null, origen);
  if (id % 200) return;
  const recortar = (condicion, tope) => db.prepare(`
    DELETE FROM registro WHERE ${condicion} AND id <=
      (SELECT id FROM registro WHERE ${condicion} ORDER BY id DESC LIMIT 1 OFFSET ?)`).run(tope);
  recortar("accion = 'ingreso_fallido'", TOPE_FALLIDOS);
  recortar("accion <> 'ingreso_fallido'", TOPE);
}

function listar({ grupo, limite = 100 } = {}) {
  const acciones = Object.hasOwn(GRUPOS, String(grupo)) ? GRUPOS[grupo] : null;
  return db.prepare(`SELECT * FROM registro ${acciones ? `WHERE accion IN (${acciones.map(() => '?').join(',')})` : ''}
    ORDER BY id DESC LIMIT ?`).all(...(acciones || []), limite);
}

const plata = (n) => (n === null || n === undefined ? 'sin precio'
  : '$ ' + Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 }));

/** Que cambio entre dos fichas, en palabras: "marca: Loma → Avellaneda". */
function diferencias(antes, despues, rotulos) {
  const igual = (a, b) => (a === null || a === undefined || a === '' ? '' : String(a)) === (b === null || b === undefined || b === '' ? '' : String(b));
  return Object.entries(rotulos)
    .filter(([campo]) => !igual(antes[campo], despues[campo]))
    .map(([campo, rotulo]) => `${rotulo}: ${antes[campo] ?? '(vacío)'} → ${despues[campo] ?? '(vacío)'}`)
    .join(' · ');
}

module.exports = { anotar, listar, diferencias, plata };
