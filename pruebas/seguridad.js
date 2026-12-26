// Pruebas de seguridad: lo que intentaria alguien que quiere romper el sistema
// o saltearse un permiso. Levanta su propio servidor con una base vacia (ver
// pruebas-base.js): no toca la base real.
//   node pruebas/seguridad.js     (o npm test, que corre todas)
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { levantar } = require('./base');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const cuerpo = (o) => ({ method: 'POST', body: JSON.stringify(o) });
const claveNueva = () => crypto.randomBytes(9).toString('hex');
// Como llega un pedido por el tunel: desde esta PC, con la IP real en la cabecera
const desdeInternet = (ip) => ({ 'cf-connecting-ip': ip });

/** Pedido "a mano", para mandar lo que fetch() no deja mandar. */
function crudo(puerto, texto, espera = 3000) {
  return new Promise((resolve) => {
    let r = '';
    const s = net.connect(puerto, '127.0.0.1', () => s.write(texto));
    s.setTimeout(espera, () => s.destroy());
    s.on('data', (d) => { r += d; });
    s.on('error', () => {});
    s.on('close', () => resolve(r));
  });
}

(async () => {
  let s = await levantar();
  const { pedir, anonimo } = s;
  const raiz = s.base.replace('/api', '');
  const puerto = Number(new URL(raiz).port);
  const vivo = async () => { try { return (await fetch(s.base + '/sesion')).ok; } catch (e) { return false; } };
  const get = (ruta) => crudo(puerto, `GET ${ruta} HTTP/1.1\r\nHost: localhost:${puerto}\r\nConnection: close\r\n\r\n`);
  console.log('\nPRUEBAS DE SEGURIDAD\n');

  // ---------- frontend: una fecha rara no puede volverse codigo ----------
  const ataque = '<img src=x onerror=alert(1)>';
  for (const [archivo, nombre] of [['imprimir.js', 'fechaCorta'], ['cuentas.js', 'fechaCortaAR'], ['cheques.js', 'fechaLinda'], ['facturacion.js', 'fechaDMA']]) {
    const fuente = fs.readFileSync(path.join(RAIZ, 'public', archivo), 'utf8').replace(/\r\n/g, '\n');
    const desde = fuente.indexOf(`function ${nombre}(`);
    const codigo = fuente.slice(desde, fuente.indexOf('\n}\n', desde) + 2);
    const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const f = new Function('esc', `${codigo}; return ${nombre};`)(esc);
    chequear(`${archivo}: ${nombre}() no deja pasar HTML`,
      !f(ataque).includes('<') && !f('<b>-<i>-<u>').includes('<') && f('2026-12-23 10:00:00') === '23/12/2026', f(ataque));
  }

  // ---------- archivos ----------
  for (const ruta of ['/..%2f..%2fpackage.json', '/..%5c..%5cpackage.json', '/%2e%2e/src/auth.js', '/....//src/auth.js', '/C:/Windows/win.ini']) {
    const r = await get(ruta);
    chequear(`No deja salir de la carpeta pública: ${ruta}`, !/manantial-stock|scrypt|\[fonts\]/.test(r));
  }

  // ---------- cabeceras ----------
  let h = (await fetch(raiz + '/')).headers;
  chequear('La página trae la política de contenido (CSP)',
    /default-src 'self'/.test(h.get('content-security-policy')) && /frame-ancestors 'none'/.test(h.get('content-security-policy')));
  chequear('Sin HTTPS no manda HSTS (rompería la red del local)', !h.get('strict-transport-security'));
  h = (await fetch(raiz + '/', { headers: { 'x-forwarded-proto': 'https' } })).headers;
  chequear('Por el túnel (HTTPS) sí manda HSTS', /max-age=\d+/.test(h.get('strict-transport-security') || ''));

  // ---------- pedidos grandes ----------
  const grande = JSON.stringify({ usuario: 'x', clave: 'a'.repeat(2 * 1024 * 1024) });
  const rg = await fetch(s.base + '/sesion', { method: 'POST', body: grande }).then((r) => r.status, () => 0);
  chequear('Rechaza un pedido enorme', rg === 413, String(rg));
  const sinPermiso = await crudo(puerto,
    `POST /api/ventas HTTP/1.1\r\nHost: localhost:${puerto}\r\nContent-Type: application/json\r\nContent-Length: 500000\r\n\r\n{`, 2500);
  chequear('Sin sesión contesta sin esperar a que manden todo el pedido', /^HTTP\/1\.1 401/.test(sinPermiso), sinPermiso.slice(0, 40));
  const roto = await fetch(s.base + '/sesion', { method: 'POST', body: '{no es json' });
  chequear('Un JSON roto es un error del pedido (400), no del servidor', roto.status === 400, String(roto.status));

  // ---------- claves ----------
  for (const clave of ['12345678', 'password', 'manantial', 'Ferreteria1', 'aaaaaaaa']) {
    const r = await pedir('/usuarios', cuerpo({ usuario: 'debil' + Math.floor(Math.random() * 1e6), nombre: 'X', rol: 'mostrador', clave }));
    chequear(`No acepta una clave fácil: ${clave}`, r.estado === 400);
  }
  let r = await pedir('/usuarios', cuerpo({ usuario: 'juanperez', nombre: 'X', rol: 'mostrador', clave: 'JuanPerez1' }));
  chequear('No acepta una clave armada con el usuario', r.estado === 400);
  r = await pedir('/usuarios', cuerpo({ usuario: 'raro', nombre: 'X', rol: 'constructor', clave: claveNueva() }));
  chequear('No acepta un rol inventado', r.estado === 400);

  // ---------- roles ----------
  const alta = async (usuario, rol) => {
    const provisoria = claveNueva(), definitiva = claveNueva();
    await pedir('/usuarios', cuerpo({ usuario, nombre: 'Persona ' + usuario, rol, clave: provisoria }));
    await (await s.ingresar(usuario, provisoria))('/sesion/clave', cuerpo({ clave_actual: provisoria, clave_nueva: definitiva }));
    return { clave: definitiva, pedir: await s.ingresar(usuario, definitiva) };
  };
  const mostra = await alta('mostra', 'mostrador');
  const L1 = (await pedir('/catalogos')).cuerpo.data.depositos[0];
  const items = [{ descripcion: 'Flete', cantidad: 1, precio_unitario: 1000 }];
  const hoy = new Date();
  const dia = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;

  r = await mostra.pedir('/ventas', cuerpo({ deposito_id: L1.id, items, fecha: '2020-01-01 10:00:00' }));
  chequear('La fecha de una venta la pone el sistema, no quien vende', r.estado === 200 && r.cuerpo.data.fecha.startsWith(dia), r.cuerpo.data && r.cuerpo.data.fecha);
  r = await mostra.pedir('/presupuestos', cuerpo({ deposito_id: L1.id, cliente_nombre: 'X', items, fecha: ataque }));
  chequear('La fecha de un presupuesto no acepta código', r.estado === 200 && r.cuerpo.data.fecha.startsWith(dia), r.cuerpo.data && r.cuerpo.data.fecha);

  // Un presupuesto ya convertido no se puede reabrir con una venta trucha
  const pres = r.cuerpo.data.id;
  await mostra.pedir(`/presupuestos/${pres}/convertir`, cuerpo({}));
  r = await mostra.pedir('/ventas', cuerpo({ deposito_id: L1.id, items, presupuesto_id: pres }));
  chequear('Una venta suelta no puede decir que salió de un presupuesto', r.estado === 200 && !r.cuerpo.data.presupuesto_id);

  r = await mostra.pedir('/ventas', cuerpo({ deposito_id: L1.id, items: [{ descripcion: 'X', cantidad: 1e200, precio_unitario: 1e200 }] }));
  chequear('Rechaza cantidades o importes imposibles', r.estado === 400);

  // ---------- listados ----------
  r = await mostra.pedir('/documentos?limite=-1');
  const total = r.cuerpo.data.length;
  r = await mostra.pedir('/documentos?limite=1');
  chequear('Un límite negativo no trae todo', total === 1 && r.cuerpo.data.length === 1, String(total));

  // ---------- productos ----------
  r = await pedir('/productos', cuerpo({ nombre: 'Negativo', unidad: 'un', precio_venta: -5, deposito_id: L1.id }));
  chequear('No acepta un precio negativo', r.estado === 400);
  r = await pedir('/productos', cuerpo({ nombre: 'A medias', unidad: 'un', stock_inicial: 5, deposito_id: 0 }));
  const q = await pedir('/productos?deposito=0&q=A medias');
  chequear('Un alta que falla no deja el producto a medio cargar', r.estado === 400 && q.cuerpo.data.length === 0);

  // ---------- cheque rechazado dos veces ----------
  r = await pedir('/clientes', cuerpo({ nombre: 'Cliente Cheque', deposito_id: L1.id }));
  const cli = r.cuerpo.data.id;
  await pedir(`/clientes/${cli}/cargos`, cuerpo({ concepto: 'Flete', importe: 50000 }));
  await pedir(`/clientes/${cli}/pagos`, cuerpo({ importe: 50000, forma_pago: 'Cheque', cheque: { numero: '55001', banco: 'Macro', fecha_cobro: dia } }));
  const ch = (await pedir('/cheques?q=55001')).cuerpo.data[0].id;
  await mostra.pedir(`/clientes/${cli}/cargos`, cuerpo({ concepto: 'Cheque rechazado N° 55001 Macro', importe: 1 }));
  for (const estado of ['rechazado', 'depositado', 'rechazado']) await pedir(`/cheques/${ch}/estado`, cuerpo({ estado }));
  r = await pedir(`/clientes/${cli}/cuenta`);
  chequear('Marcar dos veces el rechazo de un cheque no duplica la deuda (ni un cargo trucho de $1 la tapa)', r.cuerpo.data.saldo === 50001, String(r.cuerpo.data.saldo));

  // ---------- los costos son solo del dueño ----------
  const depo = await alta('depocostos', 'deposito');
  r = await pedir('/productos', cuerpo({ nombre: 'Con costo', unidad: 'un', ultimo_costo: 7654, precio_venta: 9999, deposito_id: 1, stock_inicial: 3 }));
  const conCosto = r.cuerpo.data.id;
  await pedir('/movimientos', cuerpo({ producto_id: conCosto, deposito_id: 1, tipo: 'entrada', motivo: 'compra', cantidad: 1, costo_unitario: 7654 }));
  const rutasConCosto = ['/productos?deposito=1', '/productos?deposito=0', `/productos/${conCosto}`, '/movimientos', '/resumen'];
  for (const [quien, p] of [['Mostrador', mostra.pedir], ['Depósito', depo.pedir]]) {
    const vistas = [];
    for (const ruta of rutasConCosto) {
      const x = await p(ruta);
      if (x.estado !== 200 || /7654|ultimo_costo|costo_unitario|valorizado/.test(JSON.stringify(x.cuerpo))) vistas.push(ruta);
    }
    chequear(`${quien} no recibe costos en ninguna pantalla`, !vistas.length, vistas.join(' '));
  }
  r = await pedir(`/productos/${conCosto}`);
  chequear('El dueño sí ve el costo', r.cuerpo.data.producto.ultimo_costo === 7654);
  r = await depo.pedir(`/productos/${conCosto}`, { ...cuerpo({ nombre: 'Con costo editado', ultimo_costo: '', deposito_id: 1 }), method: 'PUT' });
  const editado = (await pedir(`/productos/${conCosto}`)).cuerpo.data.producto;
  chequear('Depósito edita la ficha sin borrar el costo', r.estado === 200 && editado.nombre === 'Con costo editado' && editado.ultimo_costo === 7654, JSON.stringify([r.estado, editado.ultimo_costo]));

  // ---------- alta inicial desde otra pagina (DNS rebinding) ----------
  const rebind = await crudo(puerto, `GET /api/sesion HTTP/1.1\r\nHost: pagina-trucha.example:${puerto}\r\nConnection: close\r\n\r\n`);
  chequear('Con otro nombre de sitio no cree que está en esta PC', /"en_esta_pc":false/.test(rebind));

  // ---------- adivinar claves por internet ----------
  const probar = (usuario, clave, ip) => anonimo('/sesion', { ...cuerpo({ usuario, clave }), headers: desdeInternet(ip) });
  let ultimo;
  for (let i = 0; i < 25; i++) ultimo = await probar('nadie' + i, 'clave-cualquiera', '203.0.113.7');
  chequear('Una misma conexión no puede ir probando usuarios sin freno', ultimo.estado === 429, String(ultimo.estado));
  for (let i = 0; i < 45; i++) ultimo = await probar('mostra', 'clave-cualquiera', `198.51.100.${i + 1}`);
  chequear('Cambiar de conexión no alcanza para seguir probando un usuario', ultimo.estado === 429, String(ultimo.estado));
  chequear('...y en el local ese usuario sigue entrando', (await s.ingresar('mostra', mostra.clave)) !== null);
  chequear('El dueño no queda afuera por los intentos sobre otros', (await probar(s.dueno.usuario, s.clave, '192.0.2.50')).estado === 200);

  // Con la sesion abierta tampoco se puede adivinar la clave actual sin freno
  for (let i = 0; i < 7; i++) r = await mostra.pedir('/sesion/clave', cuerpo({ clave_actual: 'probando' + i, clave_nueva: claveNueva() }));
  chequear('Al cambiar la clave también frena los intentos', r.estado === 429, String(r.estado));

  // ---------- tumbar el servidor (al final: si se cae, no arruina las demas) ----------
  for (const ruta of ['/%00.js', '/%', '/%ff', '/api/%', '/api/productos/%00', '//', '/con.js']) await get(ruta);
  chequear('Un pedido mal armado no tumba el sistema', await vivo());

  await s.cerrar();
  console.log(`\n${ok} pruebas OK, ${mal} fallas\n`);
  process.exit(mal ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
