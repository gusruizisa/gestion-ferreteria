'use strict';

/**
 * Carpeta "Cheques y facturas" de Google Drive: una planilla con los cheques y las
 * facturas, y los PDF ordenados por mes. Es para mirarla desde cualquier lado.
 * La corre sola el Programador de tareas (tarea "El Manantial - Cheques y facturas").
 *
 *   node src/cheques-facturas-drive.js   actualizarla ahora
 *
 * Solo LEE la base. La planilla se rehace entera: lo que se escriba en ella se pierde.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { hoy } = require('./fechas');
const { armarXlsx } = require('./xlsx');

const DATOS = process.env.MANANTIAL_DATA_DIR || path.join(__dirname, '..', 'datos');
const REGISTRO = path.join(DATOS, 'cheques-facturas-drive.json');
const PLANILLA = 'Cheques y facturas.xlsx';

const leerRegistro = () => { try { return JSON.parse(fs.readFileSync(REGISTRO, 'utf8')); } catch (e) { return {}; } };
const anotar = (r) => { try { fs.writeFileSync(REGISTRO, JSON.stringify(r, null, 2)); } catch (e) { /* sin registro */ } };
const redondo = (n) => Math.round(n * 100) / 100;
const sumar = (lista, campo) => redondo(lista.reduce((s, x) => s + x[campo], 0));
const fechaAr = (f) => f.split('-').reverse().join('/');
/** 'en_cartera' -> 'En cartera' */
const enLimpio = (s) => (s[0].toUpperCase() + s.slice(1)).replace(/_/g, ' ');

function leerBase() {
  const db = new DatabaseSync(path.join(DATOS, 'manantial.db'), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const cheques = db.prepare(`
      SELECT ch.*, COALESCE(ch.contraparte, cl.nombre) AS quien
        FROM cheques ch LEFT JOIN clientes cl ON cl.id = ch.cliente_id
       ORDER BY ch.fecha_cobro, ch.id`).all();

    // Las del sistema y las del facturador. Las de prueba no van.
    const facturas = [];
    for (const tabla of ['facturas', 'facturas_directas']) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabla)) continue;
      facturas.push(...db.prepare(`
        SELECT f.*, EXISTS (SELECT 1 FROM ${tabla} n WHERE n.factura_asociada_id = f.id
                              AND n.clase = 'nota_credito' AND n.estado = 'autorizada') AS anulada
          FROM ${tabla} f
         WHERE f.ambiente = 'produccion' AND f.estado = 'autorizada'`).all());
    }
    for (const f of facturas) {
      const signo = f.clase === 'nota_credito' ? -1 : 1;
      f.nombre = `${f.clase === 'nota_credito' ? 'Nota de crédito' : 'Factura'} ${f.letra}`;
      f.numeroTexto = `${String(f.punto_venta).padStart(5, '0')}-${String(f.numero).padStart(8, '0')}`;
      for (const k of ['neto', 'iva', 'total']) f[k] = signo * f[k];
    }
    facturas.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.punto_venta - b.punto_venta ||
      a.cbte_tipo - b.cbte_tipo || a.numero - b.numero);
    return { cheques, facturas };
  } finally {
    db.close();
  }
}

/** Copia los PDF que falten. No borra nunca. */
function copiarPdfs(facturas, destino) {
  let nuevos = 0;
  for (const f of facturas) {
    // La ruta sale de la base: solo un PDF de esta PC, no cualquier archivo ni uno de la red
    if (!f.pdf || !/^[a-z]:[\\/].*\.pdf$/i.test(f.pdf) || !fs.existsSync(f.pdf)) { f.archivo = null; continue; }
    const cliente = f.receptor_nombre.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '');
    f.archivo = `${f.fecha.slice(0, 10)} ${f.nombre} ${f.numeroTexto} - ${cliente}.pdf`;
    const carpeta = path.join(destino, 'Facturas', f.fecha.slice(0, 7));
    const final = path.join(carpeta, f.archivo);
    if (fs.existsSync(final) && fs.statSync(final).size === fs.statSync(f.pdf).size) continue;
    fs.mkdirSync(carpeta, { recursive: true });
    fs.copyFileSync(f.pdf, final);
    nuevos++;
  }
  return nuevos;
}

function porMes(lista, campoFecha) {
  const meses = new Map();
  for (const x of lista) {
    const mes = x[campoFecha].slice(0, 7);
    if (!meses.has(mes)) meses.set(mes, []);
    meses.get(mes).push(x);
  }
  return [...meses].sort(([a], [b]) => a.localeCompare(b));
}

