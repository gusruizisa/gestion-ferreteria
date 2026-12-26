'use strict';

const { crearRouter } = require('./http');
const { db, depositosActivos, asegurarFilasDeStock, categoriaDeRubro } = require('./db');
const { MOTIVOS, registrarMovimiento, registrarTransferencia } = require('./stock');
const documentos = require('./documentos');
const cheques = require('./cheques');
const auth = require('./auth');
const ctacte = require('./ctacte');
const { balance } = require('./balance');
const facturacion = require('./facturacion');
const { fechaValida, sumarDias, hoy } = require('./fechas');
const registro = require('./registro');

const router = crearRouter();

// ---------- helpers ----------

function ok(res, data) { res.json({ ok: true, data }); }
function fail(res, code, mensaje) { res.status(code).json({ ok: false, error: mensaje }); }

function limpiar(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}
function num(v, def = null) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

/** Deja asentado quien hizo esto (ver registro.js). */
function anotar(req, accion, detalle) { registro.anotar(req.usuario, accion, detalle, auth.ipDe(req)); }

/** Cuantas filas traer: entre 1 y 500. En SQLite un limite negativo trae TODO. */
function limiteDe(v) {
  return Math.min(500, Math.max(1, Math.trunc(num(v, 100))));
}
/** Un precio o un costo: vacio, o cero para arriba. */
function precioDe(v, que) {
  const n = num(v, null);
  if (n !== null && (n < 0 || n > 1e12)) throw new Error(`${que} no es un importe válido`);
  return n;
}

/**
 * Resuelve el deposito pedido. 0 o "todos" = vista consolidada de la empresa.
 * Devuelve { id, consolidado, vista } — `vista` es la tabla/vista SQL a usar.
 */
function resolverDeposito(valor) {
  if (valor === undefined || valor === null || valor === '' || valor === 'todos' || Number(valor) === 0) {
    return { id: 0, consolidado: true, vista: 'v_stock_total' };
  }
  const id = Number(valor);
  const d = db.prepare('SELECT * FROM depositos WHERE id = ? AND activo = 1').get(id);
  if (!d) throw new Error('El depósito indicado no existe o está inactivo');
  return { id, consolidado: false, vista: 'v_stock', deposito: d };
}

// ---------- catalogos ----------

// ---------- sesion y usuarios ----------

/** Quien soy. La pantalla de ingreso arranca preguntando esto. */
router.get('/sesion', (req, res) => {
  ok(res, {
    usuario: auth.publico(req.usuario),
    // Sin ningun usuario cargado, el sistema esta recien instalado
    sin_usuarios: !auth.hayUsuarios(),
    en_esta_pc: auth.esLocal(req),
    clave_minima: auth.LARGO_MINIMO_CLAVE,
  });
});

router.post('/sesion', (req, res) => {
  try {
    const r = auth.ingresar(req, req.body.usuario, req.body.clave);
    res.cabecera('Set-Cookie', auth.cookieDeSesion(req, r.token));
    ok(res, { usuario: r.usuario });
  } catch (e) {
    fail(res, e.codigo || 400, e.message);
  }
});

router.delete('/sesion', (req, res) => {
  if (req.usuario) anotar(req, 'salida');
  auth.cerrarSesion(req.token);
  res.cabecera('Set-Cookie', auth.cookieDeSesion(req, null));
  ok(res, { cerrada: true });
});

/**
 * Alta del primer dueño. Solo funciona mientras no exista ningun usuario y
 * solo sentado en la PC donde corre el sistema: nadie que entre por la red o
 * por internet puede adelantarse y quedarse con el sistema.
 */
