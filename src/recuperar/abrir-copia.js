'use strict';

/**
 * Abre una copia cifrada de El Manantial. Este archivo viaja al lado de las
 * copias (en Drive y en el pendrive) y no depende de nada mas: si la PC del
 * corralon no existe mas, alcanza con esto, Node.js y el codigo de recuperacion.
 *
 * Formato: "MANANTIAL1" + sal (16) + iv (12) + datos + marca (16).
 * AES-256-GCM, con la clave sacada del codigo por scrypt.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FIRMA = Buffer.from('MANANTIAL1');
const ALFABETO = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';   // sin 0/O ni 1/I
const LARGO = 25;

/** Lo que haya escrito la persona, sin guiones, espacios ni minusculas. */
const normalizar = (codigo) => String(codigo).toUpperCase().replace(/[^A-Z0-9]/g, '');
const codigoValido = (codigo) => { const c = normalizar(codigo); return c.length === LARGO && [...c].every((x) => ALFABETO.includes(x)); };

function claveDe(codigo, sal) {
  if (!codigoValido(codigo)) throw new Error('Ese código no está completo o tiene alguna letra mal: son 5 grupos de 5');
  return crypto.scryptSync(normalizar(codigo), sal, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function cifrar(datos, codigo) {
  const sal = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', claveDe(codigo, sal), iv);
  c.setAAD(FIRMA);
  return Buffer.concat([FIRMA, sal, iv, c.update(datos), c.final(), c.getAuthTag()]);
}

function descifrar(archivo, codigo) {
  const n = FIRMA.length;
  if (archivo.length < n + 44 || !archivo.subarray(0, n).equals(FIRMA)) throw new Error('Ese archivo no es una copia cifrada de El Manantial');
  const c = crypto.createDecipheriv('aes-256-gcm', claveDe(codigo, archivo.subarray(n, n + 16)), archivo.subarray(n + 16, n + 28), { authTagLength: 16 });
  c.setAAD(FIRMA);
  c.setAuthTag(archivo.subarray(-16));
  try { return Buffer.concat([c.update(archivo.subarray(n + 28, -16)), c.final()]); } catch (e) {
    throw new Error('El código no es el de esta copia, o el archivo está dañado');
  }
}

if (require.main === module) {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  const terminar = (texto, error) => { console.log(`\n  ${texto}\n`); rl.close(); process.exitCode = error ? 1 : 0; };
  // El que se arrastro encima del .bat, o el mas nuevo de esta carpeta
  const elegido = process.argv[2] || fs.readdirSync(__dirname).filter((f) => f.endsWith('.cifrado')).sort().map((f) => path.join(__dirname, f)).pop();
  if (!elegido) terminar('No hay ninguna copia cifrada en esta carpeta.', true);
  else {
    console.log(`\n  Copia: ${path.basename(elegido)}`);
    rl.question('  Código de recuperación: ', (codigo) => {
      try {
        const datos = descifrar(fs.readFileSync(elegido), codigo);
        // No al lado de la cifrada: si esta en Drive, se subiria abierta
        const carpeta = path.join(process.env.MANANTIAL_RECUPERAR_EN || os.homedir(), 'El Manantial recuperado');
        fs.mkdirSync(carpeta, { recursive: true });
        const destino = path.join(carpeta, path.basename(elegido).replace(/\.cifrado$/, ''));
        fs.writeFileSync(destino, datos);
        terminar(`Listo: ${destino}`);
      } catch (e) { terminar(e.message, true); }
    });
  }
}

module.exports = { cifrar, descifrar, codigoValido, normalizar, ALFABETO, LARGO };
