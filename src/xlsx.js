'use strict';

/**
 * Arma un .xlsx sencillo sin instalar nada: un xlsx es un zip con unos XML adentro.
 *
 *   armarXlsx([{ nombre, anchos: [12, 40], filas: [[celda, ...], ...], encabezado: 4 }])
 *
 * Una celda es un texto, un numero, null, o { v, e } con el estilo:
 *   titulo | nota | cabecera | fecha (v = 'AAAA-MM-DD') | plata | total | totalPlata
 * `encabezado` es la fila (desde 1) de los titulos de columna: queda fija y con filtros.
 */

const zlib = require('zlib');

const ESTILOS = ['normal', 'titulo', 'nota', 'cabecera', 'fecha', 'plata', 'total', 'totalPlata'];

// Los caracteres de control no son validos en XML y Excel no abriria el archivo
const xml = (t) => String(t)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function columna(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Excel cuenta los dias desde el 30/12/1899. */
function serieDeFecha(texto) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(texto || ''));
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) / 864e5 + 25569 : null;
}

function celda(c, fila, col) {
  if (c === null || c === undefined || c === '') return '';
  let { v, e = 'normal' } = typeof c === 'object' ? c : { v: c };
  if (e === 'fecha') v = serieDeFecha(v);
  if (v === null || v === undefined || v === '') return '';
  const ref = `r="${columna(col)}${fila}" s="${ESTILOS.indexOf(e)}"`;
  return typeof v === 'number'
    ? `<c ${ref}><v>${v}</v></c>`
    : `<c ${ref} t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
}

function hoja({ filas, anchos, encabezado }) {
  const cols = anchos.map((a, i) => `<col min="${i + 1}" max="${i + 1}" width="${a}" customWidth="1"/>`).join('');
  const cuerpo = filas.map((f, i) => `<row r="${i + 1}">${f.map((c, j) => celda(c, i + 1, j)).join('')}</row>`).join('');
  const vista = encabezado
    ? `<sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${encabezado}" topLeftCell="A${encabezado + 1}" activePane="bottomLeft" state="frozen"/></sheetView>`
    : '<sheetView workbookViewId="0" showGridLines="0"/>';
  const filtro = encabezado && filas.length > encabezado
    ? `<autoFilter ref="A${encabezado}:${columna(filas[encabezado - 1].length - 1)}${filas.length}"/>` : '';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetViews>${vista}</sheetViews><cols>${cols}</cols><sheetData>${cuerpo}</sheetData>${filtro}` +
    '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
    '<pageSetup orientation="landscape" fitToHeight="0"/></worksheet>';
}

const ESTILOS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="&quot;$&quot;\\ #,##0.00"/></numFmts>' +
  '<fonts count="5"><font><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="16"/><name val="Calibri"/></font>' +
  '<font><i/><sz val="10"/><color rgb="FF666666"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF333333"/></patternFill></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFEEEEEE"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="8">' +
  [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 2], [164, 0, 0], [165, 0, 0], [0, 4, 3], [165, 4, 3]]
    .map(([n, f, r]) => `<xf numFmtId="${n}" fontId="${f}" fillId="${r}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`).join('') +
  '</cellXfs></styleSheet>';

/** Zip minimo. Fecha fija: los mismos datos dan siempre el mismo archivo. */
function zip(archivos) {
  const partes = [];
  const indice = [];
  let lugar = 0;
  for (const [nombre, texto] of archivos) {
    const n = Buffer.from(nombre);
    const datos = Buffer.from(texto);
    const chico = zlib.deflateRawSync(datos);
    const comun = Buffer.alloc(26);
    comun.writeUInt16LE(20, 0);
    comun.writeUInt16LE(0x0800, 2);
    comun.writeUInt16LE(8, 4);
    comun.writeUInt16LE(0x5c21, 8);
    comun.writeUInt32LE(zlib.crc32(datos), 10);
    comun.writeUInt32LE(chico.length, 14);
    comun.writeUInt32LE(datos.length, 18);
    comun.writeUInt16LE(n.length, 22);
    const final = Buffer.alloc(14);
    final.writeUInt32LE(lugar, 10);
    indice.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), comun, final, n);
    partes.push(Buffer.from([0x50, 0x4b, 3, 4]), comun, n, chico);
    lugar += 30 + n.length + chico.length;
  }
  const largo = indice.reduce((s, b) => s + b.length, 0);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(archivos.length, 8);
  fin.writeUInt16LE(archivos.length, 10);
  fin.writeUInt32LE(largo, 12);
  fin.writeUInt32LE(lugar, 16);
  return Buffer.concat([...partes, ...indice, fin]);
}

function armarXlsx(hojas) {
  const cab = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const n = hojas.length;
  return zip([
    ['[Content_Types].xml', `${cab}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/>` +
      hojas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ct}.worksheet+xml"/>`).join('') + '</Types>'],
    ['_rels/.rels', `${cab}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${cab}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>` +
      hojas.map((h, i) => `<sheet name="${xml(h.nombre)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', `${cab}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      hojas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${n + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', ESTILOS_XML],
    ...hojas.map((h, i) => [`xl/worksheets/sheet${i + 1}.xml`, hoja(h)]),
  ]);
}

module.exports = { armarXlsx };
