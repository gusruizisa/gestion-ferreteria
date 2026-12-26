'use strict';

/**
 * El certificado con que el sistema cifra la conexion en la red del local.
 *
 * Lo hace esta misma PC, no una autoridad: un navegador comun va a avisar que no
 * lo conoce. La ventana propia (ventana/ElManantial.exe) no pregunta: compara la
 * huella con la que tiene anotada en direccion.txt y, si no es la misma, no entra.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./db');
const d = require('./arca/der');

const CARPETA = path.join(DATA_DIR, 'red');
const ARCHIVO = path.join(CARPETA, 'conexion.pem');   // clave y certificado juntos: o estan los dos o ninguno
const ANIOS = 10;

function crear() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const nombre = d.secuencia(d.conjunto(d.secuencia(d.oid('2.5.4.3'), d.utf8('El Manantial - Control de Stock'))));
  const alg = d.secuencia(d.oid('1.2.840.113549.1.1.11'), d.nulo());   // sha256 con RSA
  const serie = crypto.randomBytes(16);
  serie[0] = (serie[0] & 0x7f) | 0x40;                                 // positivo y sin ceros adelante
  const t = Date.now();
  const tbs = d.secuencia(
    d.contexto(0, d.entero(2)), d.entero(serie), alg, nombre,
    d.secuencia(d.horaUTC(new Date(t - 864e5)), d.horaUTC(new Date(t + ANIOS * 365 * 864e5))),
    nombre, publicKey.export({ type: 'spki', format: 'der' }),
  );
  const cert = d.secuencia(tbs, alg, d.bits(crypto.sign('sha256', tbs, privateKey)));
  return privateKey.export({ type: 'pkcs8', format: 'pem' }) +
    `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}

/** { key, cert, huella }. La primera vez lo crea; despues es siempre el mismo. */
function certificado() {
  if (!fs.existsSync(ARCHIVO)) {
    fs.mkdirSync(CARPETA, { recursive: true });
    const nuevo = `${ARCHIVO}.${process.pid}`;
    fs.writeFileSync(nuevo, crear());
    fs.renameSync(nuevo, ARCHIVO);
  }
  const pem = fs.readFileSync(ARCHIVO, 'utf8');
  return { key: pem, cert: pem, huella: new crypto.X509Certificate(pem).fingerprint256.replace(/:/g, '') };
}

module.exports = { certificado };
