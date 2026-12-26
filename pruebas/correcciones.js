// Pruebas de los errores corregidos en la revision de diciembre de 2026.
// Cada una reproduce la falla tal como pasaba.
//   node pruebas/correcciones.js     (o npm test, que corre todas)
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { levantar } = require('./base');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle && typeof detalle === 'object' ? JSON.stringify(detalle) : detalle}`); }
}
const cuerpo = (o, method = 'POST') => ({ method, body: JSON.stringify(o) });

/** La capa de SQLite sola, sin servidor. */
function probarBase() {
  const { abrir } = require('../src/sqlite');
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-pruebas-'));
  const ruta = path.join(carpeta, 'x.db');
  const db = abrir(ruta);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE a (id INTEGER PRIMARY KEY, v INTEGER);
           CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id) DEFERRABLE INITIALLY DEFERRED);`);

  // Una clave foranea diferida hace fallar justo el COMMIT
  let fallo = null;
  try { db.transaction(() => db.prepare('INSERT INTO b (a_id) VALUES (99)').run())(); } catch (e) { fallo = e.message; }
  let despues = null;
  try { db.transaction(() => db.prepare('INSERT INTO a (v) VALUES (1)').run())(); } catch (e) { despues = e.message; }
  chequear('Si falla el cierre de una operación, la siguiente anda igual', /FOREIGN KEY/i.test(fallo) && !despues, { fallo, despues });

  // Una adentro de otra: la de adentro se deshace sola y la de afuera sigue
  db.transaction(() => {
    db.prepare('INSERT INTO a (v) VALUES (2)').run();
    try { db.transaction(() => { db.prepare('INSERT INTO a (v) VALUES (3)').run(); throw new Error('no'); })(); } catch (e) { /* a proposito */ }
  })();
  chequear('Una operación adentro de otra se deshace sola', db.prepare('SELECT group_concat(v) AS v FROM a').get().v === '1,2');

  chequear('La base espera su turno en vez de fallar', db.prepare('PRAGMA busy_timeout').get().timeout === 5000);

  // Mientras uno esta en medio de una operacion, otro no puede empezar a escribir
  const otra = abrir(ruta);
  otra.pragma('busy_timeout = 0');
  let bloqueo = null;
  db.transaction(() => {
    db.prepare('SELECT * FROM a').all();
    try { otra.transaction(() => 1)(); } catch (e) { bloqueo = e.message; }
  })();
  chequear('Dos operaciones no se pisan leyendo el mismo stock', /locked/.test(bloqueo || ''), bloqueo);
  otra.close(); db.close();
  fs.rmSync(carpeta, { recursive: true, force: true });
}

let nro = 0;
/** Crea un producto con stock y devuelve su id. */
async function producto(s, datos = {}, stock = 0) {
  const dep = await local(s);
  const r = await s.pedir('/productos', cuerpo({ nombre: `Articulo ${++nro}`, unidad: 'un', categoria: 'Varios', deposito_id: dep, stock_inicial: stock, ...datos }));
  if (r.estado !== 200) throw new Error(JSON.stringify(r.cuerpo));
  return r.cuerpo.data.id;
}
async function locales(s) { return (await s.pedir('/catalogos')).cuerpo.data.depositos.map((d) => d.id); }
async function local(s) { return (await locales(s))[0]; }
async function cliente(s, nombre) {
  return (await s.pedir('/clientes', cuerpo({ nombre, deposito_id: await local(s) }))).cuerpo.data.id;
}
const saldo = async (s, id) => (await s.pedir(`/clientes/${id}/cuenta`)).cuerpo.data.saldo;
const manana = () => new Date(Date.now() + 86400000 * 2).toISOString().slice(0, 10);