router.post('/primer-usuario', (req, res) => {
  try {
    if (auth.hayUsuarios()) return fail(res, 409, 'El sistema ya tiene usuarios. Ingresá con el tuyo.');
    if (!auth.esLocal(req)) {
      return fail(res, 403, 'El primer usuario se crea desde la PC donde está instalado el sistema, entrando a http://localhost:4321');
    }
    const u = auth.crearUsuario({ ...req.body, rol: 'dueno', debe_cambiar_clave: false });
    const token = auth.abrirSesion(u.id, req);
    registro.anotar(u, 'usuario', 'Alta del primer dueño', auth.ipDe(req));
    res.cabecera('Set-Cookie', auth.cookieDeSesion(req, token));
    ok(res, { usuario: u });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

/** Cambiar la clave propia. Pide la actual, tambien cuando es la provisoria. */
router.post('/sesion/clave', (req, res) => {
  try {
    const u = req.usuario;
    auth.chequearClaveActual(u, req.body.clave_actual);
    if (String(req.body.clave_nueva || '') === String(req.body.clave_actual || '')) {
      return fail(res, 400, 'La clave nueva tiene que ser distinta de la actual');
    }
    auth.guardarClave(u.id, req.body.clave_nueva, false);
    // Cambiar la clave cierra todas las sesiones; esta se vuelve a abrir
    const token = auth.abrirSesion(u.id, req);
    anotar(req, 'clave', 'Cambió su clave');
    res.cabecera('Set-Cookie', auth.cookieDeSesion(req, token));
    ok(res, { cambiada: true });
  } catch (e) {
    fail(res, e.codigo || 400, e.message);
  }
});

router.get('/usuarios', (_req, res) => {
  ok(res, { usuarios: auth.listarUsuarios(), roles: auth.ROLES });
});

router.post('/usuarios', (req, res) => {
  try {
    // La clave que pone el dueño es provisoria: la persona elige la suya al entrar
    const u = auth.crearUsuario({ ...req.body, debe_cambiar_clave: true });
    anotar(req, 'usuario', `Creó a ${u.nombre} (${u.usuario}), rol ${u.rol_nombre}`);
    ok(res, u);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.put('/usuarios/:id', (req, res) => {
  try {
    if (Number(req.params.id) === req.usuario.id && req.body.activo !== undefined && !Number(req.body.activo)) {
      return fail(res, 400, 'No podés desactivar tu propio usuario');
    }
    const antes = auth.listarUsuarios().find((x) => x.id === Number(req.params.id));
    const u = auth.editarUsuario(req.params.id, req.body);
    const cambios = registro.diferencias(antes, u, { nombre: 'nombre', rol_nombre: 'rol', activo: 'puede entrar', deposito_id: 'local' });
    if (cambios) anotar(req, 'usuario', `Editó a ${u.nombre} (${u.usuario}): ${cambios}`);
    ok(res, u);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

/** El dueño le pone una clave provisoria a alguien que se la olvido. */
router.post('/usuarios/:id/clave', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (id === req.usuario.id) return fail(res, 400, 'Tu propia clave se cambia desde "Cambiar mi clave"');
    const u = auth.listarUsuarios().find((x) => x.id === id);
    if (!u) return fail(res, 404, 'Ese usuario no existe');
    auth.guardarClave(id, req.body.clave, true);
    anotar(req, 'clave', `Le puso una clave provisoria a ${u.nombre} (${u.usuario})`);
    ok(res, { id, provisoria: true });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

// ---------- registro de actividad y sesiones abiertas (solo el dueño) ----------

router.get('/registro', (req, res) => {
  ok(res, registro.listar({ grupo: limpiar(req.query.grupo), limite: limiteDe(req.query.limite) }));
});

router.get('/sesiones', (req, res) => ok(res, auth.listarSesiones(req.token)));

router.delete('/sesiones/:id', (req, res) => {
  const s = auth.listarSesiones(req.token).find((x) => x.id === Number(req.params.id));
  if (!s) return fail(res, 404, 'Esa sesión ya estaba cerrada');
  auth.cerrarSesionPorId(s.id);
  anotar(req, 'sesion', `Cerró una sesión de ${s.nombre} (${s.usuario}) abierta desde ${s.origen || 'esta PC'}`);
  ok(res, { cerrada: true });
});

// ---------- balance ----------

router.get('/balance', (req, res) => {
  try {
    const dep = resolverDeposito(req.query.deposito);
    ok(res, balance(num(req.query.dias, 30), dep.id));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.get('/catalogos', (req, res) => {
  documentos.vencerPresupuestos();
  ok(res, {
    usuario: auth.publico(req.usuario),
    formas_de_pago_cuenta: ctacte.FORMAS_DE_PAGO,
    condiciones_iva: facturacion.CONDICIONES_IVA,
    reciben_a: facturacion.RECIBEN_A,
    facturacion: (() => { const c = facturacion.config(); return { ambiente: c.ambiente, habilitada: facturacion.faltantes(c).length === 0 }; })(),
    depositos: depositosActivos(),
    estados_cheque: cheques.ESTADOS,
    validez_presupuesto: documentos.VALIDEZ_POR_DEFECTO,
    unidades: db.prepare('SELECT * FROM unidades ORDER BY nombre').all(),
    categorias: db.prepare('SELECT nombre FROM categorias ORDER BY orden, nombre').all().map((c) => c.nombre),
    proveedores: db.prepare('SELECT nombre FROM proveedores WHERE activo = 1 ORDER BY nombre').all().map((p) => p.nombre),
    // Al frontend solo le mandamos los motivos que se pueden elegir a mano
    motivos: Object.fromEntries(
      Object.entries(MOTIVOS).map(([tipo, lista]) => [tipo, lista.filter((m) => !m.solo_sistema)])
    ),
  });
});

router.put('/depositos/:id', (req, res) => {
  const nombre = limpiar(req.body.nombre);
  if (!nombre) return fail(res, 400, 'El nombre del depósito es obligatorio');
  const antes = db.prepare('SELECT * FROM depositos WHERE id = ?').get(req.params.id);
  if (!antes) return fail(res, 404, 'Depósito no encontrado');
  db.prepare('UPDATE depositos SET nombre = ?, direccion = ?, telefono = ? WHERE id = ?')
    .run(nombre, limpiar(req.body.direccion), limpiar(req.body.telefono), antes.id);
  const ahora = db.prepare('SELECT * FROM depositos WHERE id = ?').get(antes.id);
  const cambios = registro.diferencias(antes, ahora, { nombre: 'nombre', direccion: 'dirección', telefono: 'teléfono' });
  if (cambios) anotar(req, 'local', `${antes.nombre}: ${cambios}`);
  ok(res, ahora);
});

// ---------- productos / stock ----------

// El catalogo entero con sus 30 columnas pesa varios MB. Quien lo pide dice para que:
//   para=elegir   todo el catalogo, pero solo lo que hace falta para buscar un producto y venderlo
//   para=tabla    un pedazo de la lista (cuantos, saltear) y cuantos hay en total
const COLUMNAS_ELEGIR = ['producto_id', 'sku', 'codigo_barras', 'nombre', 'marca', 'presentacion', 'unidad',
  'unidades_por_bulto', 'precio_venta', 'stock_actual', 'sector', 'pasillo', 'estante'];
const COLUMNAS_TABLA = ['producto_id', 'sku', 'nombre', 'marca', 'presentacion', 'categoria', 'unidad', 'activo',
  'stock_actual', 'stock_minimo', 'estado_stock', 'sector', 'pasillo', 'estante', 'ultimo_costo'];

/** Que pedazo de una lista larga se quiere. */
const tramoDe = (req) => ({ cuantos: limiteDe(req.query.cuantos), saltear: Math.max(0, Math.trunc(num(req.query.saltear, 0))) });

router.get('/productos', (req, res) => {
  try {
    const dep = resolverDeposito(req.query.deposito);
    const { q, categoria, estado, incluir_inactivos, para } = req.query;

    const where = [];
    const params = {};

    if (!dep.consolidado) {
      where.push('deposito_id = @dep');
      params.dep = dep.id;
    }
    // "Dados de baja" es un filtro mas de la pantalla
    if (estado === 'inactivo') {
      where.push('activo = 0');
    } else if (!incluir_inactivos) {
      where.push('activo = 1');
      if (!dep.consolidado) where.push('se_maneja = 1');
    }
    if (limpiar(q)) {
      where.push('(nombre LIKE @q OR sku LIKE @q OR marca LIKE @q OR codigo_barras LIKE @q OR descripcion LIKE @q)');
      params.q = `%${String(q).trim()}%`;
    }
    if (limpiar(categoria)) {
      where.push('categoria = @categoria');
      params.categoria = categoria;
    }
    if (limpiar(estado)) {
      where.push('estado_stock = @estado');
      params.estado = estado;
    }

    const desde = `FROM ${dep.vista} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const orden = `ORDER BY
        CASE estado_stock
          WHEN 'sin_stock' THEN 0 WHEN 'critico' THEN 1 WHEN 'reponer' THEN 2 ELSE 3 END,
        nombre, producto_id`;

    if (para === 'elegir') {
      const filas = db.prepare(`SELECT ${COLUMNAS_ELEGIR.join(', ')} ${desde}`).all(params);
      return ok(res, { columnas: COLUMNAS_ELEGIR, filas: filas.map((f) => Object.values(f)) });
    }
    if (para === 'tabla') {
      const columnas = dep.consolidado ? [...COLUMNAS_TABLA, 'locales_bajo_minimo'] : COLUMNAS_TABLA;
      const { total } = db.prepare(`SELECT COUNT(*) AS total ${desde}`).get(params);
      const filas = db.prepare(`SELECT ${columnas.join(', ')} ${desde} ${orden} LIMIT @cuantos OFFSET @saltear`)
        .all({ ...params, ...tramoDe(req) });
      return ok(res, { total, filas });
    }
    ok(res, db.prepare(`SELECT * ${desde} ${orden}`).all(params));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

/** Ficha completa: datos del producto, su stock en cada local y su historial. */
router.get('/productos/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM productos WHERE id = ?').get(req.params.id);
  if (!p) return fail(res, 404, 'Producto no encontrado');

  asegurarFilasDeStock(p.id);

  const porDeposito = db.prepare(`
    SELECT * FROM v_stock WHERE producto_id = ?
     ORDER BY (SELECT orden FROM depositos d WHERE d.id = deposito_id)
  `).all(p.id);

  const movimientos = db.prepare(`
    SELECT m.*, d.nombre AS deposito_nombre, d.codigo AS deposito_codigo
      FROM movimientos m JOIN depositos d ON d.id = m.deposito_id
     WHERE m.producto_id = ? ORDER BY m.id DESC LIMIT 100
  `).all(p.id);

  const total = porDeposito.reduce((a, s) => a + Number(s.stock_actual), 0);

  ok(res, { producto: p, stock: porDeposito, stock_total: total, movimientos });
});

// Campos que viven en el maestro (iguales para todos los locales)
const CAMPOS_PRODUCTO = [
  'sku', 'codigo_barras', 'nombre', 'descripcion', 'marca', 'categoria', 'subcategoria',
  'unidad', 'presentacion', 'unidades_por_bulto', 'proveedor_habitual', 'codigo_proveedor',
  'ultimo_costo', 'precio_venta', 'observaciones', 'alicuota_iva',
];

// Campos que son propios de cada local
const CAMPOS_STOCK = [
  'stock_minimo', 'punto_reposicion', 'stock_maximo', 'sector', 'pasillo', 'estante',
];

const ROTULOS_PRODUCTO = {
  sku: 'SKU', codigo_barras: 'código de barras', nombre: 'nombre', descripcion: 'descripción', marca: 'marca', categoria: 'categoría',
  subcategoria: 'subcategoría', unidad: 'unidad', presentacion: 'presentación', unidades_por_bulto: 'unidades por bulto',
  proveedor_habitual: 'proveedor', codigo_proveedor: 'código del proveedor', ultimo_costo: 'costo',
  observaciones: 'observaciones', alicuota_iva: 'IVA',
};

/** Alta (antes = null) o cambio de un producto. El precio va aparte: es lo primero que se busca. */
function anotarProducto(req, antes, id) {
  const p = db.prepare('SELECT * FROM productos WHERE id = ?').get(id);
  const cual = `${p.nombre} (${p.sku})`;
  if (!antes) return anotar(req, 'producto', `Dio de alta ${cual}, ${registro.plata(p.precio_venta)}`);
  if (Number(antes.precio_venta ?? -1) !== Number(p.precio_venta ?? -1)) {
    anotar(req, 'precio', `${cual}: ${registro.plata(antes.precio_venta)} → ${registro.plata(p.precio_venta)}`);
  }
  const otros = registro.diferencias(antes, p, ROTULOS_PRODUCTO);
  if (otros) anotar(req, 'producto', `${cual}: ${otros}`);
}

/** Una venta con algun producto por debajo de su precio de lista (o a $ 0). */
function anotarRebajas(req, ventaId) {
  const v = db.prepare('SELECT d.numero, dep.nombre AS local FROM documentos d JOIN depositos dep ON dep.id = d.deposito_id WHERE d.id = ?').get(ventaId);
  const bajos = db.prepare(`
    SELECT i.descripcion, i.cantidad, i.precio_unitario,
           p.precio_venta * CASE WHEN i.ingresada_en = 'bulto' THEN COALESCE(p.unidades_por_bulto, 1) ELSE 1 END AS lista
      FROM documento_items i JOIN productos p ON p.id = i.producto_id WHERE i.documento_id = ? ORDER BY i.orden`).all(ventaId)
    .filter((i) => i.precio_unitario === 0 || (i.lista && i.precio_unitario < i.lista - 0.01));
  if (!bajos.length) return;
  anotar(req, 'venta_rebajada', `Venta N° ${v.numero} en ${v.local}: ` +
    bajos.map((i) => `${i.cantidad} × ${i.descripcion} a ${registro.plata(i.precio_unitario)} (lista: ${registro.plata(i.lista)})`).join(' · '));
}

function normalizarProducto(body) {
  const p = {};
  for (const c of CAMPOS_PRODUCTO) p[c] = limpiar(body[c]);

  if (!p.nombre) throw new Error('El nombre del producto es obligatorio');
  if (!p.unidad) throw new Error('La unidad de medida es obligatoria');

  const unidad = db.prepare('SELECT codigo FROM unidades WHERE codigo = ?').get(p.unidad);
  if (!unidad) throw new Error(`Unidad de medida desconocida: ${p.unidad}`);

  p.unidades_por_bulto = num(body.unidades_por_bulto, 1);
  if (!(p.unidades_por_bulto > 0)) throw new Error('Las unidades por bulto deben ser mayores a cero');

  p.ultimo_costo = precioDe(body.ultimo_costo, 'El costo');
  p.precio_venta = precioDe(body.precio_venta, 'El precio de venta');
  p.alicuota_iva = num(body.alicuota_iva, 21);
  if (facturacion.ALICUOTAS[p.alicuota_iva] === undefined) throw new Error('Alícuota de IVA no admitida');
  return p;
}

function normalizarStock(body) {
  const s = {
    stock_minimo:     num(body.stock_minimo, 0),
    punto_reposicion: num(body.punto_reposicion, null),
    stock_maximo:     num(body.stock_maximo, null),
    sector:  limpiar(body.sector),
    pasillo: limpiar(body.pasillo),
    estante: limpiar(body.estante),
  };
  if (s.stock_minimo < 0) throw new Error('El stock mínimo no puede ser negativo');
  if (s.stock_maximo != null && s.stock_maximo < s.stock_minimo) {
    throw new Error('El stock máximo no puede ser menor al mínimo');
  }
  return s;
}

/**
 * Un codigo de barras identifica UN producto. Si dos lo comparten, el lector
 * no sabria cual vender, asi que no se permite repetirlo.
 */
function chequearBarras(codigo, exceptoId = 0) {
  if (!codigo) return;
  const otro = db.prepare(
    'SELECT nombre FROM productos WHERE codigo_barras = ? AND id <> ? AND activo = 1'
  ).get(codigo, exceptoId);
  if (otro) throw new Error(`El código de barras ${codigo} ya es de "${otro.nombre}"`);
}

function sugerirSku(nombre, categoria) {
  const base = (categoria || nombre || 'ART')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'ART';
  // El que sigue al mas alto, no la cantidad: si se cambio o falta alguno, chocaba
  const usados = db.prepare('SELECT sku FROM productos WHERE sku LIKE ?').all(`${base}-%`)
    .map((f) => f.sku.slice(base.length + 1)).filter((n) => /^\d{1,9}$/.test(n)).map(Number);
  return `${base}-${String(Math.max(0, ...usados) + 1).padStart(4, '0')}`;
}

router.post('/productos', (req, res) => {
  try {
    const dep = resolverDeposito(req.body.deposito_id);
    const p = normalizarProducto(req.body);
    const s = normalizarStock(req.body);

    if (!p.sku) p.sku = sugerirSku(p.nombre, p.categoria);
    if (db.prepare('SELECT id FROM productos WHERE sku = ?').get(p.sku)) {
      return fail(res, 409, `Ya existe un producto con el SKU ${p.sku}`);
    }
    chequearBarras(p.codigo_barras);
    const stockInicial = num(req.body.stock_inicial, 0);
    if (stockInicial > 0 && dep.consolidado) {
      return fail(res, 400, 'Para cargar stock inicial hay que elegir en qué local está la mercadería');
    }

    // Todo o nada: si algo falla, no queda un producto a medio cargar
    const id = db.transaction(() => {
      const cols = CAMPOS_PRODUCTO.join(', ');
      const vals = CAMPOS_PRODUCTO.map((c) => '@' + c).join(', ');
      const info = db.prepare(`INSERT INTO productos (${cols}) VALUES (${vals})`).run(p);
      const id = info.lastInsertRowid;

      // Ficha de stock en cada local
      asegurarFilasDeStock(id);

      // Los minimos y la ubicacion cargados en el alta se aplican al local elegido.
      // Si se eligio "todos", se aplican a los dos como punto de partida.
      const sets = CAMPOS_STOCK.map((c) => `${c} = @${c}`).join(', ');
      if (dep.consolidado) {
        db.prepare(`UPDATE stock_deposito SET ${sets} WHERE producto_id = @pid`).run({ ...s, pid: id });
      } else {
        db.prepare(`UPDATE stock_deposito SET ${sets} WHERE producto_id = @pid AND deposito_id = @did`)
          .run({ ...s, pid: id, did: dep.id });
      }

      // El stock inicial entra como recuento, para que quede en el kardex.
      if (stockInicial > 0) {
        registrarMovimiento({
          producto_id: id,
          deposito_id: dep.id,
          tipo: 'ajuste',
          motivo: 'inventario',
          cantidad: stockInicial,
          ingresada_en: req.body.stock_inicial_en === 'bulto' ? 'bulto' : 'unidad',
          responsable: limpiar(req.body.responsable) || 'Alta de producto',
          observaciones: 'Stock inicial cargado al dar de alta el producto',
        });
      }
      anotarProducto(req, null, id);
      return id;
    })();

    ok(res, { id, sku: p.sku });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.put('/productos/:id', (req, res) => {
  try {
    const actual = db.prepare('SELECT * FROM productos WHERE id = ?').get(req.params.id);
    if (!actual) return fail(res, 404, 'Producto no encontrado');

    const dep = resolverDeposito(req.body.deposito_id);
    // Quien no ve el costo tampoco lo pisa: queda el que estaba
    if (!auth.puede(req.usuario, 'admin')) delete req.body.ultimo_costo;
    const p = normalizarProducto({ ...actual, ...req.body });
    if (!p.sku) p.sku = actual.sku;

    if (db.prepare('SELECT id FROM productos WHERE sku = ? AND id <> ?').get(p.sku, actual.id)) {
      return fail(res, 409, `El SKU ${p.sku} ya lo usa otro producto`);
    }
    chequearBarras(p.codigo_barras, actual.id);

    // Cambiar la unidad con stock cargado en cualquier local rompe el kardex.
    if (p.unidad !== actual.unidad) {
      const conStock = db.prepare(`
        SELECT d.nombre, s.stock_actual FROM stock_deposito s
          JOIN depositos d ON d.id = s.deposito_id
         WHERE s.producto_id = ? AND s.stock_actual <> 0
      `).all(actual.id);
      if (conStock.length) {
        const detalle = conStock.map((c) => `${c.stock_actual} ${actual.unidad} en ${c.nombre}`).join(', ');
        return fail(res, 400,
          `No se puede cambiar la unidad de "${actual.nombre}" mientras tenga stock (${detalle}). ` +
          'Llevar el stock a cero con un ajuste de inventario y recién después cambiar la unidad.');
      }
    }

    // Los minimos y la ubicacion son del local: solo se tocan si se eligio uno.
    const s = dep.consolidado ? null : normalizarStock({
      ...db.prepare('SELECT * FROM stock_deposito WHERE producto_id = ? AND deposito_id = ?').get(actual.id, dep.id), ...req.body });

    // Todo o nada: si algo de la ficha esta mal, no queda guardada la mitad
    db.transaction(() => {
      const sets = CAMPOS_PRODUCTO.map((c) => `${c} = @${c}`).join(', ');
      db.prepare(`UPDATE productos SET ${sets}, actualizado_en = datetime('now','localtime') WHERE id = @id`)
        .run({ ...p, id: actual.id });
      if (s) {
        const setsStock = CAMPOS_STOCK.map((c) => `${c} = @${c}`).join(', ');
        db.prepare(`UPDATE stock_deposito SET ${setsStock} WHERE producto_id = @pid AND deposito_id = @did`)
          .run({ ...s, pid: actual.id, did: dep.id });
      }
      anotarProducto(req, actual, actual.id);
    })();

    ok(res, { id: actual.id });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

// Baja logica: nunca se borra un producto con historial.
router.delete('/productos/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM productos WHERE id = ?').get(req.params.id);
  if (!p) return fail(res, 404, 'Producto no encontrado');

  const conStock = db.prepare(`
    SELECT d.nombre, s.stock_actual FROM stock_deposito s
      JOIN depositos d ON d.id = s.deposito_id
     WHERE s.producto_id = ? AND s.stock_actual <> 0
  `).all(p.id);

  if (conStock.length) {
    const detalle = conStock.map((c) => `${c.stock_actual} ${p.unidad} en ${c.nombre}`).join(', ');
    return fail(res, 400, `"${p.nombre}" todavía tiene stock (${detalle}). Dar de baja solo artículos en cero.`);
  }

  db.prepare("UPDATE productos SET activo = 0, actualizado_en = datetime('now','localtime') WHERE id = ?")
    .run(p.id);
  anotar(req, 'producto', `Dio de baja ${p.nombre} (${p.sku})`);
  ok(res, { id: p.id, activo: 0 });
});

router.post('/productos/:id/reactivar', (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM productos WHERE id = ?').get(req.params.id);
    if (!p) return fail(res, 404, 'Producto no encontrado');
    // Mientras estuvo de baja, su codigo de barras pudo pasar a otro producto
    chequearBarras(p.codigo_barras, p.id);
    db.prepare("UPDATE productos SET activo = 1, actualizado_en = datetime('now','localtime') WHERE id = ?").run(p.id);
    anotar(req, 'producto', `Reactivó ${p.nombre} (${p.sku})`);
    ok(res, { id: p.id, activo: 1 });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

// ---------- movimientos ----------

router.post('/movimientos', (req, res) => {
  try {
    const dep = resolverDeposito(req.body.deposito_id);
    if (dep.consolidado) {
      return fail(res, 400, 'Hay que elegir en qué local se hace el movimiento');
    }
    // Un ajuste pisa el stock con lo que se conto: no es para cualquiera
    if (limpiar(req.body.tipo) === 'ajuste' && !auth.puede(req.usuario, 'stock_admin')) {
      return fail(res, 403, 'Los ajustes de inventario los hace el dueño o el encargado de depósito');
    }
    const r = registrarMovimiento({
      producto_id: num(req.body.producto_id),
      deposito_id: dep.id,
      tipo: limpiar(req.body.tipo),
      motivo: limpiar(req.body.motivo),
      cantidad: num(req.body.cantidad),
      ingresada_en: req.body.ingresada_en === 'bulto' ? 'bulto' : 'unidad',
      documento: limpiar(req.body.documento),
      proveedor: limpiar(req.body.proveedor),
      responsable: limpiar(req.body.responsable),
      costo_unitario: precioDe(req.body.costo_unitario, 'El costo'),
      observaciones: limpiar(req.body.observaciones),
    });
    ok(res, r);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.post('/transferencias', (req, res) => {
  try {
    const r = registrarTransferencia({
      producto_id: num(req.body.producto_id),
      deposito_origen: num(req.body.deposito_origen),
      deposito_destino: num(req.body.deposito_destino),
      cantidad: num(req.body.cantidad),
      ingresada_en: req.body.ingresada_en === 'bulto' ? 'bulto' : 'unidad',
      documento: limpiar(req.body.documento),
      responsable: limpiar(req.body.responsable),
      observaciones: limpiar(req.body.observaciones),
    });
    ok(res, r);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.get('/movimientos', (req, res) => {
  try {
    const dep = resolverDeposito(req.query.deposito);
    const limite = limiteDe(req.query.limite);
    const filas = db.prepare(`
      SELECT m.*, p.nombre AS producto_nombre, p.sku,
             d.nombre AS deposito_nombre, d.codigo AS deposito_codigo
        FROM movimientos m
        JOIN productos p ON p.id = m.producto_id
        JOIN depositos d ON d.id = m.deposito_id
       ${dep.consolidado ? '' : 'WHERE m.deposito_id = @dep'}
       ORDER BY m.id DESC
       LIMIT @limite
    `).all({ dep: dep.id, limite });
    ok(res, filas);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

// ---------- resumen del panel ----------

/** Los que hay que reponer, del mas urgente al menos. Sin `limite`, todos. */
function listaReposicion(dep, limite = -1) {
  return db.prepare(`
    SELECT producto_id, deposito_id, deposito_nombre, sku, nombre, marca, unidad,
           stock_actual, stock_minimo, punto_reposicion, stock_maximo,
           proveedor_habitual, estado_stock, sector, pasillo, estante
      FROM ${dep.vista}
     WHERE activo = 1 AND estado_stock IN ('sin_stock','critico','reponer') ${dep.consolidado ? '' : 'AND deposito_id = @dep'}
     ORDER BY CASE estado_stock WHEN 'sin_stock' THEN 0 WHEN 'critico' THEN 1 ELSE 2 END, nombre
     LIMIT @limite
  `).all({ dep: dep.id, limite });
}

router.get('/reposicion', (req, res) => {
  try { ok(res, listaReposicion(resolverDeposito(req.query.deposito))); } catch (e) { fail(res, 400, e.message); }
});

/** Los numeros del menu, en un solo pedido. Cada uno ve los de lo que puede abrir. */
router.get('/avisos', (req, res) => {
  try {
    const dep = resolverDeposito(req.query.deposito);
    const stock = db.prepare(`
      SELECT COUNT(*) AS productos,
             COALESCE(SUM(CASE WHEN estado_stock IN ('sin_stock','critico','reponer') THEN 1 ELSE 0 END), 0) AS a_reponer
        FROM ${dep.vista} WHERE activo = 1 ${dep.consolidado ? '' : 'AND deposito_id = @dep'}
    `).get({ dep: dep.id });
    const avisos = { ...stock };
    if (auth.puede(req.usuario, 'ventas')) {
      avisos.cheques = cheques.contarPendientes();
      const t = ctacte.totalesDeCuentas();
      avisos.cuentas = { a_cobrar: t.a_cobrar, clientes_con_deuda: t.clientes_con_deuda };
    }
    if (auth.puede(req.usuario, 'admin')) avisos.facturas = facturacion.contarPendientes();
    if (auth.puede(req.usuario, 'stock_admin')) {
      const c = contarSugeridos();
      avisos.carga = { falta: (c.pendientes || 0) + (c.por_cargar || 0), cargados: c.cargados || 0 };
    }
    ok(res, avisos);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.get('/resumen', (req, res) => {
  try {
    const dep = resolverDeposito(req.query.deposito);
    const filtro = dep.consolidado ? '' : 'AND deposito_id = @dep';
    const p = { dep: dep.id };

    const base = db.prepare(`
      SELECT
        COUNT(*)                                                    AS total,
        SUM(CASE WHEN estado_stock = 'sin_stock' THEN 1 ELSE 0 END) AS sin_stock,
        SUM(CASE WHEN estado_stock = 'critico'   THEN 1 ELSE 0 END) AS criticos,
        SUM(CASE WHEN estado_stock = 'reponer'   THEN 1 ELSE 0 END) AS a_reponer,
        SUM(COALESCE(ultimo_costo,0) * stock_actual)                AS valorizado
      FROM ${dep.vista} WHERE activo = 1 ${filtro}
    `).get(p);

    // El panel muestra solo los primeros; la pantalla de Reposicion pide la lista entera
    const reponer = listaReposicion(dep, 8);
    const reponerTotal = (base.sin_stock || 0) + (base.criticos || 0) + (base.a_reponer || 0);

    const ultimos = db.prepare(`
      SELECT m.id, m.fecha, m.tipo, m.motivo, m.cantidad, m.unidad, m.documento,
             m.responsable, m.transferencia_id, p.nombre AS producto_nombre, p.sku,
             d.nombre AS deposito_nombre
        FROM movimientos m
        JOIN productos p ON p.id = m.producto_id
        JOIN depositos d ON d.id = m.deposito_id
       ${dep.consolidado ? '' : 'WHERE m.deposito_id = @dep'}
       ORDER BY m.id DESC LIMIT 12
    `).all(p);

    // Comparativa entre locales, siempre util aunque se este mirando uno solo
    const porLocal = db.prepare(`
      SELECT d.id, d.nombre,
             COUNT(*)                                                    AS articulos,
             SUM(CASE WHEN v.estado_stock IN ('sin_stock','critico') THEN 1 ELSE 0 END) AS bajo_minimo,
             SUM(COALESCE(v.ultimo_costo,0) * v.stock_actual)            AS valorizado
        FROM v_stock v JOIN depositos d ON d.id = v.deposito_id
       WHERE v.activo = 1 AND v.se_maneja = 1
       GROUP BY d.id ORDER BY d.orden
    `).all();

    // Lo vendido hoy: solo para quien ve el balance (el dueño), igual que el resto de la plata.
    let ventasHoy = null;
    if (auth.puede(req.usuario, 'admin')) {
      ventasHoy = db.prepare(`
        SELECT COUNT(*) AS cantidad, COALESCE(SUM(total), 0) AS total
          FROM documentos
         WHERE tipo = 'venta' AND estado <> 'anulada'
           AND fecha >= @hoy
           ${dep.consolidado ? '' : 'AND deposito_id = @dep'}
      `).get({ ...p, hoy: hoy() });
    }

    ok(res, { ...base, consolidado: dep.consolidado, reponer, reponer_total: reponerTotal, ultimos, por_local: porLocal, ventas_hoy: ventasHoy });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

// ---------- clientes ----------

function sucursalDe(v) {
  const id = Number(v);
  if (!id) return null;
  const d = db.prepare('SELECT id FROM depositos WHERE id = ? AND activo = 1').get(id);
  if (!d) throw new Error('Esa sucursal no existe');
  return d.id;
}

function condicionIva(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!facturacion.CONDICIONES_IVA[n]) throw new Error('Condición frente al IVA desconocida');
  return n;
}

router.get('/clientes', (req, res) => {
  const q = limpiar(req.query.q);
  const filas = q
    ? db.prepare(`SELECT * FROM clientes WHERE activo = 1
                    AND (nombre LIKE @q OR cuit LIKE @q OR telefono LIKE @q)
                  ORDER BY nombre LIMIT 50`).all({ q: `%${q}%` })
    : db.prepare('SELECT * FROM clientes WHERE activo = 1 ORDER BY nombre LIMIT 5000').all();
  ok(res, filas);
});

router.post('/clientes', (req, res) => {
  try {
    const nombre = limpiar(req.body.nombre);
    if (!nombre) return fail(res, 400, 'El nombre del cliente es obligatorio');
    if (db.prepare('SELECT id FROM clientes WHERE nombre = ? COLLATE NOCASE').get(nombre)) {
      return fail(res, 409, `Ya hay un cliente cargado como "${nombre}"`);
    }
    // Cada cuenta corriente es de una sucursal: cada local tiene sus clientes
    const sucursal = sucursalDe(req.body.deposito_id);
    if (!sucursal) return fail(res, 400, 'Elegí de qué sucursal es el cliente');
    const info = db.prepare(
      'INSERT INTO clientes (nombre, cuit, telefono, email, direccion, observaciones, condicion_iva, deposito_id) VALUES (?,?,?,?,?,?,?,?)'
    ).run(nombre, limpiar(req.body.cuit), limpiar(req.body.telefono),
      limpiar(req.body.email), limpiar(req.body.direccion), limpiar(req.body.observaciones),
      condicionIva(req.body.condicion_iva), sucursal);
    ok(res, db.prepare('SELECT * FROM clientes WHERE id = ?').get(info.lastInsertRowid));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.put('/clientes/:id', (req, res) => {
  try {
    const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(req.params.id));
    if (!c) return fail(res, 404, 'Cliente no encontrado');
    const nombre = limpiar(req.body.nombre);
    if (!nombre) return fail(res, 400, 'El nombre del cliente es obligatorio');
    if (db.prepare('SELECT id FROM clientes WHERE nombre = ? COLLATE NOCASE AND id <> ?').get(nombre, c.id)) {
      return fail(res, 409, `Ya hay otro cliente cargado como "${nombre}"`);
    }
    db.prepare(`
      UPDATE clientes SET nombre = ?, cuit = ?, telefono = ?, email = ?, direccion = ?, observaciones = ?,
             condicion_iva = ?, deposito_id = ?
       WHERE id = ?
    `).run(nombre, limpiar(req.body.cuit), limpiar(req.body.telefono), limpiar(req.body.email),
      limpiar(req.body.direccion), limpiar(req.body.observaciones),
      req.body.condicion_iva === undefined ? c.condicion_iva : condicionIva(req.body.condicion_iva),
      req.body.deposito_id === undefined ? c.deposito_id : (sucursalDe(req.body.deposito_id) || c.deposito_id), c.id);
    const ahora = db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id);
    const cambios = registro.diferencias(c, ahora, { nombre: 'nombre', cuit: 'CUIT', telefono: 'teléfono', email: 'mail',
      direccion: 'dirección', observaciones: 'observaciones', condicion_iva: 'condición de IVA', deposito_id: 'sucursal' });
    if (cambios) anotar(req, 'cliente', `${c.nombre}: ${cambios}`);
    ok(res, ahora);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

// ---------- cuentas corrientes ----------

router.get('/cuentas', (req, res) => {
  try {
    const r = ctacte.listarCuentas({ q: limpiar(req.query.q), solo_deuda: req.query.solo_deuda === '1', deposito: req.query.deposito });
    ok(res, r);
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.get('/clientes/:id/cuenta', (req, res) => {
  try {
    ok(res, ctacte.cuentaDe(Number(req.params.id), { desde: req.query.desde, hasta: req.query.hasta }));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.post('/clientes/:id/pagos', (req, res) => {
  try {
    ok(res, ctacte.registrarPago(Number(req.params.id), { ...req.body, fecha_exacta: null, documento_id: null }));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

/** Cargo a mano: el saldo que traia del cuaderno, un flete, un interes. */
router.post('/clientes/:id/cargos', (req, res) => {
  try {
    ok(res, ctacte.registrarCargo(Number(req.params.id), { ...req.body, fecha_exacta: null, documento_id: null }));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.post('/cuentas/movimientos/:id/anular', (req, res) => {
  try {
    const motivo = limpiar(req.body.motivo);
    if (!motivo) return fail(res, 400, 'Hay que anotar por qué se anula');
    ok(res, ctacte.anularMovimiento(Number(req.params.id), motivo, req.usuario.nombre));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

// ---------- presupuestos y ventas ----------

router.get('/documentos', (req, res) => {
  try {
    documentos.vencerPresupuestos();
    const dep = resolverDeposito(req.query.deposito);
    const where = [];
    const params = {};

    if (limpiar(req.query.tipo)) {
      where.push('d.tipo = @tipo');
      params.tipo = req.query.tipo;
    }
    if (!dep.consolidado) {
      where.push('d.deposito_id = @dep');
      params.dep = dep.id;
    }
    if (limpiar(req.query.estado)) {
      where.push('d.estado = @estado');
      params.estado = req.query.estado;
    }
    if (limpiar(req.query.q)) {
      where.push(`(d.cliente_nombre LIKE @q OR CAST(d.numero AS TEXT) = @numero
        OR EXISTS (SELECT 1 FROM documento_items i WHERE i.documento_id = d.id AND i.descripcion LIKE @q))`);
      params.q = `%${String(req.query.q).trim()}%`;
      params.numero = String(req.query.q).trim().replace(/^0+/, '');    // en pantalla se ve "007"
    }
    for (const [campo, comparar] of [['desde', '>='], ['hasta', '<']]) {
      const f = limpiar(req.query[campo]);
      if (!f) continue;
      if (!fechaValida(f)) throw new Error('Esa fecha no es válida');
      where.push(`d.fecha ${comparar} @${campo}`);
      params[campo] = campo === 'hasta' ? sumarDias(f, 1) : f;    // la fecha lleva hora: hasta ese dia inclusive
    }
    params.limite = limiteDe(req.query.limite);

    ok(res, db.prepare(`
      SELECT d.*, dep.nombre AS deposito_nombre, dep.codigo AS deposito_codigo,
             (SELECT COUNT(*) FROM documento_items i WHERE i.documento_id = d.id) AS renglones
        FROM documentos d JOIN depositos dep ON dep.id = d.deposito_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY d.fecha DESC, d.id DESC
       LIMIT @limite
    `).all(params));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.get('/documentos/:id', (req, res) => {
  const doc = documentos.obtenerDocumento(Number(req.params.id));
  if (!doc) return fail(res, 404, 'Documento no encontrado');
  if (doc.tipo === 'venta') doc.facturacion = facturacion.resumenDeVenta(doc.id);
  ok(res, doc);
});

/**
 * Lo que puede traer una venta o un presupuesto desde la pantalla. La fecha la
 * pone el sistema (si no, se podria cargar una venta con fecha de otro dia y
 * no aparecer en la caja), y el vinculo con un presupuesto lo arma solamente
 * "Convertir en venta".
 */
function datosDeDocumento(cuerpo) {
  const { fecha, presupuesto_id: _p, ...datos } = cuerpo;
  return datos;
}

router.post('/presupuestos', (req, res) => {
  try {
    const r = documentos.crearPresupuesto(datosDeDocumento(req.body));
    ok(res, documentos.obtenerDocumento(r.id));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.post('/ventas', (req, res) => {
  try {
    const r = db.transaction(() => {
      const v = documentos.crearVenta(datosDeDocumento(req.body));
      anotarRebajas(req, v.id);
      return v;
    })();
    ok(res, documentos.obtenerDocumento(r.id));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.post('/presupuestos/:id/convertir', (req, res) => {
  try {
    const r = db.transaction(() => {
      const v = documentos.convertirEnVenta(Number(req.params.id), req.body || {});
      anotarRebajas(req, v.id);
      return v;
    })();
    ok(res, documentos.obtenerDocumento(r.id));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.post('/documentos/:id/anular', async (req, res) => {
  let r;
  try {
    r = documentos.anularDocumento(Number(req.params.id), limpiar(req.body.motivo), req.usuario.nombre);
  } catch (e) {
    return fail(res, 400, e.message);
  }
  // Una venta facturada no se "desfactura": se le hace la nota de credito.
  // Si ARCA no responde, la venta queda anulada igual y la nota, pendiente.
  try {
    const nota = await facturacion.notaDeCredito(r.id, req.usuario.nombre);
    if (nota) r.nota_credito = { id: nota.id, estado: nota.estado };
  } catch (e) {
    r.nota_credito = { estado: 'pendiente', error: e.message, id: e.factura_id || null };
  }
  ok(res, r);
});

// ---------- factura electronica (ARCA) ----------

router.get('/facturacion', (_req, res) => ok(res, facturacion.resumenConfig()));

router.put('/facturacion', (req, res) => {
  try {
    const antes = facturacion.config();
    const r = facturacion.guardarConfig(req.body);
    const cambios = registro.diferencias(antes, facturacion.config(), { ambiente: 'ambiente', cuit: 'CUIT', punto_venta: 'punto de venta',
      razon_social: 'razón social', domicilio: 'domicilio', iibb: 'Ingresos Brutos', inicio_actividades: 'inicio de actividades' });
    if (cambios) anotar(req, 'facturacion', cambios);
    ok(res, r);
  } catch (e) { fail(res, 400, e.message); }
});

router.post('/facturacion/pedido', (req, res) => {
  try { ok(res, facturacion.generarPedido(req.body.ambiente)); } catch (e) { fail(res, 400, e.message); }
});

router.post('/facturacion/certificado', (req, res) => {
  try {
    const r = facturacion.instalarCertificado(req.body.ambiente, req.body.certificado);
    anotar(req, 'facturacion', `Instaló un certificado de ${req.body.ambiente}`);
    ok(res, r);
  } catch (e) { fail(res, 400, e.message); }
});

router.post('/facturacion/probar', async (_req, res) => ok(res, await facturacion.probarConexion()));

router.get('/facturas', (req, res) => {
  try { ok(res, facturacion.listarFacturas({ limite: limiteDe(req.query.limite), estado: limpiar(req.query.estado) })); } catch (e) { fail(res, 400, e.message); }
});

router.get('/facturas/:id', (req, res) => {
  const f = facturacion.obtenerFactura(Number(req.params.id));
  if (!f) return fail(res, 404, 'Comprobante no encontrado');
  ok(res, f);
});

/** Respuesta comun: la factura emitida, o el motivo (y si quedo pendiente). */
async function responderFactura(res, promesa) {
  try {
    const f = await promesa;
    ok(res, facturacion.obtenerFactura(f.id));
  } catch (e) {
    res.status(e.pendiente ? 502 : 400).json({ ok: false, error: e.message, pendiente: !!e.pendiente, factura_id: e.factura_id || null });
  }
}

router.post('/ventas/:id/facturar', (req, res) =>
  responderFactura(res, facturacion.facturarVenta(Number(req.params.id), req.body || {}, req.usuario.nombre)));

router.post('/facturas/:id/reintentar', (req, res) =>
  responderFactura(res, facturacion.reintentar(Number(req.params.id))));

/** Factura hecha por error: nota de credito, la venta queda como esta. */
router.post('/facturas/:id/anular', (req, res) =>
  responderFactura(res, facturacion.anularFactura(Number(req.params.id), req.usuario.nombre)));

router.post('/ventas/:id/nota-credito', async (req, res) => {
  try {
    const nota = await facturacion.notaDeCredito(Number(req.params.id), req.usuario.nombre);
    if (!nota) return fail(res, 400, 'Esa venta no tiene factura autorizada');
    ok(res, facturacion.obtenerFactura(nota.id));
  } catch (e) {
    res.status(e.pendiente ? 502 : 400).json({ ok: false, error: e.message, pendiente: !!e.pendiente });
  }
});

// ---------- cheques ----------

router.get('/cheques', (req, res) => {
  try {
    const filtros = {
      tipo: limpiar(req.query.tipo),
      estado: limpiar(req.query.estado),
      pendientes: req.query.pendientes === '1',
      desde: limpiar(req.query.desde),
      hasta: limpiar(req.query.hasta),
      q: limpiar(req.query.q),
    };
    // Con `cuantos` se manda un pedazo y el total; si no, la lista entera
    ok(res, req.query.cuantos === undefined ? cheques.listarCheques(filtros)
      : { total: cheques.contarCheques(filtros), filas: cheques.listarCheques(filtros, tramoDe(req)) });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.get('/cheques/resumen', (_req, res) => {
  try { ok(res, cheques.resumen()); } catch (e) { fail(res, 400, e.message); }
});

router.get('/cheques/calendario', (req, res) => {
  try {
    const hoy = new Date();
    ok(res, cheques.calendario(
      num(req.query.anio, hoy.getFullYear()),
      num(req.query.mes, hoy.getMonth() + 1)
    ));
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.post('/cheques', (req, res) => {
  try { ok(res, cheques.crearCheque(req.body)); } catch (e) { fail(res, 400, e.message); }
});

const nombreCheque = (c) => `Cheque ${c.tipo} N° ${c.numero} ${c.banco || ''}, ${registro.plata(c.importe)}`;

router.post('/cheques/:id/estado', (req, res) => {
  try {
    // Las dos cosas juntas: no puede quedar rechazado sin que la deuda vuelva
    const { ch, cargo, devuelto } = db.transaction(() => {
      const antes = cheques.obtenerCheque(Number(req.params.id));
      const cheque = cheques.cambiarEstado(Number(req.params.id), limpiar(req.body.estado), limpiar(req.body.observaciones));
      anotar(req, 'cheque', `${nombreCheque(cheque)}: ${antes.estado} → ${cheque.estado}`);
      // Si con ese cheque se habia pagado una cuenta corriente, la deuda vuelve
      return {
        ch: cheque,
        cargo: cheque.estado === 'rechazado' ? ctacte.chequeRechazado(cheque, req.usuario.nombre) : null,
        // Y si estaba rechazado y se corrige, esa deuda se saca
        devuelto: antes.estado === 'rechazado' ? ctacte.chequeDejaDeEstarRechazado(cheque, req.usuario.nombre) : null,
      };
    })();
    ok(res, {
      ...ch,
      cuenta_recargada: cargo ? { importe: cargo.movimiento.importe, saldo: cargo.saldo } : null,
      cuenta_corregida: devuelto,
    });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

router.delete('/cheques/:id', (req, res) => {
  try {
    const c = cheques.obtenerCheque(Number(req.params.id));
    const r = cheques.eliminarCheque(Number(req.params.id));
    anotar(req, 'cheque', `Borró: ${nombreCheque(c)}`);
    ok(res, r);
  } catch (e) { fail(res, 400, e.message); }
});


// ---------- relevamiento / carga rapida ----------
// Pasada 1: decidir que se maneja. Pasada 2: completarlo con la mercaderia
// delante. Por eso son dos endpoints distintos y no un formulario largo.

const DECISIONES = ['pendiente', 'si', 'no', 'a_pedido'];

function contarSugeridos() {
  return db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN decision = 'pendiente' THEN 1 ELSE 0 END) AS pendientes,
      SUM(CASE WHEN decision = 'si'        THEN 1 ELSE 0 END) AS si,
      SUM(CASE WHEN decision = 'no'        THEN 1 ELSE 0 END) AS no,
      SUM(CASE WHEN decision = 'a_pedido'  THEN 1 ELSE 0 END) AS a_pedido,
      SUM(CASE WHEN producto_id IS NOT NULL THEN 1 ELSE 0 END) AS cargados,
      -- Lo que todavia falta completar en el deposito
      SUM(CASE WHEN decision IN ('si','a_pedido') AND producto_id IS NULL THEN 1 ELSE 0 END) AS por_cargar
    FROM sugeridos
  `).get();
}

router.get('/sugeridos', (req, res) => {
  try {
    const where = [];
    const params = {};

    const estado = limpiar(req.query.estado);
    if (estado === 'por_cargar') {
      where.push("decision IN ('si','a_pedido') AND producto_id IS NULL");
    } else if (estado && DECISIONES.includes(estado)) {
      where.push('decision = @estado');
      params.estado = estado;
    }
    if (limpiar(req.query.rubro)) {
      where.push('rubro = @rubro');
      params.rubro = req.query.rubro;
    }

    // El resumen muestra solo los numeros: la lista entera se manda cuando se va a recorrer
    const items = estado === 'resumen' ? [] : db.prepare(`
      SELECT s.*, p.sku AS producto_sku, p.nombre AS producto_nombre
        FROM sugeridos s LEFT JOIN productos p ON p.id = s.producto_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY s.orden, s.id
    `).all(params);

    for (const it of items) it.categoria_sugerida = categoriaDeRubro(it.rubro);

    const rubros = db.prepare(`
      SELECT rubro,
             COUNT(*) AS total,
             SUM(CASE WHEN decision = 'pendiente' THEN 1 ELSE 0 END) AS pendientes,
             SUM(CASE WHEN decision IN ('si','a_pedido') THEN 1 ELSE 0 END) AS elegidos,
             SUM(CASE WHEN producto_id IS NOT NULL THEN 1 ELSE 0 END) AS cargados
        FROM sugeridos GROUP BY rubro ORDER BY MIN(orden)
    `).all();

    ok(res, { conteo: contarSugeridos(), rubros, items });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

/** Pasada 1: si lo manejamos o no. Se puede volver atras cuantas veces haga falta. */
router.post('/sugeridos/:id/decision', (req, res) => {
  try {
    const decision = limpiar(req.body.decision);
    if (!DECISIONES.includes(decision)) {
      return fail(res, 400, `Decisión inválida: ${decision}`);
    }
    const s = db.prepare('SELECT * FROM sugeridos WHERE id = ?').get(Number(req.params.id));
    if (!s) return fail(res, 404, 'Ese producto sugerido no existe');

    if (s.producto_id && decision === 'no') {
      return fail(res, 400,
        'Este producto ya se dio de alta en el maestro. Si no lo manejás más, dalo de baja desde Productos.');
    }

    db.prepare(`
      UPDATE sugeridos SET decision = ?, decidido_en = datetime('now','localtime') WHERE id = ?
    `).run(decision, s.id);

    ok(res, { id: s.id, decision, conteo: contarSugeridos() });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

/** Pasada 2: crear el producto real a partir del sugerido y dejarlos vinculados. */
router.post('/sugeridos/:id/producto', (req, res) => {
  try {
    const s = db.prepare('SELECT * FROM sugeridos WHERE id = ?').get(Number(req.params.id));
    if (!s) return fail(res, 404, 'Ese producto sugerido no existe');
    if (s.producto_id) {
      return fail(res, 409, `"${s.nombre}" ya se había cargado. Editalo desde Productos.`);
    }

    const dep = resolverDeposito(req.body.deposito_id);
    if (dep.consolidado) {
      return fail(res, 400, 'Hay que elegir en qué local se está cargando');
    }

    const cuerpo = {
      ...req.body,
      nombre: limpiar(req.body.nombre) || s.nombre,
      categoria: limpiar(req.body.categoria) || categoriaDeRubro(s.rubro),
      unidad: limpiar(req.body.unidad) || s.unidad,
    };
    if (!cuerpo.unidad) return fail(res, 400, 'Falta elegir la unidad de stock');

    const p = normalizarProducto(cuerpo);
    const st = normalizarStock(cuerpo);
    chequearBarras(p.codigo_barras);

    if (!p.sku) p.sku = sugerirSku(p.nombre, p.categoria);
    if (db.prepare('SELECT id FROM productos WHERE sku = ?').get(p.sku)) {
      return fail(res, 409, `Ya existe un producto con el SKU ${p.sku}`);
    }

    const id = db.transaction(() => {
      const cols = CAMPOS_PRODUCTO.join(', ');
      const vals = CAMPOS_PRODUCTO.map((c) => '@' + c).join(', ');
      const info = db.prepare(`INSERT INTO productos (${cols}) VALUES (${vals})`).run(p);
      const id = info.lastInsertRowid;

      asegurarFilasDeStock(id);

      const sets = CAMPOS_STOCK.map((c) => `${c} = @${c}`).join(', ');
      db.prepare(`UPDATE stock_deposito SET ${sets} WHERE producto_id = @pid AND deposito_id = @did`)
        .run({ ...st, pid: id, did: dep.id });

      // Lo contado entra como recuento de apertura, para que quede en el kardex
      const contado = num(req.body.stock_inicial, 0);
      if (contado > 0) {
        registrarMovimiento({
          producto_id: id,
          deposito_id: dep.id,
          tipo: 'ajuste',
          motivo: 'inventario',
          cantidad: contado,
          ingresada_en: req.body.stock_inicial_en === 'bulto' ? 'bulto' : 'unidad',
          responsable: limpiar(req.body.responsable) || 'Carga inicial',
          observaciones: 'Conteo de apertura durante el relevamiento',
        });
      }

      db.prepare(`
        UPDATE sugeridos
           SET producto_id = ?, decision = CASE WHEN decision = 'pendiente' THEN 'si' ELSE decision END,
               cargado_en = datetime('now','localtime')
         WHERE id = ?
      `).run(id, s.id);
      anotarProducto(req, null, id);
      return id;
    })();

    ok(res, {
      sugerido_id: s.id,
      producto: db.prepare('SELECT * FROM v_stock WHERE producto_id = ? AND deposito_id = ?')
        .get(id, dep.id),
      conteo: contarSugeridos(),
    });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

/** Agrega a mano algo que no estaba en la lista sugerida. */
router.post('/sugeridos', (req, res) => {
  try {
    const nombre = limpiar(req.body.nombre);
    if (!nombre) return fail(res, 400, 'Falta el nombre');
    const rubro = limpiar(req.body.rubro) || 'Varios';

    const repetido = db.prepare('SELECT id FROM sugeridos WHERE rubro = ? AND nombre = ? COLLATE NOCASE')
      .get(rubro, nombre);
    if (repetido) return fail(res, 409, `"${nombre}" ya está en la lista de ${rubro}`);

    const ultimo = db.prepare('SELECT COALESCE(MAX(orden),0) AS n FROM sugeridos').get().n;
    const info = db.prepare(`
      INSERT INTO sugeridos (orden, rubro, nombre, unidad_texto, unidad, decision, decidido_en)
      VALUES (?,?,?,?,?, 'si', datetime('now','localtime'))
    `).run(ultimo + 1, rubro, nombre, limpiar(req.body.unidad_texto), limpiar(req.body.unidad));

    ok(res, { id: info.lastInsertRowid, conteo: contarSugeridos() });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

module.exports = router;
