'use strict';

/**
 * Los dos servicios web de ARCA que usa el sistema, hablados "a mano" (SOAP):
 *
 *   WSAA   -> con el certificado se pide un ticket de acceso (vale 12 horas)
 *   WSFEv1 -> con el ticket se pide el CAE de cada factura
 *
 * Las direcciones se pueden cambiar por variables de entorno: las pruebas
 * apuntan a un ARCA simulado que corre en la misma PC.
 */

const http = require('http');
const https = require('https');
const crypto = require('crypto');

const DIRECCIONES = {
  homologacion: {
    wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx',
  },
  produccion: {
    wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx',
  },
};

function direcciones(ambiente) {
  const base = DIRECCIONES[ambiente] || DIRECCIONES.homologacion;
  return {
    wsaa: process.env.MANANTIAL_ARCA_WSAA || base.wsaa,
    wsfe: process.env.MANANTIAL_ARCA_WSFE || base.wsfe,
  };
}

const ESPERA_MS = Number(process.env.MANANTIAL_ARCA_ESPERA_MS) || 30000;

/** Error de red o de ARCA caido: la factura puede haber llegado o no. */
class ErrorDeConexion extends Error {}

function postear(url, cuerpo, soapAction) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const modulo = u.protocol === 'https:' ? https : http;
    const req = modulo.request({
      method: 'POST',
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: soapAction,
        'Content-Length': Buffer.byteLength(cuerpo),
      },
      // Los servidores de ARCA usan claves Diffie-Hellman cortas que el
      // OpenSSL nuevo rechaza por defecto ("dh key too small").
      ciphers: 'DEFAULT@SECLEVEL=1',
      timeout: ESPERA_MS,
    }, (res) => {
      const trozos = [];
      res.on('data', (c) => trozos.push(c));
      res.on('end', () => resolve({ estado: res.statusCode, texto: Buffer.concat(trozos).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new ErrorDeConexion('ARCA no respondió a tiempo')));
    req.on('error', (e) => reject(e instanceof ErrorDeConexion ? e
      : new ErrorDeConexion('No se pudo conectar con ARCA: ' + (e.code || e.message))));
    req.end(cuerpo);
  });
}

// ---------- XML minimo ----------

function escapar(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}
function desescapar(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#xD;|&#13;/g, '').replace(/&amp;/g, '&');
}

/** { A: 1, B: [{C: 2}, {C: 3}] } -> <ar:A>1</ar:A><ar:B><ar:C>2</ar:C></ar:B><ar:B>... (en orden) */
function aXml(obj, prefijo = 'ar:') {
  let s = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const lista = Array.isArray(v) ? v : [v];
    for (const x of lista) {
      s += `<${prefijo}${k}>${typeof x === 'object' ? aXml(x, prefijo) : escapar(x)}</${prefijo}${k}>`;
    }
  }
  return s;
}

/** Contenido de todas las etiquetas con ese nombre (sin importar el prefijo). */
function etiquetas(xml, nombre) {
  const re = new RegExp(`<(?:[\\w-]+:)?${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${nombre}>`, 'g');
  const r = [];
  let m;
  while ((m = re.exec(xml))) r.push(m[1]);
  return r;
}
function etiqueta(xml, nombre) {
  const r = etiquetas(xml, nombre);
  return r.length ? desescapar(r[0]).trim() : null;
}

function falla(xml) {
  const f = etiqueta(xml, 'faultstring');
  return f ? f : null;
}

// ---------- WSAA ----------