async function cuentas(s) {
  const { pedir } = s;
  // ---------- cheque rechazado ----------
  const c = await cliente(s, 'Cliente del cheque');
  await pedir(`/clientes/${c}/cargos`, cuerpo({ concepto: 'Deuda', importe: 50000 }));
  let r = await pedir(`/clientes/${c}/pagos`, cuerpo({ importe: 50000, forma_pago: 'Cheque', cheque: { numero: '111', banco: 'Macro', fecha_cobro: manana() } }));
  const pago = r.cuerpo.data.movimiento;
  const estadoCheque = (estado) => pedir(`/cheques/${pago.cheque_id}/estado`, cuerpo({ estado }));
  await estadoCheque('rechazado');
  chequear('Cheque rechazado: la deuda vuelve una vez', await saldo(s, c) === 50000);
  r = await pedir(`/cuentas/movimientos/${pago.id}/anular`, cuerpo({ motivo: 'rebotó' }));
  chequear('Anular además el pago no la cobra dos veces', r.estado === 400 && /ya se volvió a cargar/.test(r.cuerpo.error) && await saldo(s, c) === 50000, r.cuerpo);
  r = await estadoCheque('cobrado');
  chequear('Si el cheque al final se cobró, la deuda se va', r.cuerpo.data.cuenta_corregida?.importe === 50000 && await saldo(s, c) === 0, await saldo(s, c));
  await estadoCheque('rechazado');
  chequear('Y si vuelve a figurar rechazado, vuelve la deuda', await saldo(s, c) === 50000);

  // ---------- precio arreglado de palabra ----------
  const p = await producto(s, { precio_venta: '' }, 100);
  const c2 = await cliente(s, 'Cliente con precio arreglado');
  await pedir(`/clientes/${c2}/cargos`, cuerpo({ items: [{ producto_id: p, cantidad: 1, precio_unitario: 8000 }] }));
  const precio = (v) => pedir('/productos/' + p, cuerpo({ precio_venta: v }, 'PUT'));
  await precio(10000);
  chequear('Cargar el primer precio de lista no cambia lo arreglado', await saldo(s, c2) === 8000, await saldo(s, c2));
  await precio(12000);
  chequear('Desde ahí la deuda sigue a la lista (+20 %)', await saldo(s, c2) === 9600, await saldo(s, c2));
}

async function plata(s) {
  const { pedir } = s;
  const dep = await local(s);
  const balance = async () => (await pedir('/balance?dias=30')).cuerpo.data;
  const b0 = await balance();

  // ---------- ganancia ----------
  const p = await producto(s, { ultimo_costo: 1000, precio_venta: 1210 }, 100);
  await pedir('/ventas', cuerpo({ deposito_id: dep, forma_pago: 'Efectivo', items: [{ producto_id: p, cantidad: 10 }] }));
  let b = await balance();
  chequear('Vender al costo más IVA no figura como ganancia', b.pasado.ganancia_bruta === b0.pasado.ganancia_bruta, b.pasado.ganancia_bruta);
  const p2 = await producto(s, { ultimo_costo: 1000, precio_venta: 2210, alicuota_iva: 10.5 }, 100);
  await pedir('/ventas', cuerpo({ deposito_id: dep, forma_pago: 'Efectivo', items: [{ producto_id: p2, cantidad: 1 }] }));
  b = await balance();
  chequear('Usa el IVA de cada producto (10,5 %)', b.pasado.ganancia_bruta - b0.pasado.ganancia_bruta === 1000, b.pasado.ganancia_bruta);

  // ---------- cheques recibidos ----------
  const c = await cliente(s, 'Cliente del balance');
  await pedir(`/clientes/${c}/cargos`, cuerpo({ concepto: 'Deuda', importe: 30000 }));
  const b1 = await balance();
  const pago = (await pedir(`/clientes/${c}/pagos`, cuerpo({ importe: 30000, forma_pago: 'Cheque', cheque: { numero: '222', banco: 'Macro', fecha_cobro: manana() } }))).cuerpo.data.movimiento;
  const estadoCheque = (estado) => pedir(`/cheques/${pago.cheque_id}/estado`, cuerpo({ estado }));
  b = await balance();
  chequear('Un cheque recibido está a cobrar, todavía no entró', b.pasado.entro === b1.pasado.entro && b.futuro.a_cobrar === b1.futuro.a_cobrar + 30000, b.pasado);
  await estadoCheque('cobrado');
  b = await balance();
  chequear('Cuando se cobra entra, y deja de estar a cobrar', b.pasado.entro === b1.pasado.entro + 30000 && b.futuro.a_cobrar === b1.futuro.a_cobrar &&
    b.pasado.entro_cheques === b1.pasado.entro_cheques + 30000, b.pasado);
  await estadoCheque('rechazado');
  b = await balance();
  chequear('Uno rechazado no queda como plata que entró', b.pasado.entro === b1.pasado.entro, b.pasado.entro);

  // ---------- calendario ----------
  const dia = '2031-05-10';
  const alta = async (tipo, numero, importe, estado) => {
    const ch = (await pedir('/cheques', cuerpo({ tipo, numero, banco: 'Nación', importe, fecha_cobro: dia }))).cuerpo.data;
    if (estado) await pedir(`/cheques/${ch.id}/estado`, cuerpo({ estado }));
  };
  await alta('recibido', 'C1', 1000); await alta('recibido', 'C2', 200, 'cobrado'); await alta('recibido', 'C3', 5000, 'rechazado');
  await alta('recibido', 'C4', 7000, 'endosado'); await alta('emitido', 'C5', 300); await alta('emitido', 'C6', 9000, 'anulado');
  const d = (await pedir('/cheques/calendario?anio=2031&mes=5')).cuerpo.data.dias[0];
  chequear('El calendario no suma rechazados, endosados ni anulados', d.entra === 1200 && d.sale === 300 && d.cantidad === 6, { entra: d.entra, sale: d.sale });
}

