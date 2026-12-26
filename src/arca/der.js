'use strict';

/**
 * Lo minimo de ASN.1 / DER para armar el pedido de certificado y la firma
 * que pide ARCA. Existe para no depender de OpenSSL ni de librerias: Node
 * firma y verifica solo, pero no sabe armar estos "sobres".
 */

function largo(n) {
  if (n < 0x80) return Buffer.from([n]);
  const b = [];
  while (n > 0) { b.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | b.length, ...b]);
}

function tlv(tag, ...partes) {
  const c = Buffer.concat(partes.map((x) => (Buffer.isBuffer(x) ? x : Buffer.from(x))));
  return Buffer.concat([Buffer.from([tag]), largo(c.length), c]);
}

const secuencia = (...x) => tlv(0x30, ...x);

/** SET OF en DER: los elementos van ordenados por sus bytes. */
const conjunto = (...x) => tlv(0x31, ...[...x].sort(Buffer.compare));

function entero(n) {
  if (Buffer.isBuffer(n)) return tlv(0x02, n);
  const b = [];
  do { b.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0);
  if (b[0] & 0x80) b.unshift(0);
  return tlv(0x02, Buffer.from(b));
}

function oid(texto) {
  const p = texto.split('.').map(Number);
  const bytes = [40 * p[0] + p[1]];
  for (const v of p.slice(2)) {
    const t = [];
    let x = v;
    do { t.unshift(x & 0x7f); x = Math.floor(x / 128); } while (x > 0);
    for (let i = 0; i < t.length - 1; i++) t[i] |= 0x80;
    bytes.push(...t);
  }
  return tlv(0x06, Buffer.from(bytes));
}

const nulo = () => Buffer.from([0x05, 0x00]);
const octetos = (b) => tlv(0x04, b);
const utf8 = (s) => tlv(0x0c, Buffer.from(String(s), 'utf8'));
const imprimible = (s) => tlv(0x13, Buffer.from(String(s), 'ascii'));
const bits = (b) => tlv(0x03, Buffer.from([0]), b);
/** [n] armado (constructed). Sirve para EXPLICIT y para IMPLICIT de SET/SEQUENCE. */
const contexto = (n, ...x) => tlv(0xa0 + n, ...x);

function horaUTC(fecha) {
  const d = (n) => String(n).padStart(2, '0');
  const s = String(fecha.getUTCFullYear()).slice(2) + d(fecha.getUTCMonth() + 1) + d(fecha.getUTCDate()) +
    d(fecha.getUTCHours()) + d(fecha.getUTCMinutes()) + d(fecha.getUTCSeconds()) + 'Z';
  return tlv(0x17, Buffer.from(s, 'ascii'));
}

/** Lee un elemento: etiqueta, donde empieza su contenido y donde termina. */
function leer(buf, pos = 0) {
  const tag = buf[pos];
  let l = buf[pos + 1];
  let p = pos + 2;
  if (l & 0x80) {
    const n = l & 0x7f;
    l = 0;
    for (let i = 0; i < n; i++) l = l * 256 + buf[p++];
  }
  return { tag, inicio: pos, cuerpo: p, fin: p + l, crudo: buf.subarray(pos, p + l), valor: buf.subarray(p, p + l) };
}

/** Los elementos que hay adentro de una SEQUENCE / SET / [n]. */
function hijos(buf, nodo) {
  const lista = [];
  let p = nodo.cuerpo;
  while (p < nodo.fin) {
    const h = leer(buf, p);
    lista.push(h);
    p = h.fin;
  }
  return lista;
}

module.exports = {
  tlv, secuencia, conjunto, entero, oid, nulo, octetos, utf8, imprimible, bits, contexto, horaUTC, leer, hijos,
};
