'use strict';

/**
 * Solo para pruebas: firma un pedido (.csr) como si fuera ARCA y devuelve un
 * certificado. Asi las pruebas recorren el camino completo sin internet.
 */

const crypto = require('crypto');
const d = require('./der');

function certificarPedido(csrPem, { dias = 730 } = {}) {
  const der = Buffer.from(csrPem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  const [info] = d.hijos(der, d.leer(der));
  const [, sujeto, spki] = d.hijos(der, info);

  const ac = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const emisor = d.secuencia(
    d.conjunto(d.secuencia(d.oid('2.5.4.3'), d.utf8('ARCA de prueba'))),
  );
  const alg = d.secuencia(d.oid('1.2.840.113549.1.1.11'), d.nulo());
  const ahora = new Date();
  const tbs = d.secuencia(
    d.contexto(0, d.entero(2)),
    d.entero(crypto.randomBytes(8).readUInt32BE(0)),
    alg,
    emisor,
    d.secuencia(d.horaUTC(new Date(ahora.getTime() - 86400000)), d.horaUTC(new Date(ahora.getTime() + dias * 86400000))),
    sujeto.crudo,
    spki.crudo,
  );
  const firma = crypto.sign('sha256', tbs, ac.privateKey);
  const cert = d.secuencia(tbs, alg, d.bits(firma));
  const b64 = cert.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

module.exports = { certificarPedido };