async function ventas(s) {
  const { pedir } = s;
  const dep = await local(s);
  const vender = (datos) => pedir('/ventas', cuerpo({ deposito_id: dep, forma_pago: 'Efectivo', ...datos }));
  const stock = async (id) => (await pedir('/productos/' + id)).cuerpo.data.stock_total;

  // ---------- producto sin precio ----------
  const sinPrecio = await producto(s, { precio_venta: '', ultimo_costo: 500 }, 50);
  let r = await vender({ items: [{ producto_id: sinPrecio, cantidad: 1 }] });
  chequear('Un producto sin precio no se vende a $ 0 sin avisar', r.estado === 400 && /no tiene precio/.test(r.cuerpo.error), r.cuerpo);
  r = await vender({ items: [{ producto_id: sinPrecio, cantidad: 1, precio_unitario: null }] });
  chequear('Tampoco si el precio llega vacío', r.estado === 400, r.cuerpo);
  r = await vender({ items: [{ producto_id: sinPrecio, cantidad: 1, precio_unitario: 900 }] });
  chequear('Con el precio escrito en la venta, sí', r.estado === 200 && r.cuerpo.data.total === 900, r.cuerpo);
  r = await vender({ items: [{ producto_id: sinPrecio, cantidad: 1, precio_unitario: 0 }] });
  chequear('Y si va sin cargo a propósito (0), también', r.estado === 200 && r.cuerpo.data.total === 0, r.cuerpo);

  // ---------- venta con cheque ----------
  const p = await producto(s, { precio_venta: 100, unidades_por_bulto: 50 }, 1000);
  const enCheques = async (n) => (await pedir('/cheques?q=' + n)).cuerpo.data;
  r = await vender({ forma_pago: 'Cheque', items: [{ producto_id: p, cantidad: 1 }] });
  chequear('Cobrar con cheque pide los datos del cheque', r.estado === 400 && /cheque/.test(r.cuerpo.error) && await stock(p) === 1000, r.cuerpo);
  const ch = (numero) => ({ numero, banco: 'Galicia', fecha_cobro: manana() });
  const conCheque = (numero) => vender({ forma_pago: 'Cheque', cheque: ch(numero), cliente_nombre: 'Juan', items: [{ producto_id: p, cantidad: 1 }] });
  r = await conCheque('V-501');
  let lista = await enCheques('V-501');
  chequear('El cheque de la venta queda en Cheques', r.estado === 200 && lista.length === 1 && lista[0].importe === 100 && lista[0].estado === 'en_cartera' &&
    lista[0].documento_id === r.cuerpo.data.id && lista[0].contraparte === 'Juan', lista);
  const chico = await vender({ forma_pago: 'Cheque', cheque: { ...ch('V-500'), importe: 40 }, items: [{ producto_id: p, cantidad: 1 }] });
  chequear('Un cheque por menos que la venta no la da por cobrada', chico.estado === 400 && await stock(p) === 999, chico.cuerpo);
  const repetido = await conCheque('V-501');
  chequear('Un cheque repetido no deja media venta', repetido.estado === 400 && await stock(p) === 999, repetido.cuerpo);
  await pedir(`/documentos/${r.cuerpo.data.id}/anular`, cuerpo({ motivo: 'x' }));
  chequear('Al anular la venta, el cheque en cartera se va', (await enCheques('V-501')).length === 0 && await stock(p) === 1000);
  r = await conCheque('V-502');
  await pedir(`/cheques/${(await enCheques('V-502'))[0].id}/estado`, cuerpo({ estado: 'cobrado' }));
  r = await pedir(`/documentos/${r.cuerpo.data.id}/anular`, cuerpo({ motivo: 'x' }));
  chequear('Uno ya cobrado queda, y avisa', r.estado === 200 && r.cuerpo.data.cheque?.numero === 'V-502' && (await enCheques('V-502')).length === 1, r.cuerpo);

  // ---------- anular despues de corregir el bulto ----------
  r = await vender({ items: [{ producto_id: p, cantidad: 1, ingresada_en: 'bulto' }, { producto_id: p, cantidad: 3 }] });
  const antes = await stock(p);
  await pedir('/productos/' + p, cuerpo({ unidades_por_bulto: 60 }, 'PUT'));
  await pedir(`/documentos/${r.cuerpo.data.id}/anular`, cuerpo({ motivo: 'x' }));
  chequear('Al anular vuelve lo que salió, aunque haya cambiado el bulto', antes === 947 && await stock(p) === 1000, [antes, await stock(p)]);

  // ---------- presupuesto a venta ----------
  const presupuestar = async () => (await pedir('/presupuestos', cuerpo({ deposito_id: dep, cliente_nombre: 'Ana', items: [{ producto_id: p, cantidad: 2 }] }))).cuerpo.data.id;
  r = await pedir(`/presupuestos/${await presupuestar()}/convertir`, cuerpo({ forma_pago: 'Transferencia' }));
  chequear('El presupuesto convertido guarda con qué pagó', r.cuerpo.data.forma_pago === 'Transferencia', r.cuerpo.data.forma_pago);
  r = await pedir(`/presupuestos/${await presupuestar()}/convertir`, cuerpo({}));
  chequear('Y si no se dijo, no inventa una forma de pago', r.estado === 200 && r.cuerpo.data.forma_pago === null, r.cuerpo.data.forma_pago);
  r = await pedir(`/presupuestos/${await presupuestar()}/convertir`, cuerpo({ forma_pago: 'Cheque', cheque: ch('P-77') }));
  chequear('También se puede cobrar con cheque', r.estado === 200 && (await enCheques('P-77')).length === 1, r.cuerpo);

  // ---------- ajuste con una cantidad que no se entiende ----------
  r = await pedir('/movimientos', cuerpo({ producto_id: p, deposito_id: dep, tipo: 'ajuste', motivo: 'inventario', cantidad: '12,5' }));
  chequear('Un ajuste con una cantidad ilegible no deja el stock en cero', r.estado === 400 && await stock(p) > 900, r.cuerpo);
}

