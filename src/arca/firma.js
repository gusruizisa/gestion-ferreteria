'use strict';

/**
 * Certificado y firma digital para ARCA, con lo que trae Node.
 *
 *   generarPedido()   -> clave privada + pedido de certificado (.csr) para subir a ARCA
 *   leerCertificado() -> controla el .crt que devuelve ARCA y que sea de esta clave
 *   firmarCMS()       -> firma el "ticket de acceso" (CMS / PKCS#7) como pide el WSAA
 */

const crypto = require('crypto');
const d = require('./der');

const OID = {
  pais: '2.5.4.6',
  organizacion: '2.5.4.10',
  nombreComun: '2.5.4.3',
  numeroSerie: '2.5.4.5',
  sha256: '2.16.840.1.101.3.4.2.1',
  rsa: '1.2.840.113549.1.1.1',
  sha256ConRsa: '1.2.840.113549.1.1.11',
  datos: '1.2.840.113549.1.7.1',
  datosFirmados: '1.2.840.113549.1.7.2',
  tipoContenido: '1.2.840.113549.1.9.3',
  resumen: '1.2.840.113549.1.9.4',
  horaFirma: '1.2.840.113549.1.9.5',
};

function aPem(der, rotulo) {
  const b64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${rotulo}-----\n${b64}\n-----END ${rotulo}-----\n`;
}

function sinAcentos(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '');
}

/**
 * Clave nueva (RSA 2048, lo que pide ARCA) y el pedido de certificado.
 * El sujeto lleva "CUIT nnnnnnnnnnn": ARCA lo exige asi.
 */
function generarPedido({ cuit, organizacion, alias }) {
  const cuitLimpio = String(cuit || '').replace(/\D/g, '');
  if (cuitLimpio.length !== 11) throw new Error('Para pedir el certificado hace falta el CUIT (11 números)');

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

  const atributo = (tipo, valor) => d.conjunto(d.secuencia(d.oid(tipo), valor));
  const sujeto = d.secuencia(
    atributo(OID.pais, d.imprimible('AR')),
    atributo(OID.organizacion, d.utf8(sinAcentos(organizacion || 'Comercio').slice(0, 60))),
    atributo(OID.nombreComun, d.utf8(sinAcentos(alias || 'sistema').slice(0, 60))),
    atributo(OID.numeroSerie, d.imprimible('CUIT ' + cuitLimpio)),
  );

  const info = d.secuencia(
    d.entero(0),
    sujeto,
    publicKey.export({ type: 'spki', format: 'der' }),
    d.contexto(0),
  );
  const firma = crypto.sign('sha256', info, privateKey);
  const csr = d.secuencia(info, d.secuencia(d.oid(OID.sha256ConRsa), d.nulo()), d.bits(firma));

  return {
    clavePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    csrPem: aPem(csr, 'CERTIFICATE REQUEST'),
  };
}

/** Controla que el pedido este bien firmado (lo usan las pruebas). */
function verificarPedido(csrPem) {
  const der = Buffer.from(csrPem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  const raiz = d.leer(der);
  const [info, , firma] = d.hijos(der, raiz);
  const partes = d.hijos(der, info);
  const clave = crypto.createPublicKey({ key: partes[2].crudo, format: 'der', type: 'spki' });
  return crypto.verify('sha256', info.crudo, clave, firma.valor.subarray(1));
}

/**
 * Lee el certificado que devolvio ARCA. Si se pasa la clave, controla que
 * sean pareja: un certificado de otro pedido no sirve.
 */
function leerCertificado(certPem, clavePem) {
  let cert;
  try {
    cert = new crypto.X509Certificate(certPem);
  } catch (e) {
    throw new Error('El archivo no es un certificado válido. Tiene que ser el .crt que descargaste de ARCA.');
  }
  if (clavePem) {
    const clave = crypto.createPrivateKey(clavePem);
    if (!cert.checkPrivateKey(clave)) {
      throw new Error('Ese certificado no corresponde al último pedido generado en este sistema. ' +
        'Descargá de ARCA el certificado del pedido nuevo, o generá otro pedido.');
    }
  }
  const cuit = (cert.subject.match(/CUIT (\d{11})/) || [])[1] || null;
  return {
    sujeto: cert.subject.replace(/\n/g, ', '),
    emisor: cert.issuer.replace(/\n/g, ', '),
    desde: new Date(cert.validFrom).toISOString(),
    hasta: new Date(cert.validTo).toISOString(),
    cuit,
  };
}

/** Emisor y numero de serie del certificado, tal cual estan en sus bytes. */
function emisorYSerie(certDer) {
  const raiz = d.leer(certDer);
  const tbs = d.hijos(certDer, raiz)[0];
  const campos = d.hijos(certDer, tbs);
  const desplazar = campos[0].tag === 0xa0 ? 1 : 0; // [0] version es opcional
  return { serie: campos[desplazar].crudo, emisor: campos[desplazar + 2].crudo };
}

/**
 * Firma `contenido` (el XML del pedido de acceso) en un CMS SignedData con el
 * contenido adentro, como hace `openssl cms -sign -nodetach`. Devuelve base64.
 */
function firmarCMS(contenido, certPem, clavePem, ahora = new Date()) {
  const cert = new crypto.X509Certificate(certPem);
  const certDer = cert.raw;
  const datos = Buffer.from(contenido, 'utf8');
  const { serie, emisor } = emisorYSerie(certDer);
  const algResumen = d.secuencia(d.oid(OID.sha256), d.nulo());

  const atributos = [
    d.secuencia(d.oid(OID.tipoContenido), d.conjunto(d.oid(OID.datos))),
    d.secuencia(d.oid(OID.horaFirma), d.conjunto(d.horaUTC(ahora))),
    d.secuencia(d.oid(OID.resumen), d.conjunto(d.octetos(crypto.createHash('sha256').update(datos).digest()))),
  ];
  // Se firma el SET de atributos (etiqueta 0x31); en el sobre va como [0]
  const paraFirmar = d.conjunto(...atributos);
  const firma = crypto.sign('sha256', paraFirmar, crypto.createPrivateKey(clavePem));
  const atributosImplicitos = Buffer.concat([Buffer.from([0xa0]), paraFirmar.subarray(1)]);

  const firmante = d.secuencia(
    d.entero(1),
    d.secuencia(emisor, serie),
    algResumen,
    atributosImplicitos,
    d.secuencia(d.oid(OID.rsa), d.nulo()),
    d.octetos(firma),
  );

  const datosFirmados = d.secuencia(
    d.entero(1),
    d.conjunto(algResumen),
    d.secuencia(d.oid(OID.datos), d.contexto(0, d.octetos(datos))),
    d.contexto(0, certDer),
    d.conjunto(firmante),
  );

  return d.secuencia(d.oid(OID.datosFirmados), d.contexto(0, datosFirmados)).toString('base64');
}

/**
 * Verifica un CMS armado por firmarCMS: que el resumen coincida y que la
 * firma sea del certificado que trae adentro. Lo usan las pruebas y el ARCA
 * simulado; ARCA hace lo mismo del otro lado.
 */
function verificarCMS(base64) {
  const der = Buffer.from(base64, 'base64');
  const info = d.hijos(der, d.leer(der));
  const sd = d.hijos(der, d.hijos(der, info[1])[0]);
  const contenido = d.hijos(der, d.hijos(der, sd[2])[1])[0].valor;
  const certDer = d.hijos(der, sd[3])[0].crudo;
  const firmante = d.hijos(der, d.hijos(der, sd[4])[0]);
  const attrs = firmante[3];
  const paraFirmar = Buffer.concat([Buffer.from([0x31]), attrs.crudo.subarray(1)]);
  const firma = firmante[5].valor;

  const cert = new crypto.X509Certificate(certDer);
  const okFirma = crypto.verify('sha256', paraFirmar, cert.publicKey, firma);
  const resumen = crypto.createHash('sha256').update(contenido).digest();
  const okResumen = paraFirmar.includes(resumen);
  return { ok: okFirma && okResumen, contenido: contenido.toString('utf8'), certificado: cert };
}

module.exports = { generarPedido, verificarPedido, leerCertificado, firmarCMS, verificarCMS };
