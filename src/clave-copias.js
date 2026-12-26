'use strict';

/**
 * Prende el cifrado de las copias de Drive y del pendrive.
 *
 *   node src/clave-copias.js
 *
 * Inventa un codigo y no lo pone en uso hasta que la persona lo escribe de
 * vuelta: una copia cifrada sin el codigo anotado es lo mismo que no tener copia.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ALFABETO, LARGO, normalizar } = require('./recuperar/abrir-copia');
const afuera = require('./copias-afuera');

const enGrupos = (c) => c.match(/.{5}/g).join('-');

// Las respuestas se leen de a renglon: asi sirve igual escribiendo o con el texto ya preparado
const rl = require('readline').createInterface({ input: process.stdin });
const renglones = rl[Symbol.asyncIterator]();
async function preguntar(texto) {
  process.stdout.write(texto);
  const r = await renglones.next();
  return r.done ? '' : r.value.trim();
}

/** Cifra las copias viejas que hay en Drive. Cada una se borra recien cuando su cifrada se probo. */
async function cifrarViejas(codigo) {
  let carpeta;
  try { carpeta = process.env.MANANTIAL_COPIA_EN || path.join(require('./drive').miUnidad(), 'Copias El Manantial'); } catch (e) { return console.log(`\n  ${e.message}\n`); }
  const viejas = fs.existsSync(carpeta) ? fs.readdirSync(carpeta).filter((f) => /^el-manantial-[\d-]+\.zip$/.test(f)) : [];
  if (!viejas.length) return undefined;
  const r = await preguntar(`\n  En Drive hay ${viejas.length} copia(s) de antes, sin cifrar. ¿Las cifro también? (S/N) `);
  if (!/^s/i.test(r)) return console.log('\n  Quedan como están. Se van a ir borrando solas a medida que entren las nuevas.\n');
  for (const f of viejas) {
    afuera.llevar(path.join(carpeta, f), path.join(carpeta, f), codigo);
    fs.unlinkSync(path.join(carpeta, f));
  }
  return console.log('\n  Listo. Las de antes quedan 30 días en la papelera de Google Drive: si querés, vaciala.\n');
}

(async () => {
  let codigo = afuera.codigo();
  if (codigo) {
    console.log('\n  Las copias ya van cifradas. El código de recuperación es:');
    console.log(`\n      ${codigo}\n`);
    return cifrarViejas(codigo);
  }
  codigo = enGrupos(Array.from({ length: LARGO }, () => ALFABETO[crypto.randomInt(ALFABETO.length)]).join(''));
  console.log('\n  Este es el código para abrir las copias si esta PC se rompe o te la roban:');
  console.log(`\n      ${codigo}\n`);
  console.log('  Anotalo en papel, en dos lugares, y que uno no sea el local.');
  console.log('  Sin el código las copias no se pueden abrir: ni vos, ni yo, ni nadie.\n');
  for (let i = 0; i < 3; i++) {
    const escrito = await preguntar('  Copialo del papel para confirmar (Enter solo = cancelar): ');
    if (!escrito) break;
    if (normalizar(escrito) !== normalizar(codigo)) { console.log('  No coincide. Fijate en el papel.'); continue; }
    fs.writeFileSync(afuera.ARCHIVO_CODIGO, codigo + '\r\n', { flag: 'wx' });
    console.log('\n  Listo: desde ahora las copias a Drive y al pendrive salen cifradas.');
    return cifrarViejas(codigo);
  }
  return console.log('\n  No cambié nada: las copias siguen saliendo sin cifrar.\n');
})().catch((e) => { console.error(`\n  ${e.message}\n`); process.exitCode = 1; }).finally(() => rl.close());