async function productos(s) {
  const { pedir } = s;
  const [dep, dep2] = await locales(s);
  const ficha = async (id) => (await pedir('/productos/' + id)).cuerpo.data.producto;

  // ---------- guardar a medias ----------
  const p = await producto(s, { nombre: 'Original', precio_venta: 10 });
  let r = await pedir('/productos/' + p, cuerpo({ deposito_id: dep, nombre: 'Cambiado', precio_venta: 99, stock_minimo: 10, stock_maximo: 5 }, 'PUT'));
  let f = await ficha(p);
  chequear('Si la ficha da error no se guarda la mitad', r.estado === 400 && f.nombre === 'Original' && f.precio_venta === 10, f);

  // ---------- codigos ----------
  const cat = { categoria: 'Zeta' };
  await producto(s, cat); const b = await producto(s, cat); await producto(s, cat);
  await pedir('/productos/' + b, cuerpo({ sku: 'OTRO-1' }, 'PUT'));
  r = await pedir('/productos', cuerpo({ nombre: 'Uno más', unidad: 'un', ...cat }));
  chequear('El código interno sugerido no choca con uno usado', r.estado === 200 && r.cuerpo.data.sku === 'ZET-0004', r.cuerpo);

  // ---------- baja y reactivacion ----------
  const v = await producto(s, { nombre: 'Se fue', codigo_barras: '7790000000123' });
  await pedir('/productos/' + v, { method: 'DELETE' });
  let bajas = (await pedir('/productos?deposito=0&estado=inactivo')).cuerpo.data;
  chequear('Los dados de baja se pueden ver', bajas.some((x) => x.producto_id === v), bajas.length);
  const nuevo = await producto(s, { nombre: 'Heredó el código', codigo_barras: '7790000000123' });
  r = await pedir(`/productos/${v}/reactivar`, cuerpo({}));
  chequear('No se reactiva si su código de barras ya es de otro', r.estado === 400 && /Heredó/.test(r.cuerpo.error), r.cuerpo);
  await pedir('/productos/' + nuevo, cuerpo({ codigo_barras: '' }, 'PUT'));
  r = await pedir(`/productos/${v}/reactivar`, cuerpo({}));
  chequear('Si no choca, vuelve al catálogo', r.estado === 200 && (await ficha(v)).activo === 1, r.cuerpo);

  // ---------- reposicion ----------
  for (let i = 0; i < 70; i++) await producto(s);
  const corto = (await pedir('/resumen?deposito=' + dep2)).cuerpo.data;
  const lista = (await pedir('/reposicion?deposito=' + dep2)).cuerpo.data;
  chequear('Reposición trae todo lo que falta, no los primeros 60', lista.length > 70 && lista.length === corto.reponer_total, [lista.length, corto.reponer_total]);
  chequear('El panel recibe solo los que muestra', corto.reponer.length === 8, corto.reponer.length);
}