function pedidoDeAcceso(servicio, ahora = new Date()) {
  const iso = (ms) => new Date(ahora.getTime() + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<loginTicketRequest version="1.0"><header>' +
    `<uniqueId>${Math.floor(ahora.getTime() / 1000)}</uniqueId>` +
    `<generationTime>${iso(-10 * 60000)}</generationTime>` +
    `<expirationTime>${iso(10 * 60000)}</expirationTime>` +
    `</header><service>${servicio}</service></loginTicketRequest>`;
}

/** Pide un ticket de acceso. `cmsBase64` es el pedido firmado con el certificado. */
async function pedirTicket(ambiente, cmsBase64) {
  const sobre = '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" ' +
    'xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov"><soapenv:Header/><soapenv:Body>' +
    `<wsaa:loginCms><wsaa:in0>${cmsBase64}</wsaa:in0></wsaa:loginCms></soapenv:Body></soapenv:Envelope>`;
  const r = await postear(direcciones(ambiente).wsaa, sobre, '""');
  const error = falla(r.texto);
  if (error) {
    if (/alreadyAuthenticated|ya posee un TA valido/i.test(error)) {
      throw new Error('ARCA dice que ya entregó un permiso de acceso hace poco y todavía no venció. ' +
        'Pasa cuando se pierde el que tenía guardado el sistema: hay que esperar a que venza (hasta 12 horas) y probar de nuevo.');
    }
    throw new Error('ARCA rechazó el certificado: ' + error);
  }
  const respuesta = etiqueta(r.texto, 'loginCmsReturn');
  if (!respuesta) throw new ErrorDeConexion(`Respuesta inesperada del servicio de acceso de ARCA (HTTP ${r.estado})`);
  return {
    token: etiqueta(respuesta, 'token'),
    sign: etiqueta(respuesta, 'sign'),
    vence: etiqueta(respuesta, 'expirationTime'),
  };
}

// ---------- WSFEv1 ----------

async function llamarWsfe(ambiente, operacion, contenido) {
  const sobre = '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" ' +
    'xmlns:ar="http://ar.gov.afip.dif.FEV1/"><soap:Body>' +
    `<ar:${operacion}>${aXml(contenido)}</ar:${operacion}></soap:Body></soap:Envelope>`;
  const r = await postear(direcciones(ambiente).wsfe, sobre, `"http://ar.gov.afip.dif.FEV1/${operacion}"`);
  const error = falla(r.texto);
  if (error) throw new ErrorDeConexion('ARCA devolvió un error de servicio: ' + error);
  if (!etiquetas(r.texto, `${operacion}Result`).length) {
    throw new ErrorDeConexion(`Respuesta inesperada de facturación de ARCA (HTTP ${r.estado})`);
  }
  return etiquetas(r.texto, `${operacion}Result`)[0];
}

/** Errores <Err><Code/><Msg/></Err> y observaciones <Obs> de una respuesta. */
function mensajes(xml, bloque) {
  return etiquetas(xml, bloque).map((x) => ({ codigo: Number(etiqueta(x, 'Code')), mensaje: etiqueta(x, 'Msg') }));
}

async function estadoServidores(ambiente) {
  const r = await llamarWsfe(ambiente, 'FEDummy', {});
  return { app: etiqueta(r, 'AppServer'), base: etiqueta(r, 'DbServer'), acceso: etiqueta(r, 'AuthServer') };
}

async function ultimoAutorizado(ambiente, auth, puntoVenta, tipo) {
  const r = await llamarWsfe(ambiente, 'FECompUltimoAutorizado', { Auth: auth, PtoVta: puntoVenta, CbteTipo: tipo });
  const errores = mensajes(r, 'Err');
  if (errores.length) throw new Error(errores.map((e) => `${e.codigo}: ${e.mensaje}`).join(' · '));
  return Number(etiqueta(r, 'CbteNro'));
}

/** Busca un comprobante ya emitido. null si ARCA no lo tiene. */
async function consultar(ambiente, auth, puntoVenta, tipo, numero) {
  const r = await llamarWsfe(ambiente, 'FECompConsultar', {
    Auth: auth, FeCompConsReq: { CbteTipo: tipo, CbteNro: numero, PtoVta: puntoVenta },
  });
  const errores = mensajes(r, 'Err');
  if (errores.some((e) => e.codigo === 602)) return null; // "no existen datos"
  if (errores.length) throw new Error(errores.map((e) => `${e.codigo}: ${e.mensaje}`).join(' · '));
  return {
    cae: etiqueta(r, 'CodAutorizacion'),
    cae_vto: etiqueta(r, 'FchVto'),
    total: Number(etiqueta(r, 'ImpTotal')),
    doc_nro: etiqueta(r, 'DocNro'),
    fecha: etiqueta(r, 'CbteFch'),
    resultado: etiqueta(r, 'Resultado'),
  };
}

/** Pide el CAE de UN comprobante. `detalle` va en el orden que exige ARCA. */
async function solicitarCAE(ambiente, auth, cabecera, detalle) {
  const r = await llamarWsfe(ambiente, 'FECAESolicitar', {
    Auth: auth,
    FeCAEReq: {
      FeCabReq: { CantReg: 1, PtoVta: cabecera.PtoVta, CbteTipo: cabecera.CbteTipo },
      FeDetReq: { FECAEDetRequest: detalle },
    },
  });
  const det = etiquetas(r, 'FECAEDetResponse')[0] || '';
  return {
    resultado: etiqueta(det, 'Resultado') || etiqueta(r, 'Resultado'),
    cae: etiqueta(det, 'CAE') || null,
    cae_vto: etiqueta(det, 'CAEFchVto') || null,
    observaciones: mensajes(det, 'Obs'),
    errores: mensajes(r, 'Err'),
  };
}

module.exports = {
  DIRECCIONES, ErrorDeConexion, direcciones, pedidoDeAcceso, pedirTicket, estadoServidores, llamarWsfe, mensajes,
  ultimoAutorizado, consultar, solicitarCAE, etiqueta, etiquetas, aXml, desescapar, escapar,
  idUnico: () => crypto.randomUUID(),
};
