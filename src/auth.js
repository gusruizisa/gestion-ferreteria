'use strict';

/**
 * Usuarios, claves, sesiones y permisos.
 *
 * Desde que el sistema se puede abrir desde el otro local y desde el celular
 * (tunel), ya no alcanza con "el que esta en el WiFi entra". Cada persona
 * tiene su usuario, y cada usuario un rol que define que puede tocar.
 *
 * Todo con lo que ya trae Node: scrypt para las claves, sin dependencias.
 */

const crypto = require('crypto');
const { db } = require('./db');
const { ahora } = require('./fechas');
const registro = require('./registro');

const COOKIE = 'manantial_sesion';
// Cuanto dura una sesion: sin usarla, y como maximo aunque se use todos los dias.
// Por internet dura menos: un celular se pierde mas facil que una PC del local.
const SESION = {
  local:    { sin_uso: 7, maximo: 30 },
  internet: { sin_uso: 2, maximo: 14 },
};
const LARGO_MINIMO_CLAVE = 8;

const ROLES = {
  dueno:     { nombre: 'Dueño',     detalle: 'Ve y hace todo: usuarios, balance, anulaciones y precios.' },
  mostrador: { nombre: 'Mostrador', detalle: 'Vende, presupuesta, cobra cuentas corrientes, carga cheques y registra entradas y salidas.' },
  deposito:  { nombre: 'Depósito',  detalle: 'Productos, movimientos, ajustes de inventario, transferencias y carga del catálogo. No ve la plata.' },
};

/** Que rol tiene cada permiso. */
const PERMISOS = {
  admin:       ['dueno'],                           // usuarios, balance, datos de los locales
  anular:      ['dueno'],                           // anular ventas, pagos y borrar cheques
  ventas:      ['dueno', 'mostrador'],              // ventas, presupuestos, clientes, cheques, cuentas corrientes
  stock_mov:   ['dueno', 'mostrador', 'deposito'],  // entradas, salidas y transferencias
  stock_admin: ['dueno', 'deposito'],               // productos, ajustes de inventario, carga del catalogo
};

/**
 * Permiso que pide cada ruta de la API.
 *   'publico'  no hace falta sesion
 *   'sesion'   cualquier usuario que haya entrado
 * Una ruta que no figure aca se trata como 'admin': si alguien agrega un
 * endpoint y se olvida de anotarlo, queda cerrado en vez de abierto.
 */
const RUTAS = {
  'GET /sesion': 'publico',
  'POST /sesion': 'publico',
  'DELETE /sesion': 'publico',
  'POST /primer-usuario': 'publico',
  'POST /sesion/clave': 'sesion',

  'GET /registro': 'admin',
  'GET /sesiones': 'admin',
  'DELETE /sesiones/:id': 'admin',
  'GET /usuarios': 'admin',
  'POST /usuarios': 'admin',
  'PUT /usuarios/:id': 'admin',
  'POST /usuarios/:id/clave': 'admin',
  'GET /balance': 'admin',
  'PUT /depositos/:id': 'admin',

  'GET /catalogos': 'sesion',
  'GET /productos': 'sesion',
  'GET /productos/:id': 'sesion',
  'GET /movimientos': 'sesion',
  'GET /resumen': 'sesion',
  'GET /reposicion': 'sesion',
  'GET /avisos': 'sesion',
  'GET /sugeridos': 'sesion',

  'POST /productos': 'stock_admin',
  'PUT /productos/:id': 'stock_admin',
  'DELETE /productos/:id': 'stock_admin',
  'POST /productos/:id/reactivar': 'stock_admin',
  'POST /sugeridos': 'stock_admin',
  'POST /sugeridos/:id/decision': 'stock_admin',
  'POST /sugeridos/:id/producto': 'stock_admin',

  'POST /movimientos': 'stock_mov',      // los ajustes piden ademas stock_admin (ver api.js)
  'POST /transferencias': 'stock_mov',

  'GET /clientes': 'ventas',
  'POST /clientes': 'ventas',
  'PUT /clientes/:id': 'ventas',
  'GET /documentos': 'ventas',
  'GET /documentos/:id': 'ventas',
  'POST /presupuestos': 'ventas',
  'POST /ventas': 'ventas',
  'POST /presupuestos/:id/convertir': 'ventas',
  'GET /cheques': 'ventas',
  'GET /cheques/resumen': 'ventas',
  'GET /cheques/calendario': 'ventas',
  'POST /cheques': 'ventas',
  'POST /cheques/:id/estado': 'ventas',
  'GET /cuentas': 'ventas',
  'GET /clientes/:id/cuenta': 'ventas',
  'POST /clientes/:id/pagos': 'ventas',
  'POST /clientes/:id/cargos': 'ventas',

  'GET /facturas': 'ventas',
  'GET /facturas/:id': 'ventas',
  'POST /ventas/:id/facturar': 'ventas',
  'POST /facturas/:id/reintentar': 'ventas',
  // GET/PUT /facturacion, /facturacion/pedido, /certificado y /probar: solo el dueno (admin por defecto)
  'GET /facturacion': 'admin',
  'PUT /facturacion': 'admin',
  'POST /facturacion/pedido': 'admin',
  'POST /facturacion/certificado': 'admin',
  'POST /facturacion/probar': 'admin',

  'POST /documentos/:id/anular': 'anular',
  'POST /ventas/:id/nota-credito': 'anular',
  'POST /facturas/:id/anular': 'anular',
  'DELETE /cheques/:id': 'anular',
  'POST /cuentas/movimientos/:id/anular': 'anular',
};