async function buscador(s) {
  const { pedir } = s;
  const dep = await local(s);
  const p = await producto(s, { nombre: 'Bisagra Rara', precio_venta: 100 }, 500);
  const ids = [];
  for (let i = 0; i < 3; i++) {
    ids.push((await pedir('/ventas', cuerpo({ deposito_id: dep, forma_pago: 'Efectivo', cliente_nombre: 'Buscado ' + i, items: [{ producto_id: p, cantidad: 1 }] }))).cuerpo.data);
  }
  const buscar = async (q) => (await pedir('/documentos?tipo=venta&' + new URLSearchParams(q))).cuerpo.data.map((d) => d.id);
  chequear('Las ventas se buscan por cliente', (await buscar({ q: 'buscado 1' })).join() === String(ids[1].id));
  chequear('Por un producto que llevó', (await buscar({ q: 'bisagra' })).length === 3);
  chequear('Por número, como sale en pantalla', (await buscar({ q: String(ids[0].numero).padStart(4, '0') })).includes(ids[0].id));
  const hoy = String(ids[0].fecha).slice(0, 10);
  chequear('Y por fecha', (await buscar({ q: 'bisagra', desde: hoy, hasta: hoy })).length === 3 && (await buscar({ q: 'bisagra', hasta: '2020-01-01' })).length === 0);
  chequear('Una fecha imposible se rechaza', (await pedir('/documentos?tipo=venta&desde=2026-02-31')).estado === 400);

  // ---------- los numeros del menu, en un pedido ----------
  const a = (await pedir('/avisos?deposito=0')).cuerpo.data;
  const cc = (await pedir('/cuentas?solo_deuda=1')).cuerpo.data.totales;
  const ch = (await pedir('/cheques?pendientes=1')).cuerpo.data.length;
  const r = (await pedir('/resumen?deposito=0')).cuerpo.data;
  chequear('Los avisos del menú coinciden con cada pantalla', a.cuentas.a_cobrar === cc.a_cobrar && a.cuentas.clientes_con_deuda === cc.clientes_con_deuda
    && a.cheques.pendientes === ch && a.productos === r.total && a.a_reponer === r.reponer_total, { a, cc, ch, r: [r.total, r.reponer_total] });
  // Con todo lo cargado por las otras pruebas (pagos, cheques, anulados, a favor)
  const cuentas = (await pedir('/cuentas')).cuerpo.data.cuentas;
  let distintas = 0;
  for (const c of cuentas) {
    const ficha = (await pedir(`/clientes/${c.id}/cuenta`)).cuerpo.data;
    if (Math.abs(ficha.saldo - c.saldo) > 0.005 || (ficha.debe_desde || null) !== (c.debe_desde || null)) distintas++;
  }
  chequear('El saldo del listado es el de la ficha, cliente por cliente', cuentas.length > 2 && distintas === 0, [cuentas.length, distintas]);
}

async function velocidad(s) {
  const raiz = s.base.replace('/api', '');
  const pedido = (cabeceras) => new Promise((si, no) => require('http').get(raiz + '/app.js', { headers: cabeceras }, (r) => {
    let n = 0; r.on('data', (d) => { n += d.length; }); r.on('end', () => si({ r, n }));
  }).on('error', no));
  const entero = await pedido({});
  const gz = await pedido({ 'Accept-Encoding': 'gzip' });
  chequear('Las pantallas viajan comprimidas', gz.r.headers['content-encoding'] === 'gzip' && gz.n < entero.n / 2 && !entero.r.headers['content-encoding'], [entero.n, gz.n]);
  const otra = await pedido({ 'If-None-Match': 'W/' + gz.r.headers.etag });
  chequear('Y si no cambiaron no se vuelven a mandar', otra.r.statusCode === 304 && otra.n === 0, otra.r.statusCode);
}

