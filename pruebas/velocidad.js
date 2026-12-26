// Pruebas de lo que hace rapido al sistema: que recordar respuestas nunca muestre
// algo viejo ni algo de otro rol, y que las consultas pesadas usen sus indices.
// Levanta su propio servidor con una base vacia: no toca la base real.
//   node pruebas/velocidad.js     (o npm test, que corre todas)
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { levantar } = require('./base');
const { hoy, sumarDias, mesQueViene } = require('../src/fechas');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const cuerpo = (o, method = 'POST') => ({ method, body: JSON.stringify(o) });
const claveNueva = () => crypto.randomBytes(9).toString('hex');

(async () => {
  const datos = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-velocidad-'));
  const s = await levantar({ env: { MANANTIAL_DATA_DIR: datos } });
  const { pedir } = s;
  // Otra conexion: hace de facturador, o de cualquier programa que toque la base por su lado
  const otro = new DatabaseSync(path.join(datos, 'manantial.db'));
  otro.exec('PRAGMA busy_timeout = 5000');
  console.log('\nPRUEBAS DE VELOCIDAD\n');
  try {
    const alta = async (usuario, rol) => {
      const p = claveNueva(), d = claveNueva();
      await pedir('/usuarios', cuerpo({ usuario, nombre: 'Persona ' + usuario, rol, clave: p }));
      await (await s.ingresar(usuario, p))('/sesion/clave', cuerpo({ clave_actual: p, clave_nueva: d }));
      return s.ingresar(usuario, d);
    };
    const mostra = await alta('mostra', 'mostrador');
    const depo = await alta('depo', 'deposito');
    const datosDe = async (quien, ruta) => (await quien(ruta)).cuerpo.data;

    // ---------- cada rol, lo suyo ----------
    const alta1 = await pedir('/productos', cuerpo({ nombre: 'Cal', unidad: 'bolsa', precio_venta: 290, ultimo_costo: 123.45, deposito_id: 1, stock_inicial: 100 }));
    const id = alta1.cuerpo.data.id;
    const lista = '/productos?deposito=1';
    const delDueno = await datosDe(pedir, lista);
    const delMostrador = await datosDe(mostra, lista);
    chequear('El dueño ve el costo', delDueno[0].ultimo_costo === 123.45);
    chequear('El mostrador, justo después, no lo recibe', delMostrador.length === 1 && !JSON.stringify(delMostrador).includes('123.45'), JSON.stringify(delMostrador));
    chequear('Y el dueño lo sigue viendo', (await datosDe(pedir, lista))[0].ultimo_costo === 123.45);
    const resumenes = [await datosDe(pedir, '/resumen'), await datosDe(depo, '/resumen')];
    chequear('Lo que vale el stock tampoco pasa de un rol a otro', Number(resumenes[0].valorizado) > 0 && !JSON.stringify(resumenes[1]).includes(String(resumenes[0].valorizado)), JSON.stringify(resumenes[1]).slice(0, 300));
    const avisos = [await datosDe(pedir, '/avisos'), await datosDe(depo, '/avisos'), await datosDe(mostra, '/avisos')];
    chequear('Los números del menú son los de cada rol', avisos[0].cuentas && avisos[0].facturas !== undefined && !avisos[1].cuentas && avisos[2].facturas === undefined, JSON.stringify(avisos));
    chequear('Quien no puede entrar a una pantalla no recibe la que ya estaba armada',
      (await pedir('/balance?dias=30')).estado === 200 && (await mostra('/balance?dias=30')).estado === 403 && (await s.anonimo('/productos?deposito=1')).estado === 401);

    // ---------- siempre lo ultimo ----------
    await datosDe(mostra, lista);
    await pedir(`/productos/${id}`, cuerpo({ precio_venta: 300, deposito_id: 1 }, 'PUT'));
    chequear('Un precio cambiado se ve enseguida, en todos los roles', (await datosDe(mostra, lista))[0].precio_venta === 300 && (await datosDe(pedir, lista))[0].precio_venta === 300);
    await mostra('/ventas', cuerpo({ deposito_id: 1, forma_pago: 'Efectivo', items: [{ producto_id: id, cantidad: 4, precio_unitario: 300 }] }));
    chequear('Una venta baja el stock que ven los demás', (await datosDe(pedir, lista))[0].stock_actual === 96);
    otro.prepare('UPDATE productos SET precio_venta = 777 WHERE id = ?').run(id);
    chequear('Lo que cambia otro programa también se ve', (await datosDe(pedir, lista))[0].precio_venta === 777);
    otro.exec('BEGIN IMMEDIATE');
    otro.prepare('UPDATE productos SET precio_venta = 888 WHERE id = ?').run(id);
    const mientras = (await datosDe(pedir, lista))[0].precio_venta;
    otro.exec('COMMIT');
    chequear('Se ve recién cuando el otro termina de guardarlo', mientras === 777 && (await datosDe(pedir, lista))[0].precio_venta === 888);
    chequear('Buscar otra cosa no devuelve la búsqueda anterior', (await datosDe(pedir, '/productos?deposito=1&q=zzz')).length === 0 && (await datosDe(pedir, '/productos?deposito=1&q=cal')).length === 1);
    const [a, b] = await Promise.all([pedir(lista, { headers: { 'Accept-Encoding': 'gzip' } }), pedir(lista, { headers: { 'Accept-Encoding': 'identity' } })]);
    chequear('Comprimida o sin comprimir, es la misma', JSON.stringify(a.cuerpo) === JSON.stringify(b.cuerpo) && a.cuerpo.data.length === 1);

    // ---------- las listas largas, por pedazos ----------
    const meter = otro.prepare("INSERT INTO productos (sku, nombre, unidad, ultimo_costo, precio_venta) VALUES (?, ?, 'un', 123.45, 10)");
    const stock = otro.prepare('INSERT OR REPLACE INTO stock_deposito (producto_id, deposito_id, stock_actual, stock_minimo) VALUES (?, ?, ?, 5)');
    const locales = otro.prepare('SELECT id FROM depositos').all();
    for (let i = 0; i < 25; i++) {
      const nuevo = meter.run('PED-' + i, 'Repetido ' + (i % 4)).lastInsertRowid;   // nombres repetidos: el orden no puede depender de la suerte
      for (const l of locales) stock.run(nuevo, l.id, i % 7);
    }
    for (const dep of [0, 1]) {
      const entera = (await datosDe(pedir, `/productos?deposito=${dep}`)).map((x) => x.producto_id);
      const juntos = [];
      let total = 0;
      for (let saltear = 0; saltear < 40; saltear += 10) {
        const r = await datosDe(pedir, `/productos?para=tabla&deposito=${dep}&cuantos=10&saltear=${saltear}`);
        juntos.push(...r.filas.map((x) => x.producto_id));
        total = r.total;
      }
      chequear(`Productos de a pedazos: están todos, una vez y en orden (${dep ? 'un local' : 'todos los locales'})`, total === entera.length && total === 26 && String(juntos) === String(entera), `${total} ${juntos} / ${entera}`);
      const { columnas, filas } = await datosDe(pedir, `/productos?para=elegir&deposito=${dep}`);
      chequear('El catálogo para vender trae los mismos productos', filas.length === entera.length && filas.every((f) => f.length === columnas.length && entera.includes(f[columnas.indexOf('producto_id')])));
    }
    const buscado = await datosDe(pedir, '/productos?para=tabla&deposito=1&q=Repetido 2&cuantos=2');
    chequear('Con un filtro, el total es el de la búsqueda y no el del pedazo', buscado.total === 6 && buscado.filas.length === 2, JSON.stringify(buscado));
    const deMostrador = JSON.stringify([await datosDe(mostra, '/productos?para=tabla&deposito=1'), await datosDe(mostra, '/productos?para=elegir&deposito=1')]);
    chequear('El mostrador tampoco recibe el costo por ahí', deMostrador.includes('Repetido') && !deMostrador.includes('123.45'));
    for (const raro of ['cuantos=-1', 'cuantos=99999999', 'saltear=-5', 'cuantos=abc&saltear=1e999']) {
      const r = await pedir('/productos?para=tabla&deposito=1&' + raro);
      chequear(`Pedir un pedazo sin sentido no rompe nada (${raro})`, r.estado === 200 && r.cuerpo.data.filas.length >= 1);
    }
    for (let i = 1; i <= 7; i++) await pedir('/cheques', cuerpo({ tipo: i % 2 ? 'recibido' : 'emitido', numero: String(9000 + i), banco: 'Macro', importe: 100 * i, fecha_cobro: sumarDias(hoy(), i % 3), contraparte: 'X' }));
    const todos = await datosDe(pedir, '/cheques');
    const pedazos = [await datosDe(pedir, '/cheques?cuantos=4&saltear=0'), await datosDe(pedir, '/cheques?cuantos=4&saltear=4')];
    chequear('Cheques de a pedazos: los mismos y en orden', todos.length === 7 && pedazos[0].total === 7 && JSON.stringify([...pedazos[0].filas, ...pedazos[1].filas]) === JSON.stringify(todos));
    chequear('Y con un filtro', (await datosDe(pedir, '/cheques?cuantos=2&tipo=emitido')).total === 3);

    // ---------- los bordes de las fechas ----------
    const dia = hoy(), ayer = sumarDias(dia, -1);
    const poner = otro.prepare("UPDATE documentos SET fecha = ? WHERE tipo = 'venta'");
    const entre = async (desde, hasta) => (await datosDe(pedir, `/documentos?tipo=venta&desde=${desde}&hasta=${hasta}`)).length;
    poner.run(`${ayer} 23:59:59`);
    chequear('Una venta de las 23:59:59 es de ese día', await entre(ayer, ayer) === 1 && await entre(dia, dia) === 0);
    poner.run(`${dia} 00:00:00`);
    chequear('Y una de las 00:00:00, del día que empieza', await entre(ayer, ayer) === 0 && await entre(dia, dia) === 1);
    chequear('Una fecha sin hora también cuenta', (poner.run(dia), await entre(dia, dia)) === 1 && await entre(ayer, ayer) === 0);
    chequear('Después de diciembre viene enero', mesQueViene('2026-12-01') === '2027-01-01' && mesQueViene('2026-01-31') === '2026-02-01');

    // ---------- los indices ----------
    const plan = (sql) => otro.prepare('EXPLAIN QUERY PLAN ' + sql).all().map((x) => x.detail).join(' | ');
    let p = plan("SELECT f.id, (SELECT n.id FROM facturas n WHERE n.factura_asociada_id = f.id AND n.estado <> 'rechazada' LIMIT 1) FROM facturas f ORDER BY f.id DESC LIMIT 100");
    chequear('La nota de crédito de cada factura se busca por índice', /SEARCH n USING .*idx_facturas_asociada/.test(p), p);
    p = plan("SELECT SUM(total) FROM documentos WHERE tipo = 'venta' AND fecha >= '2026-01-01' AND fecha < '2026-02-01'");
    chequear('Las ventas de un período también', /idx_doc_tipo_fecha \(tipo=\? AND fecha>\? AND fecha<\?\)/.test(p), p);
    p = plan(`SELECT i.cliente_id, i.pendiente, i.precio_fijo, m.fecha FROM cc_items i JOIN cc_movimientos m ON m.id = i.movimiento_id
               WHERE m.anulado = 0 AND i.pendiente > ${1e-6}`);
    chequear('Y lo que se debe', /idx_cc_items_deuda/.test(p), p);
  } catch (e) {
    chequear('Las pruebas terminaron sin errores', false, e.stack);
  } finally {
    otro.close();
    await s.cerrar();
    fs.rmSync(datos, { recursive: true, force: true });
  }
  console.log(`\n  ${ok} pruebas OK, ${mal} fallas\n`);
  process.exit(mal ? 1 : 0);
})();