// Lo que pagamos por la mercaderia. Lo ve solamente el dueño.
const CAMPOS_DE_COSTO = new Set(['ultimo_costo', 'costo_unitario', 'valorizado']);

/** Copia de una respuesta sin los costos, esten a la profundidad que esten. */
function sinCostos(v) {
  if (Array.isArray(v)) return v.map(sinCostos);
  if (!v || typeof v !== 'object') return v;
  const limpio = {};
  for (const [campo, valor] of Object.entries(v)) {
    if (!CAMPOS_DE_COSTO.has(campo)) limpio[campo] = sinCostos(valor);
  }
  return limpio;
}

/** Solo los roles de arriba (ROLES['constructor'] existe en todo objeto de JavaScript). */
function rolValido(rol) {
  return typeof rol === 'string' && Object.hasOwn(ROLES, rol);
}

function puede(usuario, permiso) {
  if (!usuario) return false;
  if (permiso === 'sesion') return true;
  return (PERMISOS[permiso] || []).includes(usuario.rol);
}

function permisosDe(rol) {
  return Object.keys(PERMISOS).filter((p) => PERMISOS[p].includes(rol));
}

// ---------------- claves ----------------

function huellaClave(clave, sal) {
  return crypto.scryptSync(String(clave), sal, 64).toString('hex');
}

// Lo primero que prueba cualquiera que quiera entrar, solo o con numeros atras
const CLAVES_FACILES = new Set([
  'password', 'passw', 'contrasena', 'contrasenia', 'clave', 'miclave', 'secreto', 'secreta',
  'qwerty', 'qwertyu', 'qwertyui', 'qwertyuiop', 'asdfgh', 'asdfghjk', 'asdfghjkl', 'abcdefgh', 'abc', 'abcd', 'qazwsx',
  'admin', 'administrador', 'administrator', 'usuario', 'dueno', 'mostrador', 'deposito', 'bienvenido', 'welcome',
  'manantial', 'elmanantial', 'ferreteria', 'corralon', 'ferreteriaelmanantial', 'ferreteriamanantial',
  'corralonelmanantial', 'tucuman', 'argentina', 'boca', 'bocajuniors', 'river',
  'riverplate', 'sanmartin', 'atletico', 'messi', 'maradona', 'teamo', 'iloveyou', 'dragon', 'monkey',
]);

/**
 * Condiciones de una clave NUEVA. Las que ya estan en uso siguen sirviendo.
 * `usuario` es para que no sea el mismo nombre con el que se entra.
 */