/** Copias e importador: se prueban en un proceso aparte, con su propia carpeta. */
function probarScripts() {
  const { spawnSync } = require('child_process');
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-scripts-'));
  const correr = (args) => {
    const r = spawnSync(process.execPath, args, { cwd: RAIZ, encoding: 'utf8', env: { ...process.env, MANANTIAL_DATA_DIR: carpeta } });
    return r.stdout + r.stderr;
  };
  const dato = (codigo) => JSON.parse(correr(['-e', codigo]).trim().split('\n').pop());

  const c = dato(`
    const b = require('./src/backup'); const { db } = require('./src/db'); const fs = require('fs'); const path = require('path');
    const dir = path.join(process.env.MANANTIAL_DATA_DIR, 'backups');
    const primera = !!b.copiarSiHaceFalta();
    const enseguida = !!b.copiarSiHaceFalta();
    const vieja = new Date(Date.now() - 4 * 3600e3);
    for (const f of fs.readdirSync(dir)) { fs.renameSync(path.join(dir, f), path.join(dir, 'manantial-2020-01-01-00-00-00.db')); }
    fs.utimesSync(path.join(dir, 'manantial-2020-01-01-00-00-00.db'), vieja, vieja);
    db.prepare("INSERT INTO proveedores (nombre) VALUES ('X')").run();
    const conCambios = !!b.copiarSiHaceFalta();
    const nombres = [];
    for (let d = 40; d >= 1; d--) for (let h = 0; h < 4; h++) nombres.push('manantial-2026-' + (d > 20 ? '02' : '01') + '-' + String((d - 1) % 20 + 1).padStart(2, '0') + '-0' + h + '-00-00.db');
    nombres.sort().reverse();
    const fuera = new Set(b.sobrantes(nombres)); const quedan = nombres.filter((n) => !fuera.has(n));
    console.log(JSON.stringify({ primera, enseguida, conCambios, quedan: quedan.length, dias: new Set(quedan.map((n) => n.slice(0, 20))).size, ultimas: nombres.slice(0, 30).every((n) => !fuera.has(n)) }));
  `);
  chequear('Con el sistema abierto se hace una copia si hubo cambios', c.primera && !c.enseguida && c.conCambios, c);
  chequear('Se guardan las últimas 30 y además una por día, 30 días', c.ultimas && c.dias === 30, c);

  const archivo = path.join(carpeta, 'compra.json');
  const compra = (fecha, costo) => {
    fs.writeFileSync(archivo, JSON.stringify({ proveedores: {}, productos: [{ nombre: 'Teja', unidad: 'un', ultimo_costo: costo, fecha_ultima_compra: fecha }] }));
    const texto = correr(['src/importar.js', archivo, '--aplicar', '--detalle']);
    return { texto, ...dato("console.log(JSON.stringify(require('./src/db').db.prepare('SELECT ultimo_costo, fecha_ultima_compra FROM productos').get()))") };
  };
  compra('2026-11-20', 500);
  let r = compra('2026-10-01', 300);
  chequear('Importar una compra atrasada no pisa el costo nuevo', r.ultimo_costo === 500 && r.fecha_ultima_compra === '2026-11-20' && /quedó el costo/.test(r.texto), r);
  r = compra('2026-12-01', 650);
  chequear('Una más nueva sí lo actualiza', r.ultimo_costo === 650 && r.fecha_ultima_compra === '2026-12-01', r);
  fs.rmSync(carpeta, { recursive: true, force: true });
}

/** Cada tema agrega aca lo suyo; corren en orden contra el mismo servidor. */
const SECCIONES = [cuentas, plata, ventas, productos, buscador, velocidad];

(async () => {
  console.log('\nPRUEBAS DE CORRECCIONES\n');
  probarBase();
  probarScripts();

  const s = await levantar();
  try {
    for (const f of SECCIONES) await f(s);
  } catch (e) {
    mal++; console.log('  FALLA la prueba se cortó: ' + e.stack);
  }
  await s.cerrar();
  console.log(`\n  ${ok} verificaciones OK, ${mal} con problemas\n`);
  process.exit(mal ? 1 : 0);
})();
