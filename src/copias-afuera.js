'use strict';

/** Lo comun a las copias que salen de esta PC (Drive y pendrive): que llevan y como se cierran. */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { cifrar, descifrar, codigoValido } = require('./recuperar/abrir-copia');

const DATOS = process.env.MANANTIAL_DATA_DIR || path.join(__dirname, '..', 'datos');
const ARCHIVO_CODIGO = path.join(DATOS, 'clave-copias.txt');
const huella = (datos) => crypto.createHash('sha256').update(datos).digest('hex');

/** El codigo de recuperacion, o null si todavia no se eligio cifrar (node src/clave-copias.js). */
function codigo() {
  if (!fs.existsSync(ARCHIVO_CODIGO)) return null;
  const c = fs.readFileSync(ARCHIVO_CODIGO, 'utf8').trim();
  // Nunca seguir sin cifrar por un archivo roto: que se note
  if (!codigoValido(c)) throw new Error('El archivo datos\\clave-copias.txt está dañado. Escribí ahí el código que tenés anotado en papel');
  return c;
}

/**
 * Copia la base a `destino` sin lo que no tiene que salir de esta PC: el permiso
 * de ARCA (con eso se factura durante 12 horas) y las sesiones abiertas.
 * La revisa y devuelve cuantos productos lleva.
 */
function copiarBase(destino) {
  require('./db').db.backup(destino);
  const copia = new DatabaseSync(destino);
  try {
    // VACUUM: borrar solo no alcanza, lo borrado queda escrito en el archivo
    copia.exec('DELETE FROM arca_tickets; DELETE FROM sesiones; VACUUM');
    if (copia.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('La copia de la base salió dañada');
    return copia.prepare('SELECT COUNT(*) AS n FROM productos').get().n;
  } finally { copia.close(); }
}

/** Deja `origen` en `destino` (con .cifrado si hay codigo) y comprueba que haya llegado bien. */
function llevar(origen, destino, conCodigo = codigo()) {
  const datos = fs.readFileSync(origen);
  const final = conCodigo ? destino + '.cifrado' : destino;
  fs.writeFileSync(final, conCodigo ? cifrar(datos, conCodigo) : datos);
  const llego = fs.readFileSync(final);
  if (huella(conCodigo ? descifrar(llego, conCodigo) : llego) !== huella(datos)) {
    fs.unlinkSync(final);
    throw new Error('El archivo no llegó bien');
  }
  if (conCodigo) fs.cpSync(path.join(__dirname, 'recuperar'), path.dirname(final), { recursive: true });
  return final;
}

module.exports = { ARCHIVO_CODIGO, codigo, copiarBase, llevar, huella };
