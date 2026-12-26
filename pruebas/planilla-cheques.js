// Pruebas de la carpeta "Cheques y facturas" de Drive, con una base inventada.
//   node pruebas/planilla-cheques.js     (o npm test, que corre todas)
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-drive-'));
const datos = path.join(tmp, 'datos');
const destino = path.join(tmp, 'drive');
process.env.MANANTIAL_DATA_DIR = datos;
const { db } = require('../src/db');
const { actualizar, armarHojas, leerBase } = require('../src/cheques-facturas-drive');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const texto = (h) => h.filas.map((f) => f.map((c) => (c && typeof c === 'object' ? c.v : c) ?? '').join('|')).join('\n');
const guion = path.join(RAIZ, 'src', 'cheques-facturas-drive.js');
const correr = () => spawnSync(process.execPath, [guion], { encoding: 'utf8', env: { ...process.env, MANANTIAL_CHEQUES_EN: destino } });

console.log('\nPRUEBAS DE CHEQUES Y FACTURAS EN DRIVE\n');
try {
  // Base recien creada: sin cheques, sin facturas y sin la tabla del facturador
  let r = actualizar(destino, '2026-12-23');
  chequear('Con la base vacía arma la planilla igual', r.cambio && r.cheques === 0 && fs.existsSync(path.join(destino, 'Cheques y facturas.xlsx')));

  const ch = db.prepare(`INSERT INTO cheques (tipo, numero, banco, importe, fecha_emision, fecha_cobro, contraparte, estado, fecha_estado, observaciones)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  ch.run('emitido', '00000101', 'BBVA', 1000.10, '2026-12-01', '2027-01-10', 'Corralón <Uno> & Cía', 'entregado', '2026-12-01', 'con "comillas"\u0001');
  ch.run('emitido', '00000102', 'BBVA', 2000.20, null, '2026-12-20', 'Dos', 'entregado', '2026-12-01', null);
  ch.run('emitido', '00000103', 'BBVA', 9999, null, '2026-12-20', 'Tres', 'debitado', '2026-12-20', null);
  ch.run('recibido', '00000104', 'Macro', 500, null, '2026-12-23', 'Cuatro', 'en_cartera', '2026-12-20', null);
  ch.run('recibido', '00000105', 'Macro', 700, null, '2027-01-23', 'Cinco', 'endosado', '2026-12-20', null);

  db.exec(`CREATE TABLE facturas_directas (id INTEGER PRIMARY KEY, ambiente TEXT, clase TEXT, letra TEXT, cbte_tipo INTEGER,
    punto_venta INTEGER, numero INTEGER, fecha TEXT, doc_tipo INTEGER, doc_nro TEXT, receptor_nombre TEXT, condicion_venta TEXT,
    referencia TEXT, neto REAL, iva REAL, total REAL, estado TEXT, cae TEXT, factura_asociada_id INTEGER, pdf TEXT)`);
  const pdf = path.join(tmp, 'factura.pdf');
  fs.writeFileSync(pdf, 'PDF DE PRUEBA');
  const fa = db.prepare(`INSERT INTO facturas_directas VALUES (?,?,?,?,?,8,?,?,?,?,?,'Contado',NULL,?,?,?,?,?,?,?)`);
  fa.run(1, 'produccion', 'factura', 'A', 1, 1, '2026-11-30', 80, '30111111118', 'Obra: "La/Loma" S.A.', 100, 21, 121, 'autorizada', '111', null, pdf);
  fa.run(2, 'produccion', 'nota_credito', 'A', 3, 1, '2026-12-01', 80, '30111111118', 'Obra', 100, 21, 121, 'autorizada', '112', 1, pdf);
  fa.run(3, 'produccion', 'factura', 'B', 6, 1, '2026-12-02', 99, '0', 'Consumidor final', 200, 42, 242, 'autorizada', '113', null, path.join(tmp, 'no-esta.pdf'));
  fa.run(4, 'homologacion', 'factura', 'A', 1, 1, '2026-12-02', 80, '1', 'DE PRUEBA', 1, 1, 1, 'autorizada', '114', null, pdf);
  fa.run(5, 'produccion', 'factura', 'A', 1, null, '2026-12-02', 80, '1', 'BORRADOR', 1, 1, 1, 'borrador', null, null, null);

  r = actualizar(destino, '2026-12-23');
  chequear('Cuenta solo las facturas de verdad', r.facturas === 3 && r.sinPdf === 1, JSON.stringify(r));
  const nov = path.join(destino, 'Facturas', '2026-11');
  const pdfs = fs.readdirSync(nov);
  chequear('Guarda el PDF en su mes, con un nombre que Windows acepta', pdfs.length === 1 && pdfs[0] === '2026-11-30 Factura A 00008-00000001 - Obra La Loma S.A.pdf', pdfs.join());
  chequear('El PDF es el mismo', fs.readFileSync(path.join(nov, pdfs[0]), 'utf8') === 'PDF DE PRUEBA');

  const base = leerBase();
  base.facturas.forEach((f) => { f.archivo = null; });
  const [resumen, aPagar, aCobrar, todos, facturas] = armarHojas(base, '2026-12-23');
  chequear('A pagar: solo los entregados, por fecha', /00000102[\s\S]*00000101/.test(texto(aPagar)) && !texto(aPagar).includes('00000103'));
  chequear('A pagar: avisa el que ya pasó de fecha', /00000102\|\|¿Ya se debitó\?/.test(texto(aPagar)), texto(aPagar));
  chequear('A cobrar: en cartera sí, endosado no', texto(aCobrar).includes('00000104||Es hoy') && !texto(aCobrar).includes('00000105'), texto(aCobrar));
  chequear('El resumen suma bien', texto(resumen).includes('A pagar|2|3000.3') && texto(resumen).includes('A cobrar|1|500'), texto(resumen));
  chequear('La nota de crédito resta', texto(resumen).includes('12/2026|2|121|100|21'), texto(resumen));
  chequear('Marca la factura anulada', /Factura A\|00008-00000001\|.*\|Sí\|111/.test(texto(facturas)), texto(facturas));
  chequear('La lista completa los tiene a todos', ['101', '102', '103', '104', '105'].every((n) => texto(todos).includes('00000' + n)));

  // Se guarda y se saltea igual que cuando corre sola
  let p = correr();
  chequear('Corre sola sin errores', p.status === 0, p.stderr);
  p = correr();
  chequear('Si nada cambió, no la vuelve a subir', /ya estaba al dia/.test(p.stdout) && /0 PDF nuevos/.test(p.stdout), p.stdout);
  db.prepare("UPDATE cheques SET estado = 'debitado' WHERE numero = '00000102'").run();
  p = correr();
  chequear('Si cambia un cheque, se actualiza', /Planilla actualizada/.test(p.stdout), p.stdout);

  const antes = fs.readFileSync(path.join(datos, 'manantial.db')).length;
  db.close();
  p = correr();
  chequear('Funciona también con el sistema cerrado', p.status === 0, p.stderr);
  chequear('No toca la base', fs.readFileSync(path.join(datos, 'manantial.db')).length >= antes && !/INSERT|UPDATE|DELETE/.test(fs.readFileSync(guion, 'utf8')));

  // Quien la abra tiene que poder leerla: tar de Windows abre el zip y revisa cada parte
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const z = spawnSync(tar, ['-xOf', path.join(destino, 'Cheques y facturas.xlsx'), 'xl/worksheets/sheet2.xml'], { encoding: 'utf8' });
  chequear('El archivo abre y los símbolos raros no lo rompen', z.status === 0 && z.stdout.includes('Corralón &lt;Uno&gt; &amp; Cía') && !z.stdout.includes('\u0001'), z.stderr);
} catch (e) {
  mal++;
  console.log('  FALLA', e.stack);
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows a veces tarda en soltar el archivo */ }
console.log(`\n${ok} bien, ${mal} mal\n`);
process.exit(mal ? 1 : 0);