function validarClave(clave, usuario = '') {
  const c = String(clave || '');
  if (c.length < LARGO_MINIMO_CLAVE) {
    throw new Error(`La clave tiene que tener al menos ${LARGO_MINIMO_CLAVE} caracteres`);
  }
  if (c.length > 200) throw new Error('La clave es demasiado larga');

  const facil = 'Esa clave es muy fácil de adivinar. Probá con tres o cuatro palabras que no tengan que ver con el negocio';
  const plana = c.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/^\d+$/.test(c) && c.length < 12) {
    throw new Error('La clave no puede ser solo números (un DNI, un teléfono o una fecha se adivinan enseguida)');
  }
  if (new Set(plana).size < 4) throw new Error(facil);
  const letras = plana.replace(/[^a-z]/g, '');
  if (CLAVES_FACILES.has(letras) && c.length - letras.length <= 5) throw new Error(facil);
  const u = String(usuario || '').toLowerCase();
  if (u && plana.includes(u) && plana.length - u.length <= 4) {
    throw new Error('La clave no puede ser el nombre de usuario');
  }
  return c;
}

function claveCorrecta(usuario, clave) {
  const esperada = Buffer.from(usuario.clave_hash, 'hex');
  const dada = Buffer.from(huellaClave(String(clave || '').slice(0, 1000), usuario.clave_sal), 'hex');
  return esperada.length === dada.length && crypto.timingSafeEqual(esperada, dada);
}

// ---------------- usuarios ----------------

function limpiar(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

/** Lo que se le puede mostrar a cualquiera: nunca la huella ni la sal. */
function publico(u) {
  if (!u) return null;
  return {
    id: u.id,
    usuario: u.usuario,
    nombre: u.nombre,
    rol: u.rol,
    rol_nombre: (ROLES[u.rol] || {}).nombre || u.rol,
    deposito_id: u.deposito_id,
    activo: u.activo,
    debe_cambiar_clave: u.debe_cambiar_clave,
    creado_en: u.creado_en,
    ultimo_ingreso: u.ultimo_ingreso,
    permisos: permisosDe(u.rol),
  };
}

function hayUsuarios() {
  return db.prepare('SELECT COUNT(*) AS n FROM usuarios').get().n > 0;
}

function duenosActivos(exceptoId = 0) {
  return db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'dueno' AND activo = 1 AND id <> ?")
    .get(exceptoId).n;
}

function normalizarUsuario(texto) {
  const u = String(texto || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) {
    throw new Error('El usuario va en minúsculas, sin espacios, de 3 a 30 letras o números (ej: "maria")');
  }
  return u;
}

function depositoValido(id) {
  if (id === undefined || id === null || id === '' || Number(id) === 0) return null;
  const d = db.prepare('SELECT id FROM depositos WHERE id = ? AND activo = 1').get(Number(id));
  if (!d) throw new Error('El local indicado no existe');
  return d.id;
}

function crearUsuario(datos) {
  const usuario = normalizarUsuario(datos.usuario);
  const nombre = limpiar(datos.nombre);
  if (!nombre) throw new Error('Falta el nombre de la persona');
  if (!rolValido(datos.rol)) throw new Error('Hay que elegir un rol: dueño, mostrador o depósito');
  const clave = validarClave(datos.clave, usuario);

  if (db.prepare('SELECT id FROM usuarios WHERE usuario = ?').get(usuario)) {
    throw new Error(`Ya existe el usuario "${usuario}"`);
  }

  const sal = crypto.randomBytes(16).toString('hex');
  const info = db.prepare(`
    INSERT INTO usuarios (usuario, nombre, rol, clave_hash, clave_sal, debe_cambiar_clave, deposito_id)
    VALUES (?,?,?,?,?,?,?)
  `).run(usuario, nombre, datos.rol, huellaClave(clave, sal), sal,
    datos.debe_cambiar_clave ? 1 : 0, depositoValido(datos.deposito_id));
  return publico(db.prepare('SELECT * FROM usuarios WHERE id = ?').get(info.lastInsertRowid));
}

function listarUsuarios() {
  return db.prepare('SELECT * FROM usuarios ORDER BY activo DESC, nombre').all().map(publico);
}

const editarUsuario = db.transaction((id, datos) => {
  const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(Number(id));
  if (!u) throw new Error('Ese usuario no existe');

  const nombre = datos.nombre !== undefined ? limpiar(datos.nombre) : u.nombre;
  if (!nombre) throw new Error('Falta el nombre de la persona');
  const rol = datos.rol !== undefined ? datos.rol : u.rol;
  if (!rolValido(rol)) throw new Error('Rol desconocido');
  const activo = datos.activo !== undefined ? (Number(datos.activo) ? 1 : 0) : u.activo;
  const deposito = datos.deposito_id !== undefined ? depositoValido(datos.deposito_id) : u.deposito_id;

  // Siempre tiene que quedar alguien que pueda administrar el sistema
  const dejaDeSerDueno = u.rol === 'dueno' && u.activo === 1 && (rol !== 'dueno' || activo === 0);
  if (dejaDeSerDueno && duenosActivos(u.id) === 0) {
    throw new Error('Es el único dueño activo: antes hay que crear o activar otro dueño');
  }

  db.prepare('UPDATE usuarios SET nombre = ?, rol = ?, activo = ?, deposito_id = ? WHERE id = ?')
    .run(nombre, rol, activo, deposito, u.id);

  // Si cambio el rol o se desactivo, las sesiones abiertas se cierran
  if (rol !== u.rol || activo === 0) cerrarSesionesDe(u.id);

  return publico(db.prepare('SELECT * FROM usuarios WHERE id = ?').get(u.id));
});

/** Guarda una clave nueva y cierra todas las sesiones de ese usuario. */
function guardarClave(usuarioId, claveNueva, debeCambiar) {
  const u = db.prepare('SELECT usuario FROM usuarios WHERE id = ?').get(usuarioId);
  const clave = validarClave(claveNueva, u && u.usuario);
  const sal = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE usuarios SET clave_hash = ?, clave_sal = ?, debe_cambiar_clave = ? WHERE id = ?')
    .run(huellaClave(clave, sal), sal, debeCambiar ? 1 : 0, usuarioId);
  cerrarSesionesDe(usuarioId);
}

// ---------------- sesiones ----------------

function huellaToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function fechaEnDias(dias) {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return ahora(d);
}

const duracion = (ctx) => (vinoPorProxy(ctx.cabeceras) ? SESION.internet : SESION.local);

function abrirSesion(usuarioId, ctx) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sesiones (token_hash, usuario_id, expira_en, ultimo_uso, origen, por_internet) VALUES (?,?,?,?,?,?)')
    .run(huellaToken(token), usuarioId, fechaEnDias(duracion(ctx).maximo), ahora(), limpiar(ipDe(ctx)), vinoPorProxy(ctx.cabeceras) ? 1 : 0);
  db.prepare('UPDATE usuarios SET ultimo_ingreso = ? WHERE id = ?').run(ahora(), usuarioId);
  // De paso, limpia las sesiones que ya vencieron
  db.prepare(`DELETE FROM sesiones WHERE NOT ${VIGENTE}`).run(paramsVigente());
  return token;
}