function armarHojas({ cheques, facturas }, dia) {
  const f = (v) => ({ v, e: 'fecha' });
  const p = (v) => ({ v, e: 'plata' });
  const titulos = (...t) => t.map((v) => ({ v, e: 'cabecera' }));
  const mesAr = (m) => `${m.slice(5)}/${m.slice(0, 4)}`;
  const arriba = (titulo, nota) => [[{ v: titulo, e: 'titulo' }], [{ v: nota, e: 'nota' }], []];

  const aPagar = cheques.filter((c) => c.tipo === 'emitido' && c.estado === 'entregado');
  const aCobrar = cheques.filter((c) => c.tipo === 'recibido' && ['en_cartera', 'depositado'].includes(c.estado));

  const resumen = [
    [{ v: 'El Manantial: cheques y facturas', e: 'titulo' }],
    [{ v: `Datos al ${fechaAr(dia)}. Se actualiza sola: los cambios se hacen en el sistema, no acá.`, e: 'nota' }],
    [],
    titulos('Cheques', 'Cantidad', 'Importe'),
    ['A pagar', aPagar.length, p(sumar(aPagar, 'importe'))],
    ['A cobrar', aCobrar.length, p(sumar(aCobrar, 'importe'))],
    [],
    titulos('A pagar por mes', 'Cantidad', 'Importe'),
    ...porMes(aPagar, 'fecha_cobro').map(([m, l]) => [mesAr(m), l.length, p(sumar(l, 'importe'))]),
    [],
    titulos('Facturado por mes', 'Cantidad', 'Total', 'Neto', 'IVA'),
    ...porMes(facturas, 'fecha').map(([m, l]) =>
      [mesAr(m), l.length, p(sumar(l, 'total')), p(sumar(l, 'neto')), p(sumar(l, 'iva'))]),
    [{ v: 'Las notas de crédito restan.', e: 'nota' }],
  ];

  const pendientes = (nombre, lista, quien, avisoViejo) => ({
    nombre,
    encabezado: 4,
    anchos: [13, 17, 46, 12, 14, 13, 22, 80],
    filas: [
      ...arriba(`Cheques ${nombre.toLowerCase()}: ${lista.length}`, `Total $ ${sumar(lista, 'importe').toLocaleString('es-AR', { minimumFractionDigits: 2 })}. Datos al ${fechaAr(dia)}.`),
      titulos('Fecha', 'Importe', quien, 'Banco', 'N° cheque', 'Emitido', 'Aviso', 'Observaciones'),
      ...lista.map((c) => [f(c.fecha_cobro), p(c.importe), c.quien, c.banco, c.numero, f(c.fecha_emision),
        c.fecha_cobro < dia ? avisoViejo : c.fecha_cobro === dia ? 'Es hoy' : null, c.observaciones]),
    ],
  });

  return [
    { nombre: 'Resumen', anchos: [36, 12, 19, 19, 19], filas: resumen },
    pendientes('A pagar', aPagar, 'A quién', '¿Ya se debitó?'),
    pendientes('A cobrar', aCobrar, 'De quién', '¿Ya se cobró?'),
    {
      nombre: 'Todos los cheques',
      encabezado: 4,
      anchos: [13, 11, 13, 17, 46, 12, 14, 13, 13, 80],
      filas: [
        ...arriba('Todos los cheques', `Datos al ${fechaAr(dia)}.`),
        titulos('Fecha', 'Tipo', 'Estado', 'Importe', 'De / para quién', 'Banco', 'N° cheque', 'Emitido', 'Últ. cambio', 'Observaciones'),
        ...cheques.map((c) => [f(c.fecha_cobro), enLimpio(c.tipo), enLimpio(c.estado), p(c.importe), c.quien,
          c.banco, c.numero, f(c.fecha_emision), f(c.fecha_estado), c.observaciones]),
      ],
    },
    {
      nombre: 'Facturas',
      encabezado: 4,
      anchos: [13, 19, 17, 40, 15, 17, 17, 17, 22, 38, 12, 17, 80],
      filas: [
        ...arriba('Facturas emitidas', `Datos al ${fechaAr(dia)}. Los PDF están en la carpeta Facturas, por mes.`),
        titulos('Fecha', 'Comprobante', 'Número', 'Cliente', 'CUIT / DNI', 'Neto', 'IVA', 'Total', 'Condición', 'Referencia', 'Anulada', 'CAE', 'PDF'),
        ...facturas.map((x) => [f(x.fecha), x.nombre, x.numeroTexto, x.receptor_nombre, x.doc_tipo === 99 ? null : x.doc_nro,
          p(x.neto), p(x.iva), p(x.total), x.condicion_venta, x.referencia, x.anulada ? 'Sí' : null, x.cae,
          x.archivo || 'Sin PDF guardado: imprimilo desde el sistema']),
      ],
    },
  ];
}

function actualizar(destino, dia = hoy()) {
  const base = leerBase();
  fs.mkdirSync(destino, { recursive: true });
  const pdfNuevos = copiarPdfs(base.facturas, destino);
  const xlsx = armarXlsx(armarHojas(base, dia));

  // Si no cambio nada no se vuelve a subir
  const huella = crypto.createHash('sha256').update(xlsx).digest('hex');
  const final = path.join(destino, PLANILLA);
  const cambio = leerRegistro().huella !== huella || !fs.existsSync(final);
  if (cambio) fs.writeFileSync(final, xlsx);
  return { huella, cambio, pdfNuevos, cheques: base.cheques.length, facturas: base.facturas.length, sinPdf: base.facturas.filter((f) => !f.archivo).length };
}

if (require.main === module) {
  try {
    const destino = process.env.MANANTIAL_CHEQUES_EN || path.join(require('./drive').miUnidad(), 'Cheques y facturas');
    const r = actualizar(destino);
    anotar({ ultima_ok: new Date().toISOString(), carpeta: destino, ...r });
    console.log(`\n  ${r.cambio ? 'Planilla actualizada' : 'La planilla ya estaba al dia'}: ${r.cheques} cheques y ${r.facturas} facturas (${r.pdfNuevos} PDF nuevos).`);
    if (r.sinPdf) console.log(`  ${r.sinPdf} facturas no tienen PDF guardado en esta PC.`);
    console.log(`  ${destino}\n`);
  } catch (e) {
    const abierta = ['EBUSY', 'EPERM', 'EACCES'].includes(e.code);
    const motivo = abierta ? `La planilla está abierta en Excel: cerrala y se actualiza sola. (${e.message})` : e.message;
    anotar({ ...leerRegistro(), error: motivo, fallo: new Date().toISOString() });
    console.error(`\n  No se pudo actualizar: ${motivo}\n`);
    process.exitCode = 1;
  }
}

module.exports = { actualizar, armarHojas, leerBase };
