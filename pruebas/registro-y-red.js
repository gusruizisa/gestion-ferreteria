// Pruebas del registro de actividad, las sesiones y la conexion cifrada de la red.
// Levanta su propio servidor con una base vacia: no toca la base real.
//   node pruebas/registro-y-red.js     (o npm test, que corre todas)
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { levantar } = require('./base');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const cuerpo = (o, method = 'POST') => ({ method, body: JSON.stringify(o) });
const claveNueva = () => crypto.randomBytes(9).toString('hex');
const deRed = () => Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;

/** Pedido por http o https, sin seguir redirecciones, con el certificado a la vista. */
const pedirA = (url, opciones = {}, datos) => new Promise((resolve, reject) => {
  const r = (url.startsWith('https') ? https : http).request(url, { rejectUnauthorized: false, timeout: 5000, ...opciones }, (res) => {
    const cert = res.socket.getPeerCertificate ? res.socket.getPeerCertificate() : null;
    let t = ''; res.on('data', (x) => { t += x; }); res.on('end', () => resolve({ estado: res.statusCode, cabeceras: res.headers, texto: t, cert }));
  });
  r.on('error', reject); r.on('timeout', () => r.destroy(new Error('sin respuesta')));
  r.end(datos);
});

(async () => {
  const datos = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-registro-'));
  const s = await levantar({ env: { MANANTIAL_DATA_DIR: datos } });
  const { pedir, anonimo } = s;
  const puerto = Number(new URL(s.base).port);
  const base = new DatabaseSync(path.join(datos, 'manantial.db'));
  base.exec('PRAGMA busy_timeout = 5000');
  const reg = async (grupo = '') => (await pedir(`/registro?limite=500&grupo=${grupo}`)).cuerpo.data;
  console.log('\nPRUEBAS DEL REGISTRO, LAS SESIONES Y LA RED\n');
  try {
    const alta = async (usuario, rol) => {
      const p = claveNueva(), d = claveNueva();
      await pedir('/usuarios', cuerpo({ usuario, nombre: 'Persona ' + usuario, rol, clave: p }));
      await (await s.ingresar(usuario, p))('/sesion/clave', cuerpo({ clave_actual: p, clave_nueva: d }));
      return { clave: d, pedir: await s.ingresar(usuario, d) };
    };
    const depo = await alta('depo', 'deposito');
    const mostra = await alta('mostra', 'mostrador');

    // ---------- precios ----------
    let r = await pedir('/productos', cuerpo({ nombre: 'Cal', unidad: 'bolsa', precio_venta: 290, ultimo_costo: 100, unidades_por_bulto: 10, deposito_id: 1, stock_inicial: 100 }));
    const id = r.cuerpo.data.id;
    r = await depo.pedir(`/productos/${id}`, cuerpo({ precio_venta: 1, deposito_id: 1 }, 'PUT'));
    let l = await reg('precios');
    chequear('Queda quién cambió un precio, cuál era y cuál es', l.length === 1 && l[0].usuario === 'Persona depo (depo)' && /Cal \(.*\): \$ 290 → \$ 1$/.test(l[0].detalle), JSON.stringify(l));
    await depo.pedir(`/productos/${id}`, cuerpo({ precio_venta: 1, deposito_id: 1 }, 'PUT'));
    chequear('Guardar sin cambiar nada no anota nada', (await reg('precios')).length === 1 && (await reg('productos')).length === 1);
    await pedir(`/productos/${id}`, cuerpo({ precio_venta: 290, ultimo_costo: 150, marca: 'Loma', deposito_id: 1 }, 'PUT'));
    l = await reg('productos');
    chequear('Y el costo y el resto de la ficha', /marca: \(vacío\) → Loma/.test(l[0].detalle) && /costo: 100 → 150/.test(l[0].detalle), JSON.stringify(l[0]));
    r = await depo.pedir(`/productos/${id}`, cuerpo({ precio_venta: 5, stock_minimo: -4, deposito_id: 1 }, 'PUT'));
    chequear('Un cambio rechazado no queda anotado como hecho', r.estado === 400 && (await reg('precios')).length === 2);

    // ---------- ventas por debajo de la lista ----------
    const vender = (precio_unitario, extra = {}) => mostra.pedir('/ventas', cuerpo({ deposito_id: 1, forma_pago: 'Efectivo', items: [{ producto_id: id, cantidad: 2, precio_unitario, ...extra }] }));
    const rebajas = async () => (await reg('precios')).filter((x) => x.accion === 'venta_rebajada');
    await vender(290); await vender(300); await vender(2900, { ingresada_en: 'bulto' });
    chequear('Una venta a precio de lista no se marca', (await rebajas()).length === 0, JSON.stringify(await rebajas()));
    r = await vender(0);
    l = await rebajas();
    chequear('Una venta a $ 0 queda marcada, con quién y cuánto valía', r.estado === 200 && l.length === 1 && l[0].usuario === 'Persona mostra (mostra)' && /a \$ 0 \(lista: \$ 290\)/.test(l[0].detalle), JSON.stringify(l));
    await vender(290, { ingresada_en: 'bulto' });
    chequear('Y vender el bulto al precio de una unidad también', (await rebajas()).length === 2);
    r = await vender(0, { cantidad: 99999 });
    chequear('Una venta que no se hizo (sin stock) no queda', r.estado === 400 && (await rebajas()).length === 2);
    r = await mostra.pedir('/presupuestos', cuerpo({ deposito_id: 1, cliente_nombre: 'X', items: [{ producto_id: id, cantidad: 1, precio_unitario: 10 }] }));
    await mostra.pedir(`/presupuestos/${r.cuerpo.data.id}/convertir`, cuerpo({}));
    chequear('Un presupuesto rebajado se marca al venderlo', (await rebajas()).length === 3);

    // ---------- ingresos ----------
    const secreto = 'mi-clave-escrita-en-el-casillero';
    await anonimo('/sesion', cuerpo({ usuario: 'mostra', clave: 'cualquiera' }));
    await anonimo('/sesion', cuerpo({ usuario: secreto, clave: 'x' }));
    const todo = await reg();
    const fallidos = todo.filter((x) => x.accion === 'ingreso_fallido');
    chequear('Quedan los intentos fallidos', fallidos.some((x) => x.detalle === 'Usuario mostra') && fallidos.some((x) => /no existe/.test(x.detalle)), JSON.stringify(fallidos));
    chequear('Lo escrito como usuario no se guarda si no existe (puede ser una clave)', !JSON.stringify(todo).includes(secreto));
    chequear('Quedan los ingresos y las altas de usuarios', todo.some((x) => x.accion === 'ingreso' && /mostra/.test(x.usuario)) && todo.some((x) => /Creó a Persona depo/.test(x.detalle || '')));
    chequear('Ninguna clave ni huella en el registro', ![s.clave, mostra.clave, depo.clave].some((c) => JSON.stringify(todo).includes(c)));

    // ---------- cheques ----------
    const hoy = new Date().toISOString().slice(0, 10);
    r = await mostra.pedir('/cheques', cuerpo({ tipo: 'recibido', numero: '777', banco: 'Macro', importe: 5000, fecha_cobro: hoy, contraparte: 'X' }));
    const ch = r.cuerpo.data.id;
    await mostra.pedir(`/cheques/${ch}/estado`, cuerpo({ estado: 'depositado' }));
    r = await pedir(`/cheques/${ch}`, { method: 'DELETE' });
    l = await reg('otros');
    chequear('Queda quién borró un cheque', r.estado === 200 && /Borró: Cheque recibido N° 777 Macro, \$ 5\.000/.test(l[0].detalle) && /en_cartera → depositado/.test(l[1].detalle), JSON.stringify(l));

    // ---------- quien lo ve ----------
    for (const [quien, p] of [['Mostrador', mostra.pedir], ['Depósito', depo.pedir]]) {
      const e = [(await p('/registro')).estado, (await p('/sesiones')).estado, (await p('/sesiones/1', { method: 'DELETE' })).estado];
      chequear(`${quien} no ve el registro ni las sesiones`, e.every((x) => x === 403), String(e));
    }

    // ---------- sesiones ----------
    const ses = (await pedir('/sesiones')).cuerpo.data;
    chequear('El dueño ve las sesiones, sin la huella', ses.filter((x) => x.esta).length === 1 && !/token|hash/.test(JSON.stringify(ses)), JSON.stringify(ses[0]));
    for (const x of ses.filter((y) => y.usuario === 'mostra')) await pedir('/sesiones/' + x.id, { method: 'DELETE' });
    chequear('Y puede cerrar la de otro', (await mostra.pedir('/clientes')).estado === 401);
    const haceDias = (n) => { const d = new Date(Date.now() - n * 864e5); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' '); };
    const envejecer = (usuario, dias) => base.prepare('UPDATE sesiones SET ultimo_uso = ? WHERE usuario_id = (SELECT id FROM usuarios WHERE usuario = ?)').run(haceDias(dias), usuario);
    envejecer('depo', 6);
    chequear('En el local una sesión aguanta 6 días sin usarse', (await depo.pedir('/movimientos')).estado === 200);
    envejecer('depo', 6);
    await depo.pedir('/movimientos');
    chequear('Y usarla la renueva', base.prepare("SELECT MAX(ultimo_uso) u FROM sesiones WHERE usuario_id = (SELECT id FROM usuarios WHERE usuario = 'depo')").get().u > haceDias(1));
    envejecer('depo', 8);
    chequear('Con 8 días sin uso se cierra', (await depo.pedir('/movimientos')).estado === 401);
    const porInternet = { 'cf-connecting-ip': '203.0.113.9' };
    r = await anonimo('/sesion', { ...cuerpo({ usuario: 'mostra', clave: mostra.clave }), headers: porInternet });
    const deAfuera = s.con(r.cookie);
    chequear('Por internet se entra', (await deAfuera('/clientes')).estado === 200);
    envejecer('mostra', 3);
    chequear('Y sin usarla dos días se cierra', (await deAfuera('/clientes')).estado === 401);

    // ---------- la red del local ----------
    const ip = deRed();
    if (!ip) console.log('  (sin red: no se prueba la conexión cifrada)');
    else {
      const entrar = JSON.stringify({ usuario: 'mostra', clave: mostra.clave });
      const pone = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
      r = await pedirA(`http://${ip}:${puerto}/`);
      chequear('Por la red, la dirección sin cifrar manda a la cifrada', r.estado === 302 && r.cabeceras.location === `https://${ip}:${puerto + 1}/`, r.cabeceras.location);
      r = await pedirA(`http://${ip}:${puerto}/api/sesion`, pone, entrar);
      chequear('Y no deja ingresar ni manda datos sin cifrar', r.estado === 403 && !r.cabeceras['set-cookie']);
      r = await pedirA(`http://${ip}:${puerto}/`, { headers: { Host: 'pagina-trucha.example/x?' } });
      chequear('No manda a cualquier sitio', !/x\?/.test(r.cabeceras.location || ''), r.cabeceras.location);
      r = await pedirA(`https://${ip}:${puerto + 1}/api/sesion`, pone, entrar);
      chequear('Por la cifrada se entra, y la sesión no puede viajar sin cifrar', r.estado === 200 && /; Secure/.test(r.cabeceras['set-cookie'][0]), String(r.estado));
      const galleta = r.cabeceras['set-cookie'][0].split(';')[0];
      const r2 = await pedirA(`https://${ip}:${puerto + 1}/api/clientes`, { headers: { Cookie: galleta } });
      chequear('Y se trabaja normalmente', r2.estado === 200);
      chequear('Sin la cabecera que impediría aceptar el certificado propio', !r.cabeceras['strict-transport-security']);
      const viejo = await new Promise((sigue) => {
        const q = https.request(`https://${ip}:${puerto + 1}/`, { rejectUnauthorized: false, maxVersion: 'TLSv1.1', minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' }, () => sigue(true));
        q.on('error', () => sigue(false)); q.end();
      });
      chequear('No acepta cifrados viejos (TLS 1.1)', viejo === false);

      const destino = path.join(datos, 'otra');
      // Los ejecutables no estan en el repositorio: alcanza con archivos de mentira
      const ventana = path.join(datos, 'ventana');
      fs.mkdirSync(ventana);
      for (const a of ['ElManantial.exe', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll']) fs.writeFileSync(path.join(ventana, a), 'x');
      const o = spawnSync(process.execPath, ['src/otra-pc.js'], { cwd: RAIZ, encoding: 'utf8', env: { ...process.env, PORT: String(puerto), MANANTIAL_DATA_DIR: datos, MANANTIAL_OTRA_PC: destino, MANANTIAL_VENTANA: ventana } });
      const [dir, huella] = fs.existsSync(path.join(destino, 'direccion.txt')) ? fs.readFileSync(path.join(destino, 'direccion.txt'), 'utf8').split('\r\n') : [];
      chequear('La carpeta para otra PC lleva la dirección y la huella del certificado', new RegExp(`^https://[\\d.]+:${puerto + 1}$`).test(dir) && huella === r.cert.fingerprint256.replace(/:/g, ''), o.stderr);
      chequear('Y no lleva ninguna clave', fs.readdirSync(destino).length === 5 && !/PRIVATE/.test(fs.readFileSync(path.join(destino, 'direccion.txt'), 'utf8')));
    }
  } catch (e) { mal++; console.log('  SE CORTÓ: ' + e.stack); }
  base.close();
  await s.cerrar();
  try { fs.rmSync(datos, { recursive: true, force: true }); } catch (e) { /* Windows tarda en soltarlo */ }
  console.log(`\n${ok} pruebas OK, ${mal} fallas\n`);
  process.exit(mal ? 1 : 0);
})();