// Una sesion sirve si no llego a su maximo y se uso hace poco
const VIGENTE = `(expira_en >= @ahora AND COALESCE(ultimo_uso, creada_en) >= CASE por_internet WHEN 1 THEN @internet ELSE @local END)`;
const paramsVigente = () => ({ ahora: ahora(), internet: fechaEnDias(-SESION.internet.sin_uso), local: fechaEnDias(-SESION.local.sin_uso) });

/** Las sesiones abiertas, para que el dueño vea desde donde se entro. Nunca la huella. */
function listarSesiones(tokenPropio) {
  const propia = tokenPropio ? huellaToken(tokenPropio) : null;
  return db.prepare(`
    SELECT s.rowid AS id, u.nombre, u.usuario, s.creada_en, s.ultimo_uso, s.origen, s.por_internet, s.token_hash
      FROM (SELECT rowid, * FROM sesiones WHERE ${VIGENTE}) s JOIN usuarios u ON u.id = s.usuario_id
     WHERE u.activo = 1 ORDER BY s.ultimo_uso DESC`).all(paramsVigente())
    .map(({ token_hash, ...s }) => ({ ...s, esta: token_hash === propia }));
}

function cerrarSesionPorId(id) {
  return db.prepare('DELETE FROM sesiones WHERE rowid = ?').run(Number(id)).changes === 1;
}

function cerrarSesion(token) {
  if (token) db.prepare('DELETE FROM sesiones WHERE token_hash = ?').run(huellaToken(token));
}

