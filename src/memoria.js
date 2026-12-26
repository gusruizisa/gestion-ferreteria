'use strict';

/**
 * Respuestas que ya se armaron, para no volver a calcularlas si la base no
 * cambio. Abrir una venta pide el catalogo entero y cada pantalla pide los
 * numeros del menu: con varias PCs, casi siempre es la misma cuenta.
 *
 * No hay que acordarse de avisar cuando algo se modifica: SQLite dice si hubo
 * algun cambio, hecho por el sistema (total_changes) o por otro programa como
 * el facturador (data_version). Con cualquier cambio, se tira todo.
 */

const { db } = require('./db');
const { hoy } = require('./fechas');

// Solo lo que depende de la base, del rol y del dia. Nada que diga quien pide,
// la hora, o que lea archivos.
const SE_RECUERDAN = new Set([
  'GET /productos', 'GET /avisos', 'GET /resumen', 'GET /reposicion', 'GET /movimientos',
  'GET /clientes', 'GET /cuentas', 'GET /documentos', 'GET /balance',
  'GET /cheques', 'GET /cheques/resumen', 'GET /cheques/calendario',
]);
const TOPE_BYTES = 32 * 1024 * 1024;

const propios = db.prepare('SELECT total_changes() AS n');
const ajenos = db.prepare('PRAGMA data_version');

let version = '';
let guardadas = new Map();
let bytes = 0;

/**
 * El lugar de esta respuesta: { lista } si ya estaba, y `guardar` para dejarla.
 * null si es un pedido que no se recuerda.
 */
function lugarDe(ctx, clave, busqueda, gzip) {
  if (!SE_RECUERDAN.has(clave) || !ctx.usuario) return null;
  const ahora = `${propios.get().n}|${ajenos.get().data_version}|${hoy()}`;
  if (ahora !== version) { version = ahora; guardadas = new Map(); bytes = 0; }
  const llave = `${ctx.usuario.rol}|${gzip}|${clave}|${busqueda}`;
  return {
    lista: guardadas.get(llave),
    guardar(respuesta) {
      // Si mientras se armaba cambio algo, puede haber quedado vieja
      if (ahora !== version || bytes + respuesta.datos.length > TOPE_BYTES) return;
      guardadas.set(llave, respuesta);
      bytes += respuesta.datos.length;
    },
  };
}

module.exports = { lugarDe };