function cerrarSesionesDe(usuarioId) {
  db.prepare('DELETE FROM sesiones WHERE usuario_id = ?').run(usuarioId);
}

function usuarioDeToken(token) {
  if (!token) return null;
  const s = db.prepare(`SELECT usuario_id, ultimo_uso FROM sesiones WHERE token_hash = @huella AND ${VIGENTE}`)
    .get({ huella: huellaToken(token), ...paramsVigente() });
  if (!s) return null;
  // Se anota que se sigue usando, pero no en cada pedido
  const hace10 = ahora(new Date(Date.now() - 10 * 60000));
  if (!s.ultimo_uso || s.ultimo_uso < hace10) {
    db.prepare('UPDATE sesiones SET ultimo_uso = ? WHERE token_hash = ?').run(ahora(), huellaToken(token));
  }
  return db.prepare('SELECT * FROM usuarios WHERE id = ? AND activo = 1').get(s.usuario_id) || null;
}

// ---------------- pedido HTTP ----------------

function leerCookie(cabeceras, nombre) {
  const cruda = String(cabeceras.cookie || '');
  for (const parte of cruda.split(';')) {
    const i = parte.indexOf('=');
    if (i < 0) continue;
    if (parte.slice(0, i).trim() === nombre) return parte.slice(i + 1).trim();
  }
  return null;
}

/** El pedido vino por el tunel (o por algun otro intermediario)? */
function vinoPorProxy(cabeceras) {
  return Boolean(cabeceras['cf-connecting-ip'] || cabeceras['x-forwarded-for'] || cabeceras['cf-ray']);
}

function esLoopback(req) {
  const ip = String(req.socket.remoteAddress || '');
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

/** El pedido se hizo sentado en la PC donde corre el sistema, sin pasar por el tunel. */
function esLocal(ctx) {
  // El nombre del sitio tambien tiene que ser el de esta PC: una pagina de
  // internet puede hacer que su propio nombre apunte a 127.0.0.1.
  const sitio = String(ctx.cabeceras.host || '').replace(/:\d+$/, '').toLowerCase();
  return esLoopback(ctx.req) && !vinoPorProxy(ctx.cabeceras)
    && ['localhost', '127.0.0.1', '[::1]'].includes(sitio);
}

/** IP de quien pide. Solo le creemos a la cabecera del tunel si el tunel corre en esta PC. */
function ipDe(ctx) {
  if (esLoopback(ctx.req) && ctx.cabeceras['cf-connecting-ip']) {
    return String(ctx.cabeceras['cf-connecting-ip']);
  }
  return String(ctx.req.socket.remoteAddress || 'desconocida');
}

function esHttps(ctx) {
  return Boolean(ctx.req.socket.encrypted) || String(ctx.cabeceras['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function cookieDeSesion(ctx, token) {
  const partes = [
    `${COOKIE}=${token || ''}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${token ? duracion(ctx).maximo * 24 * 3600 : 0}`,
  ];
  // Por el tunel y por la red del local es HTTPS: la cookie no viaja nunca en claro
  if (esHttps(ctx)) partes.push('Secure');
  return partes.join('; ');
}

// ---------------- freno a los intentos de adivinar claves ----------------
//
// Se cuentan los fallos de tres maneras, porque frenar una sola no alcanza:
//   - una conexion contra un usuario: alguien probando claves
//   - una conexion contra cualquier usuario: alguien probando nombres
//   - un usuario desde cualquier conexion de internet: alguien que va cambiando
//     de conexion. Este no corre en la red del local ni en las conexiones donde
//     ese usuario ya tiene una sesion abierta, para que nadie de afuera pueda
//     dejar al dueño sin entrar a su propio sistema.

const intentos = new Map();   // llave -> { fallos, hasta, ultimo }
const MAX_FALLOS = 5;
const MAX_FALLOS_CONEXION = 20;
const MAX_FALLOS_USUARIO = 40;
const OLVIDO = 2 * 60 * 60 * 1000;   // sin fallar por dos horas, se empieza de cero
const MAX_LLAVES = 5000;

/** La conexion de quien pide. En IPv6 cada casa tiene millones de direcciones: se toma la red. */
function redDe(ip) {
  const t = String(ip || '').toLowerCase().slice(0, 60);
  if (!t.includes(':') || t.startsWith('::ffff:')) return t.replace('::ffff:', '');
  const [izq, der = ''] = t.split('::');
  const a = izq ? izq.split(':') : [];
  const b = der ? der.split(':') : [];
  const todo = t.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return todo.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function conexionConocida(ctx, usuario) {
  if (!vinoPorProxy(ctx.cabeceras)) return true;
  const red = redDe(ipDe(ctx));
  return db.prepare(`
    SELECT s.origen FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
     WHERE u.usuario = ? AND s.expira_en >= ?
  `).all(usuario, ahora()).some((s) => redDe(s.origen) === red);
}

function frenosDeIngreso(ctx, usuario) {
  const red = redDe(ipDe(ctx));
  const nombre = usuario.slice(0, 60);
  const frenos = [
    { llave: `par|${red}|${nombre}`, maximo: MAX_FALLOS },
    { llave: `red|${red}`, maximo: MAX_FALLOS_CONEXION },
  ];
  if (!conexionConocida(ctx, usuario)) frenos.push({ llave: `usuario|${nombre}`, maximo: MAX_FALLOS_USUARIO });
  return frenos;
}

/** Tira un error 429 si alguno de los frenos esta puesto. */
function chequearFrenos(frenos) {
  const hasta = Math.max(0, ...frenos.map((f) => (intentos.get(f.llave) || { hasta: 0 }).hasta));
  const espera = Math.ceil((hasta - Date.now()) / 1000);
  if (espera <= 0) return;
  const e = new Error(`Demasiados intentos. Esperá ${espera > 90 ? Math.ceil(espera / 60) + ' minutos' : espera + ' segundos'} y probá de nuevo.`);
  e.codigo = 429;
  throw e;
}

function anotarFallo(frenos) {
  const t = Date.now();
  for (const { llave, maximo } of frenos) {
    let i = intentos.get(llave);
    if (!i || t - i.ultimo > OLVIDO) i = { fallos: 0, hasta: 0, ultimo: t };
    i.fallos++;
    i.ultimo = t;
    // 1 minuto, despues 2, 4, 8... hasta 30
    if (i.fallos >= maximo) i.hasta = t + Math.min(30, 2 ** Math.min(10, i.fallos - maximo)) * 60 * 1000;
    // Se saca y se vuelve a poner: asi las llaves quedan de la mas vieja a la mas nueva
    intentos.delete(llave);
    intentos.set(llave, i);
  }
  if (intentos.size <= MAX_LLAVES) return;
  // Nunca se borra todo: alcanzaria con probar muchos nombres para sacarse el freno
  for (const [llave, i] of intentos) if (t - i.ultimo > OLVIDO) intentos.delete(llave);
  for (const [llave, i] of intentos) {
    if (intentos.size <= MAX_LLAVES) break;
    if (i.hasta <= t) intentos.delete(llave);
  }
  for (const llave of intentos.keys()) {
    if (intentos.size <= MAX_LLAVES * 2) break;
    intentos.delete(llave);
  }
}

function ingresar(ctx, usuarioTexto, clave) {
  const nombre = String(usuarioTexto || '').trim().toLowerCase();
  const frenos = frenosDeIngreso(ctx, nombre);
  chequearFrenos(frenos);

  const u = db.prepare('SELECT * FROM usuarios WHERE usuario = ?').get(nombre);
  // Se calcula la huella aunque el usuario no exista, para que el tiempo de
  // respuesta no delate cuales usuarios existen.
  const correcta = claveCorrecta(u || { clave_hash: '', clave_sal: '00000000000000000000000000000000' }, clave);

  if (!u || !correcta || !u.activo) {
    anotarFallo(frenos);
    // Lo escrito no se guarda si no es un usuario: mas de uno pone ahi la clave sin querer
    registro.anotar(null, 'ingreso_fallido', u ? `Usuario ${u.usuario}${u.activo ? '' : ' (desactivado)'}` : 'Un usuario que no existe', ipDe(ctx));
    const e = new Error('Usuario o clave incorrectos');
    e.codigo = 401;
    throw e;
  }

  intentos.delete(frenos[0].llave);
  const token = abrirSesion(u.id, ctx);
  registro.anotar(u, 'ingreso', vinoPorProxy(ctx.cabeceras) ? 'Por internet' : null, ipDe(ctx));
  return { token, usuario: publico(db.prepare('SELECT * FROM usuarios WHERE id = ?').get(u.id)) };
}

/** Para cambiar la clave hay que saber la actual. Tambien con freno: una sesion olvidada abierta no alcanza. */
function chequearClaveActual(usuario, clave) {
  const frenos = [{ llave: `actual|${usuario.id}`, maximo: MAX_FALLOS }];
  chequearFrenos(frenos);
  if (!claveCorrecta(usuario, clave)) {
    anotarFallo(frenos);
    throw new Error('La clave actual no es correcta');
  }
  intentos.delete(frenos[0].llave);
}

/**
 * Control de acceso: corre antes de cada ruta de la API.
 * Devuelve false si ya respondio y la ruta no tiene que ejecutarse.
 */
function controlDeAcceso(ctx, res, clave) {
  const permiso = RUTAS[clave] || 'admin';
  const metodo = ctx.req.method;

  // Un pedido que modifica datos tiene que salir de nuestras propias pantallas.
  // Si el navegador dice de donde viene y no es de aca, se rechaza.
  if (metodo !== 'GET') {
    const origen = ctx.cabeceras.origin;
    if (ctx.cabeceras['sec-fetch-site'] === 'cross-site') {
      res.status(403).json({ ok: false, error: 'Pedido rechazado: viene de otra página' });
      return false;
    }
    if (origen) {
      let host = '';
      try { host = new URL(origen).host; } catch (e) { /* origen invalido */ }
      if (host !== String(ctx.cabeceras.host || '')) {
        res.status(403).json({ ok: false, error: 'Pedido rechazado: viene de otra página' });
        return false;
      }
    }
  }

  const token = leerCookie(ctx.cabeceras, COOKIE);
  ctx.token = token;
  ctx.usuario = usuarioDeToken(token);

  if (permiso === 'publico') return true;

  if (!ctx.usuario) {
    res.status(401).json({ ok: false, error: 'Tenés que iniciar sesión', codigo: 'sin_sesion' });
    return false;
  }

  // Con la clave provisoria solo se puede cambiar la clave
  if (ctx.usuario.debe_cambiar_clave && clave !== 'POST /sesion/clave') {
    res.status(403).json({ ok: false, error: 'Antes de seguir tenés que elegir tu propia clave', codigo: 'cambiar_clave' });
    return false;
  }

  if (!puede(ctx.usuario, permiso)) {
    res.status(403).json({
      ok: false,
      error: `Tu usuario (${(ROLES[ctx.usuario.rol] || {}).nombre || ctx.usuario.rol}) no tiene permiso para hacer esto. Pedíselo al dueño.`,
      codigo: 'sin_permiso',
    });
    return false;
  }

  // Los costos no salen del servidor para quien no es dueño. Va aca, y no en
  // cada ruta, para que una ruta nueva no se los pueda mostrar por descuido.
  if (!puede(ctx.usuario, 'admin')) {
    const json = res.json;
    res.json = (cuerpo) => json(sinCostos(cuerpo));
  }

  // Lo que se registra queda a nombre de quien inicio sesion, no de lo que
  // se haya escrito en un casillero.
  if (metodo !== 'GET') {
    ctx.alLeerCuerpo = (cuerpo) => { cuerpo.responsable = ctx.usuario.nombre; };
  }
  return true;
}

/** Rutas de la API que no tienen permiso anotado. Tiene que dar vacio. */
function rutasSinAnotar(router) {
  return router.listar().filter((r) => !RUTAS[r]);
}

module.exports = {
  ROLES, PERMISOS, RUTAS, COOKIE, LARGO_MINIMO_CLAVE,
  puede, publico, hayUsuarios,
  crearUsuario, listarUsuarios, editarUsuario, guardarClave, chequearClaveActual,
  ipDe, ingresar, cerrarSesion, cerrarSesionesDe, abrirSesion, listarSesiones, cerrarSesionPorId,
  controlDeAcceso, cookieDeSesion, esLocal, rutasSinAnotar,
};
