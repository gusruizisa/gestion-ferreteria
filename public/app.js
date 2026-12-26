/* ============================================================
   El Manantial - Control de Stock  |  frontend
   Dos locales: un maestro compartido, stock separado por deposito.
   ============================================================ */
'use strict';

const estado = {
  vista: 'panel',
  deposito: 0,                 // 0 = todos los depositos (vista consolidada)
  catalogos: { depositos: [], unidades: [], categorias: [], proveedores: [], motivos: {} },
  productos: [],
  resumen: null,
  filtros: { q: '', categoria: '', estado: '' },
  usuario: null,               // quien inicio sesion
  cuentas: null,               // totales de cuentas corrientes para el panel
  animar: true,                // la proxima pantalla entra con animacion
};

/** El usuario que inicio sesion tiene este permiso? (lo decide el servidor; esto solo oculta botones) */
function puede(permiso) {
  return Boolean(estado.usuario && (estado.usuario.permisos || []).includes(permiso));
}

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => Array.from(raiz.querySelectorAll(sel));

// ---------------- utilidades ----------------

function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Armar un formateador de numeros es caro y cada tabla usa cientos: se arma uno por cantidad de decimales
const formateadores = new Map();
function enTexto(x, minimo, maximo) {
  const clave = minimo * 100 + maximo;
  let f = formateadores.get(clave);
  if (!f) formateadores.set(clave, f = new Intl.NumberFormat('es-AR', { minimumFractionDigits: minimo, maximumFractionDigits: maximo }));
  return f.format(x);
}

function nf(n, dec = 2) {
  const x = Number(n) || 0;
  const usar = Number.isInteger(x) ? 0 : dec;
  return enTexto(x, usar, usar);
}

function plata(n) {
  if (n === null || n === undefined || n === '') return '—';
  return '$ ' + enTexto(Number(n), 2, 2);
}

// Para los números grandes de los tableros: sin centavos, que ahí solo estorban.
function plataEntera(n) {
  if (n === null || n === undefined || n === '') return '—';
  const x = Math.round(Number(n) || 0);
  return (x < 0 ? '- $ ' : '$ ') + enTexto(Math.abs(x), 0, 0);
}

function abrevUnidad(codigo) {
  const u = estado.catalogos.unidades.find((x) => x.codigo === codigo);
  return u ? u.abrev : codigo;
}

function nombreDeposito(id) {
  if (!id) return 'Todos los depósitos';
  const d = estado.catalogos.depositos.find((x) => x.id === Number(id));
  return d ? d.nombre : '—';
}

const esConsolidado = () => Number(estado.deposito) === 0;

const ROTULO_ESTADO = {
  sin_stock: 'Sin stock', critico: 'Crítico', reponer: 'Reponer', ok: 'OK', inactivo: 'Inactivo',
};

function tagEstado(e) {
  return `<span class="tag tag--${esc(e)}">${esc(ROTULO_ESTADO[e] || e)}</span>`;
}

function ubicacion(p) {
  const partes = [p.sector, p.pasillo, p.estante].filter(Boolean);
  return partes.length ? `<span class="pill-ubicacion">${esc(partes.join(' · '))}</span>`
                       : '<span style="color:var(--gris-500)">—</span>';
}

function toast(mensaje, tipo = 'ok') {
  const t = document.createElement('div');
  t.className = 'toast' + (tipo === 'error' ? ' toast--error' : '');
  t.textContent = mensaje;
  $('#toasts').appendChild(t);
  setTimeout(() => {
    t.classList.add('toast--sale');
    setTimeout(() => t.remove(), 260);
  }, tipo === 'error' ? 6000 : 4000);
}

/** Lo que se esta guardando en este momento, para no mandarlo dos veces. */
const guardando = new Set();

/**
 * Pide algo al servidor. Al guardar, el doble clic se frena aca y no en cada
 * boton: mientras el pedido va y viene se apagan los botones de la ventana, y
 * si igual llega otro identico (un botón de una lista, Enter apretado) se
 * ignora: el primero ya va a contestar.
 */
async function api(ruta, opciones = {}) {
  if (!opciones.method || opciones.method === 'GET') return pedirAlServidor(ruta, opciones);
  const clave = `${opciones.method} ${ruta} ${opciones.body || ''}`;
  if (guardando.has(clave)) return new Promise(() => {});
  guardando.add(clave);
  const botones = $$('#modales .modal__pie .btn--primario:not(:disabled), #modales .modal__pie .btn--peligro:not(:disabled)');
  botones.forEach((b) => { b.disabled = true; });
  try {
    return await pedirAlServidor(ruta, opciones);
  } finally {
    guardando.delete(clave);
    botones.forEach((b) => { b.disabled = false; });
  }
}

async function pedirAlServidor(ruta, opciones) {
  let r;
  try {
    r = await fetch('/api' + ruta, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      ...opciones,
    });
  } catch (e) {
    throw new Error('No hay conexión con el sistema. Fijate que la PC del local esté prendida.');
  }
  const j = await r.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor' }));
  if (!r.ok || !j.ok) {
    // La sesion vencio o la cerraron desde otro lado: de vuelta al ingreso
    if (r.status === 401 && j.codigo === 'sin_sesion' && estado.usuario) {
      estado.usuario = null;
      cerrarModal();
      mostrarIngreso({ aviso: 'Tu sesión se cerró. Volvé a ingresar.' });
    }
    if (r.status === 403 && j.codigo === 'cambiar_clave' && estado.usuario) {
      mostrarClaveObligatoria();
    }
    const err = new Error(j.error || 'Error de comunicación con el servidor');
    err.datos = j;
    throw err;
  }
  return j.data;
}

// ---------------- carga ----------------

async function cargarCatalogos() {
  estado.catalogos = await api('/catalogos');
  estado.usuario = estado.catalogos.usuario || estado.usuario;
  // El local elegido se recuerda por persona. La primera vez arranca en el
  // local donde esa persona trabaja, si el dueño se lo asigno.
  const guardado = localStorage.getItem(claveDeposito());
  if (guardado !== null) estado.deposito = Number(guardado);
  else if (estado.usuario && estado.usuario.deposito_id) estado.deposito = Number(estado.usuario.deposito_id);
  else estado.deposito = 0;
  if (estado.deposito && !estado.catalogos.depositos.some((d) => d.id === estado.deposito)) estado.deposito = 0;
}

function claveDeposito() {
  return 'manantial_deposito_' + (estado.usuario ? estado.usuario.id : 0);
}

/**
 * Escribiendo rápido salen varias búsquedas: vale la última que se pidió, no la última que llega.
 *   const vale = esElUltimo('productos'); ...esperar...; if (vale()) ...
 */
const pedidos = {};
function esElUltimo(que) {
  const n = pedidos[que] = (pedidos[que] || 0) + 1;
  return () => pedidos[que] === n;
}

const POR_PEDIDO = 240;

/**
 * El principio de una lista larga. Sabe cuántos son en total (`total`) y cómo
 * traer los que siguen (`traerMas`): lo usa seguirTandas cuando se baja hasta ahí.
 */
async function listaLarga(ruta, filtros) {
  const tramo = (saltear) => api(`${ruta}?${new URLSearchParams({ ...filtros, cuantos: POR_PEDIDO, saltear })}`);
  const { filas, total } = await tramo(0);
  return Object.assign(filas, { total, traerMas: async () => (await tramo(filas.length)).filas });
}

async function cargarProductos() {
  const vale = esElUltimo('productos');
  const lista = await listaLarga('/productos', { para: 'tabla', deposito: estado.deposito, ...estado.filtros });
  if (vale()) estado.productos = lista;
}

/** Todo el catálogo para elegir un producto (vender, mover, transferir), por orden alfabético. */
async function traerCatalogo(deposito) {
  const { columnas, filas } = await api(`/productos?para=elegir&deposito=${deposito}`);
  const lista = filas.map((fila) => {
    const p = {};
    columnas.forEach((c, i) => { p[c] = fila[i]; });
    p.busca = [p.nombre, p.sku, p.marca, p.codigo_barras].join('\n').toLowerCase();
    return p;
  });
  // Un comparador para toda la lista: localeCompare arma uno por cada par
  const orden = new Intl.Collator('es');
  return lista.sort((a, b) => orden.compare(a.nombre, b.nombre));
}

/** Los primeros que tienen ese texto en el nombre, el SKU, la marca o el código. */
function buscarEnCatalogo(lista, texto, { conStockPrimero = false, cuantos = 8 } = {}) {
  const hay = lista.filter((p) => p.busca.includes(texto));
  if (!conStockPrimero) return hay.slice(0, cuantos);
  return [...hay.filter((p) => p.stock_actual > 0), ...hay.filter((p) => !(p.stock_actual > 0))].slice(0, cuantos);
}

/** El producto que tiene exactamente ese código de barras o ese SKU. */
function productoPorCodigo(lista, texto) {
  const c = String(texto || '').trim().toLowerCase();
  if (!c) return null;
  return lista.find((p) => (p.codigo_barras || '').trim().toLowerCase() === c)
      || lista.find((p) => (p.sku || '').trim().toLowerCase() === c)
      || null;
}

const stockDe = (p) => `<strong class="${Number(p.stock_actual) <= 0 ? 'sin-stock' : ''}">${nf(p.stock_actual)} ${esc(abrevUnidad(p.unidad))}</strong>`;

/** El casillero para buscar un producto: el mismo en la venta, la cuenta corriente, los movimientos y las transferencias. */
function casilleroBuscador(id, texto, otros = '') {
  return `<div class="buscador-venta">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      <input type="text" id="${id}" autocomplete="off" placeholder="${esc(texto)}" ${otros}>
      <div class="resultados"></div>
    </div>`;
}

/**
 * Hace andar un casilleroBuscador: muestra hasta 8 mientras se escribe y llama a
 * `alElegir(producto)` al tocar uno o con Enter (que es lo que manda el lector).
 *   lista         función que devuelve el catálogo (ver traerCatalogo)
 *   derecha       lo que va a la derecha de cada resultado
 *   conStock      agrega el stock y pone primero lo que hay
 *   antesDeEnter  si devuelve true, ya se hizo cargo de lo escrito
 * Devuelve cerrar(), que esconde la lista.
 */
function conectarBuscador(input, { lista, alElegir, derecha, conStock = false, antesDeEnter = () => false }) {
  const caja = input.parentNode.querySelector('.resultados');
  const cerrar = () => { caja.innerHTML = ''; caja.classList.remove('abierto'); };

  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    if (q.length < 2) return cerrar();
    // Primero lo que se puede vender: si no, los agotados tapan al que sí hay
    caja.innerHTML = buscarEnCatalogo(lista(), q, { conStockPrimero: conStock }).map((p) => `
      <button type="button" class="resultado" data-producto="${p.producto_id}">
        <div class="resultado__nombre">${esc(p.nombre)}</div>
        <div class="resultado__datos">
          <span class="sku">${esc(p.sku)}</span>${p.marca ? ' · ' + esc(p.marca) : ''}${conStock ? ' · Stock: ' + stockDe(p) : ''}
        </div>
        <div class="resultado__precio">${derecha(p)}</div>
      </button>`).join('') || '<div class="resultado resultado--vacio">No hay ningún producto con ese nombre</div>';
    caja.classList.add('abierto');
  });

  const elegir = (p) => { if (p) { cerrar(); alElegir(p); } };
  caja.addEventListener('click', (e) => {
    const id = Number(e.target.closest('[data-producto]')?.dataset.producto);
    if (id) elegir(lista().find((p) => p.producto_id === id));
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      // El lector "escribe" el código y aprieta Enter: si es exactamente el de un
      // producto, entra ese y no el primero de la lista
      if (antesDeEnter(input.value)) return;
      const exacto = productoPorCodigo(lista(), input.value);
      if (exacto) elegir(exacto); else caja.querySelector('[data-producto]')?.click();
    }
    // Con la lista abierta, Escape cierra la lista y nada más
    if (e.key === 'Escape' && caja.classList.contains('abierto')) { e.preventDefault(); cerrar(); }
  });
  return cerrar;
}

/**
 * Un campo de formulario para elegir UN producto. Lo elegido va en el casillero
 * escondido `producto_id`; si después se toca el texto, deja de estar elegido:
 * nunca se guarda un producto distinto del que se lee.
 */
function campoProducto(ayudas) {
  return `<div class="campo campo--ancho campo-producto">
      <label>Producto <span class="obligatorio">*</span></label>
      ${casilleroBuscador('elegir-producto', 'Escribí el nombre o pasá el lector…')}
      <input type="hidden" name="producto_id">
      <span class="ayuda" id="${ayudas}"></span>
    </div>`;
}
function conectarCampoProducto(lista, { elegido = null, alCambiar, conStock = true }) {
  const texto = $('#elegir-producto');
  const oculto = $('input[name=producto_id]', $('#modales'));
  const poner = (p) => {
    oculto.value = p ? p.producto_id : '';
    if (p) texto.value = `${p.nombre} — ${p.sku}`;
    alCambiar(p);
  };
  conectarBuscador(texto, {
    lista: () => lista, conStock, derecha: () => '',
    alElegir: (p) => { poner(p); $('input[name=cantidad]', $('#modales')).focus(); },
  });
  texto.addEventListener('input', () => { if (oculto.value) poner(null); });
  texto.addEventListener('focus', () => texto.select());
  poner(lista.find((p) => p.producto_id === elegido) || null);
  // Con el producto ya puesto se arranca por la cantidad
  (oculto.value ? $('input[name=cantidad]', $('#modales')) : texto).focus();
}

async function cargarResumen() {
  estado.resumen = await api('/resumen?deposito=' + estado.deposito);
}

// ---------------- vistas ----------------

const TITULOS = {
  panel:        ['Panel', 'Estado general'],
  ventas:       ['Ventas', 'Todo lo que se vendió, con su comprobante'],
  presupuestos: ['Presupuestos', 'Cotizaciones enviadas a clientes'],
  cheques:      ['Movimientos de cheques', 'Qué se cobra y qué se paga, y qué día'],
  carga:        ['Carga rápida', 'Armar el catálogo inicial sin tipear de cero'],
  productos:    ['Productos', 'Maestro de artículos y stock registrado'],
  movimientos:  ['Movimientos', 'Kardex: todo lo que entró, salió, se ajustó y se transfirió'],
  reposicion:   ['Reposición', 'Qué hay que comprar antes de quedarse sin stock'],
  cuentas:      ['Cuentas corrientes', 'Quién debe, cuánto y desde cuándo'],
  balance:      ['Balance', 'Lo que entró, lo que salió y lo que viene'],
  usuarios:     ['Usuarios', 'Quién puede entrar al sistema y qué puede hacer'],
  facturacion:  ['Facturación', 'Factura electrónica con ARCA'],
};

/** Permiso que hace falta para ver cada pantalla. Las que no figuran las ve cualquiera. */
const PERMISO_VISTA = {
  ventas: 'ventas', presupuestos: 'ventas', cheques: 'ventas', cuentas: 'ventas',
  carga: 'stock_admin', balance: 'admin', usuarios: 'admin', facturacion: 'admin',
};

async function ir(vista) {
  if (!TITULOS[vista] || (PERMISO_VISTA[vista] && !puede(PERMISO_VISTA[vista]))) vista = 'panel';
  if (estado.vista !== vista) window.scrollTo(0, 0);
  estado.vista = vista;
  estado.animar = true;
  $$('.nav__item').forEach((b) => b.classList.toggle('activo', b.dataset.vista === vista));
  const [t, s] = TITULOS[vista];
  $('#titulo').textContent = t;
  $('#subtitulo').textContent = s + ' · ' + nombreDeposito(estado.deposito);
  await render();
}

async function cambiarDeposito(valor) {
  estado.deposito = Number(valor);
  localStorage.setItem(claveDeposito(), String(estado.deposito));
  const sel = $('#selector-deposito');
  if (sel && sel.value !== String(estado.deposito)) sel.value = String(estado.deposito);
  estado.animar = true;
  $('#subtitulo').textContent = TITULOS[estado.vista][1] + ' · ' + nombreDeposito(estado.deposito);
  document.body.classList.toggle('es-consolidado', esConsolidado());
  await render();
}

/** Cada pantalla: como se arma y que hay que conectar despues de dibujarla. */
const VISTAS = {
  panel: [async (pedirAvisos) => {
    // Lo que deben las cuentas ya viene en los numeros del menu
    const [, avisos] = await Promise.all([cargarResumen(), pedirAvisos()]);
    estado.cuentas = avisos.cuentas || null;
    return vistaPanel();
  }],
  productos:    [async () => { await cargarProductos(); return vistaProductos(); }, () => conectarFiltros()],
  movimientos:  [() => vistaMovimientos()],
  reposicion:   [() => vistaReposicion()],
  ventas:       [() => vistaDocumentos('venta'), () => conectarDocumentos('venta')],
  presupuestos: [() => vistaDocumentos('presupuesto'), () => conectarDocumentos('presupuesto')],
  cheques:      [() => vistaCheques()],
  cuentas:      [() => vistaCuentas(), () => conectarCuentas()],
  balance:      [() => vistaBalance()],
  carga:        [() => vistaCarga(), () => reponerFichaDeCarga()],
  usuarios:     [() => vistaUsuarios()],
  facturacion:  [() => vistaFacturacion()],
};

let turnoRender = 0;

async function render() {
  const c = $('#contenido');
  // Si mientras se esperaban los datos se paso a otra pantalla, esta ya no se dibuja
  const turno = ++turnoRender;
  try {
    const [armar, conectar] = VISTAS[estado.vista];
    // Los numeros del menu viajan a la par de la pantalla: ninguno espera al otro
    let avisos;
    const pedirAvisos = () => (avisos = avisos || api('/avisos?deposito=' + estado.deposito));
    const armado = armar(pedirAvisos);
    refrescarAvisos(pedirAvisos());
    const html = await armado;
    if (turno !== turnoRender) return;
    c.innerHTML = html;
    if (conectar) conectar();
    seguirTandas(c);
    animarVista(c);
  } catch (e) {
    if (!estado.usuario || turno !== turnoRender) return;   // la sesion se cerro: ya se esta mostrando el ingreso
    c.innerHTML = `<div class="aviso aviso--error">${esc(e.message)}</div>`;
  }
}

// ---------------- animaciones ----------------

const SIN_ANIMACION = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * La pantalla entra deslizandose y los numeros grandes cuentan desde cero.
 * Solo al cambiar de pantalla o de local: cuando se refresca despues de
 * guardar algo no se anima, para que no maree a quien esta trabajando.
 */
function animarVista(c) {
  if (!estado.animar || SIN_ANIMACION) { estado.animar = false; return; }
  estado.animar = false;
  c.classList.remove('entra');
  void c.offsetWidth;            // obliga al navegador a reiniciar la animacion
  c.classList.add('entra');
  contarNumeros(c);
}

/** Hace contar desde cero a los numeros de las tarjetas. */
function contarNumeros(raiz) {
  if (SIN_ANIMACION) return;
  $$('.kpi__valor, [data-contar]', raiz).forEach((el) => {
    const texto = el.textContent.trim();
    const m = texto.match(/^(-?\s?\$\s?|-)?([\d.]+)(?:,(\d+))?$/);
    if (!m) return;
    const prefijo = m[1] || '';
    const decimales = m[3] ? m[3].length : 0;
    const final = Number(m[2].replace(/\./g, '') + (m[3] ? '.' + m[3] : ''));
    if (!final) return;
    const inicio = performance.now();
    const dura = 650;
    const paso = (t) => {
      const k = Math.min(1, (t - inicio) / dura);
      const suave = 1 - Math.pow(1 - k, 3);
      el.textContent = prefijo + enTexto(final * suave, decimales, decimales);
      if (k < 1) requestAnimationFrame(paso);
      else el.textContent = texto;
    };
    requestAnimationFrame(paso);
  });
}

/** Los numeros del menu. Van todos en un pedido: se piden en cada pantalla. */
async function refrescarAvisos(pedido = api('/avisos?deposito=' + estado.deposito)) {
  const vale = esElUltimo('avisos');
  let a;
  try { a = await pedido; } catch (e) { return; /* no es crítico */ }
  if (!vale()) return;
  const poner = (id, texto, titulo = '') => {
    const badge = $('#badge-' + id);
    if (badge) { badge.textContent = texto; badge.title = titulo; }
    return badge;
  };
  poner('productos', a.productos);
  poner('reposicion', a.a_reponer);

  if (a.cheques) {
    const { pendientes, vencidos } = a.cheques;
    poner('cheques', pendientes, vencidos
      ? `${vencidos} cheque(s) pasaron la fecha y siguen pendientes`
      : `${pendientes} cheque(s) pendientes`)?.classList.toggle('nav__badge--alerta', vencidos > 0);
  }
  if (a.cuentas) {
    poner('cuentas', a.cuentas.clientes_con_deuda, `${a.cuentas.clientes_con_deuda} cliente(s) deben ${plata(a.cuentas.a_cobrar)}`);
  }
  if (a.facturas !== undefined) {
    const badge = poner('facturas', a.facturas, a.facturas ? `${a.facturas} comprobante(s) esperando respuesta de ARCA` : '');
    if (badge) {
      badge.style.display = a.facturas ? '' : 'none';
      badge.classList.toggle('nav__badge--alerta', a.facturas > 0);
    }
  }
  if (a.carga) avisoDeCarga(a.carga.falta, a.carga.cargados);
}

/** Lo que falta del catálogo inicial. Cuando no falta nada, el paso deja de pedir atención. */
function avisoDeCarga(falta, cargados) {
  const badge = $('#badge-carga');
  if (!badge) return;
  badge.textContent = falta;
  badge.classList.toggle('nav__badge--alerta', falta > 0 && cargados === 0);
  badge.closest('.nav__item')?.classList.toggle('nav__item--hecho', falta === 0);
}

// ---- Panel ----

function vistaPanel() {
  const r = estado.resumen;
  const alertas = (r.sin_stock || 0) + (r.criticos || 0);

  const hoy = r.ventas_hoy;
  const totalValorizado = (r.por_local || []).reduce((s, l) => s + Math.max(0, Number(l.valorizado) || 0), 0);

  // Primero lo que pide hacer algo (vender, reponer, cobrar); al final lo que es solo un dato.
  return `
    <div class="kpis">
      ${hoy ? `
      <button class="kpi kpi--boton kpi--destacado" onclick="ir('balance')">
        <div class="kpi__rotulo">Vendido hoy</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(hoy.total)}</div>
        <div class="kpi__nota">${hoy.cantidad ? `${nf(hoy.cantidad, 0)} venta${hoy.cantidad === 1 ? '' : 's'}. Tocá para ver el balance` : 'Todavía no hay ventas hoy'}</div>
      </button>` : ''}
      <button class="kpi kpi--boton ${alertas ? 'kpi--alerta' : 'kpi--ok'}" onclick="ir('reposicion')">
        <div class="kpi__rotulo">Bajo mínimo</div>
        <div class="kpi__valor">${nf(alertas, 0)}</div>
        <div class="kpi__nota">${nf(r.sin_stock, 0)} sin stock y ${nf(r.criticos, 0)} en crítico</div>
      </button>
      <button class="kpi kpi--boton ${r.a_reponer ? 'kpi--atencion' : 'kpi--ok'}" onclick="ir('reposicion')">
        <div class="kpi__rotulo">A reponer</div>
        <div class="kpi__valor">${nf(r.a_reponer, 0)}</div>
        <div class="kpi__nota">llegaron al punto de reposición</div>
      </button>
      ${estado.cuentas ? `
      <button class="kpi kpi--boton ${estado.cuentas.a_cobrar ? 'kpi--atencion' : 'kpi--ok'}" onclick="ir('cuentas')">
        <div class="kpi__rotulo">Te deben en cuenta corriente</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(estado.cuentas.a_cobrar)}</div>
        <div class="kpi__nota">${estado.cuentas.clientes_con_deuda
          ? `${nf(estado.cuentas.clientes_con_deuda, 0)} cliente${estado.cuentas.clientes_con_deuda === 1 ? '' : 's'}. Tocá para ver quiénes`
          : 'Tocá para cargar las cuentas'}</div>
      </button>` : ''}
      ${puede('admin') ? `
      <div class="kpi">
        <div class="kpi__rotulo">Inventario valorizado</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(r.valorizado)}</div>
        <div class="kpi__nota">a último costo de compra, en ${nf(r.total, 0)} artículo${r.total === 1 ? '' : 's'} ${esConsolidado() ? 'del maestro' : 'de este local'}</div>
      </div>` : ''}
    </div>

    ${r.por_local && r.por_local.length > 1 ? `
    <div class="panel">
      <div class="panel__cab"><h2>Por local</h2></div>
      <div class="tabla-wrap"><table class="tabla">
        <thead><tr><th>Local</th><th class="num">Artículos</th><th class="num">Bajo mínimo</th>${puede('admin') ? '<th class="num">Valorizado</th>' : ''}<th></th></tr></thead>
        <tbody>${r.por_local.map((l) => `
          <tr>
            <td class="principal">${esc(l.nombre)}</td>
            <td class="num">${nf(l.articulos, 0)}</td>
            <td class="num" style="font-weight:700;color:${l.bajo_minimo ? 'var(--rojo)' : 'var(--verde)'}">${nf(l.bajo_minimo, 0)}</td>
            ${puede('admin') ? `<td class="num"><div class="proporcion" title="Parte del inventario total">
              <span>${plataEntera(l.valorizado)}</span>
              <span class="proporcion__riel" aria-hidden="true"><span style="--w:${(totalValorizado ? Math.max(0, l.valorizado) / totalValorizado * 100 : 0).toFixed(1)}%"></span></span>
            </div></td>` : ''}
            <td><div class="acciones-celda">
              <button class="btn btn--fantasma btn--chico" onclick="verLocal(${l.id})">Ver este local</button>
            </div></td>
          </tr>`).join('')}
        </tbody></table></div>
    </div>` : ''}

    <div class="panel">
      <div class="panel__cab">
        <h2>Hay que reponer</h2>
        <span class="contador">${nf(r.reponer_total, 0)} artículo${r.reponer_total === 1 ? '' : 's'}</span>
        <div class="derecha">
          <button class="btn btn--fantasma btn--chico" onclick="ir('reposicion')">Ver todo</button>
        </div>
      </div>
      ${r.reponer.length ? tablaReposicion(r.reponer)
        : vacio('Todo el stock está por encima del mínimo', 'Cuando un artículo baje del mínimo va a aparecer acá.')}
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>Últimos movimientos</h2></div>
      ${r.ultimos.length ? tablaMovimientos(r.ultimos)
        : vacio('Todavía no se registraron movimientos', 'Cada entrada, salida o ajuste va a quedar registrado acá.')}
    </div>
  `;
}

function verLocal(id) {
  $('#selector-deposito').value = String(id);
  cambiarDeposito(id);
}

function vacio(titulo, detalle) {
  return `<div class="vacio">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
    <p>${esc(titulo)}</p><small>${esc(detalle)}</small></div>`;
}

// ---- Productos ----

function vistaProductos() {
  const cats = estado.catalogos.categorias;
  return `
    <div class="filtros">
      <div class="buscador">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="text" id="f-q" placeholder="Buscar por nombre, SKU, marca o código de barras…" value="${esc(estado.filtros.q)}">
      </div>
      <select id="f-categoria">
        <option value="">Todas las categorías</option>
        ${cats.map((c) => `<option value="${esc(c)}" ${estado.filtros.categoria === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select>
      <select id="f-estado">
        <option value="">Cualquier estado</option>
        <option value="sin_stock" ${estado.filtros.estado === 'sin_stock' ? 'selected' : ''}>Sin stock</option>
        <option value="critico"   ${estado.filtros.estado === 'critico' ? 'selected' : ''}>Crítico</option>
        <option value="reponer"   ${estado.filtros.estado === 'reponer' ? 'selected' : ''}>A reponer</option>
        <option value="ok"        ${estado.filtros.estado === 'ok' ? 'selected' : ''}>OK</option>
        ${puede('stock_admin') ? `<option value="inactivo" ${estado.filtros.estado === 'inactivo' ? 'selected' : ''}>Dados de baja</option>` : ''}
      </select>
    </div>

    ${esConsolidado() ? `<div class="aviso aviso--info">
      <span>Estás viendo el <strong>stock sumado de todos los locales</strong>. Para cargar movimientos o ver dónde está
      físicamente la mercadería, elegí un local arriba a la derecha.</span>
    </div>` : ''}

    <div class="panel">
      <div class="panel__cab">
        <h2>Maestro de productos</h2>
        <span class="contador">${estado.productos.total} resultado${estado.productos.total === 1 ? '' : 's'}</span>
      </div>
      ${estado.productos.length ? tablaProductos(estado.productos)
        : vacio('No hay productos que coincidan', 'Probá con otro texto o cargá un artículo nuevo.')}
    </div>
  `;
}

/**
 * Una tabla larga dibujada de a tandas: la primera enseguida, y las demas a
 * medida que se baja. Miles de filas juntas dejaban la pantalla dura en cada letra.
 * Si la lista vino por la mitad (ver listaLarga), tambien pide lo que falta.
 */
const TANDA = 60;             // unas cinco pantallas: alcanza y la primera se dibuja enseguida
const TANDA_MAXIMA = 240;     // las que siguen, cada vez mas grandes: agregar filas acomoda la tabla entera
const tandas = new Map();     // marca puesta en la tabla -> lo que falta dibujar
let ultimaTanda = 0;

function filasPorTandas(lista, fila) {
  const primeras = lista.slice(0, TANDA).map(fila).join('');
  if (lista.length <= TANDA && !(lista.total > lista.length)) return primeras;
  // Si una pantalla se abandono antes de dibujarse, su lista no queda guardada para siempre
  if (tandas.size > 5) tandas.delete(tandas.keys().next().value);
  tandas.set(String(++ultimaTanda), { lista, fila, van: TANDA });
  return `${primeras}<template data-tanda="${ultimaTanda}"></template>`;
}

/** Se llama con las tablas ya en la pantalla: agrega la tanda que sigue cuando se esta por llegar al final. */
function seguirTandas(raiz) {
  for (const marca of $$('template[data-tanda]', raiz)) {
    const t = tandas.get(marca.dataset.tanda);
    tandas.delete(marca.dataset.tanda);
    const cuerpo = marca.parentNode;
    marca.remove();
    if (!t) continue;
    let cuantas = TANDA;
    let pedido = null;            // lo que falta, pedido por adelantado
    const vigia = new IntersectionObserver(async (vistos) => {
      if (!vistos.some((v) => v.isIntersecting)) return;
      vigia.disconnect();
      const { lista } = t;
      if (t.van >= lista.length) {
        let mas;
        try { mas = await (pedido || lista.traerMas()); } catch (e) {
          pedido = null;
          toast(e.message, 'error');
          // Se vuelve a intentar en un rato, si la tabla sigue a la vista
          return setTimeout(() => { if (cuerpo.isConnected) vigia.observe(cuerpo.lastElementChild); }, 5000);
        }
        pedido = null;
        if (!mas.length || !cuerpo.isConnected) return;
        lista.push(...mas);
      }
      cuantas = Math.min(cuantas * 2, TANDA_MAXIMA);
      const estas = lista.slice(t.van, t.van + cuantas);
      cuerpo.insertAdjacentHTML('beforeend', estas.map(t.fila).join(''));
      t.van += estas.length;
      const faltaPedir = lista.total > lista.length;
      if (t.van < lista.length || faltaPedir) vigia.observe(cuerpo.lastElementChild);
      if (t.van >= lista.length && faltaPedir) {
        pedido = lista.traerMas();
        pedido.catch(() => {});   // si falla, se avisa recien cuando haga falta
      }
    }, { rootMargin: '1200px' });
    vigia.observe(cuerpo.lastElementChild);
  }
}

function tablaProductos(lista) {
  const consolidado = esConsolidado();
  return `<div class="tabla-wrap"><table class="tabla">
    <thead><tr>
      <th>Producto</th><th>Categoría</th>
      <th>${consolidado ? 'Locales bajo mín.' : 'Ubicación'}</th>
      <th class="num">Stock</th><th class="num">Mínimo</th>
      <th>Estado</th>${puede('admin') ? '<th class="num">Costo</th>' : ''}<th></th>
    </tr></thead>
    <tbody>${filasPorTandas(lista, (p) => `
      <tr>
        <td>
          <div class="principal">${esc(p.nombre)}</div>
          <div class="secundario"><span class="sku">${esc(p.sku)}</span>${p.marca ? ' · ' + esc(p.marca) : ''}${p.presentacion ? ' · ' + esc(p.presentacion) : ''}</div>
        </td>
        <td>${esc(p.categoria || '—')}</td>
        <td>${consolidado
          ? (p.locales_bajo_minimo
              ? `<span class="tag tag--critico">${p.locales_bajo_minimo} de ${estado.catalogos.depositos.length}</span>`
              : '<span style="color:var(--gris-500)">—</span>')
          : ubicacion(p)}</td>
        <td class="num"><strong>${nf(p.stock_actual)}</strong> <span style="color:var(--gris-500)">${esc(abrevUnidad(p.unidad))}</span></td>
        <td class="num" style="color:var(--gris-500)">${nf(p.stock_minimo)}</td>
        <td>${tagEstado(p.estado_stock)}</td>
        ${puede('admin') ? `<td class="num">${plata(p.ultimo_costo)}</td>` : ''}
        <td><div class="acciones-celda">
          ${!p.activo ? `<button class="btn btn--primario btn--chico" onclick="reactivarProducto(${p.producto_id})">Volver a activar</button>`
            : consolidado ? '' : `<button class="btn btn--fantasma btn--chico" onclick="abrirMovimiento(${p.producto_id})">Movimiento</button>`}
          <button class="btn btn--fantasma btn--chico" onclick="abrirProducto(${p.producto_id})">Ficha</button>
        </div></td>
      </tr>`)}
    </tbody></table></div>`;
}

function conectarFiltros() {
  let t;
  $('#f-q').addEventListener('input', (e) => {
    clearTimeout(t);
    estado.filtros.q = e.target.value;
    t = setTimeout(async () => {
      const turno = turnoRender;
      if (estado.vista !== 'productos') return;
      try { await cargarProductos(); } catch (e) { return toast(e.message, 'error'); }
      if (turno !== turnoRender) return;   // mientras buscaba se paso a otra pantalla
      const panel = $$('.panel').pop();
      const cab = $('.contador', panel);
      $('.tabla-wrap, .vacio', panel)?.remove();
      panel.insertAdjacentHTML('beforeend', estado.productos.length
        ? tablaProductos(estado.productos)
        : vacio('No hay productos que coincidan', 'Probá con otro texto o cargá un artículo nuevo.'));
      seguirTandas(panel);
      cab.textContent = `${estado.productos.total} resultado${estado.productos.total === 1 ? '' : 's'}`;
    }, 220);
  });
  $('#f-categoria').addEventListener('change', (e) => { estado.filtros.categoria = e.target.value; render(); });
  $('#f-estado').addEventListener('change', (e) => { estado.filtros.estado = e.target.value; render(); });
}

// ---- Movimientos ----

async function vistaMovimientos() {
  const movs = await api('/movimientos?limite=200&deposito=' + estado.deposito);
  return `<div class="panel">
    <div class="panel__cab">
      <h2>Kardex de movimientos</h2>
      <span class="contador">últimos ${movs.length}</span>
    </div>
    ${movs.length ? tablaMovimientos(movs, true)
      : vacio('Todavía no hay movimientos', 'Registrá una entrada, una salida o un ajuste de inventario.')}
  </div>`;
}

const ROTULO_MOTIVO = {
  compra: 'Compra', devolucion_cliente: 'Devolución cliente', transferencia_entrada: 'Transferencia ← entra',
  sobrante_inventario: 'Sobrante inventario', venta: 'Venta', pedido: 'Pedido', transferencia_salida: 'Transferencia → sale',
  consumo_interno: 'Consumo interno', devolucion_proveedor: 'Devolución proveedor', rotura: 'Rotura',
  merma: 'Merma', perdida: 'Pérdida', muestra: 'Muestra', inventario: 'Recuento inventario',
  correccion_carga: 'Corrección de carga',
};

function tablaMovimientos(movs, completo = false) {
  return `<div class="tabla-wrap"><table class="tabla">
    <thead><tr>
      <th>Fecha</th><th>Producto</th><th>Local</th><th>Tipo</th><th>Motivo</th>
      <th class="num">Cantidad</th>${completo ? '<th class="num">Stock después</th><th>Documento</th><th>Responsable</th>' : ''}
    </tr></thead>
    <tbody>${filasPorTandas(movs, (m) => `
      <tr>
        <td style="white-space:nowrap;color:var(--gris-700)">${esc(String(m.fecha).slice(0, 16))}</td>
        <td><div class="principal">${esc(m.producto_nombre)}</div><div class="secundario sku">${esc(m.sku)}</div></td>
        <td style="white-space:nowrap">${esc(m.deposito_nombre || '—')}</td>
        <td><span class="tag tag--${esc(m.tipo)}">${esc(m.tipo)}</span></td>
        <td>${esc(ROTULO_MOTIVO[m.motivo] || m.motivo)}</td>
        <td class="num" style="font-weight:700;color:${m.cantidad >= 0 ? 'var(--verde)' : 'var(--rojo)'}">
          ${m.cantidad >= 0 ? '+' : ''}${nf(m.cantidad)} <span style="color:var(--gris-500);font-weight:400">${esc(abrevUnidad(m.unidad))}</span>
        </td>
        ${completo ? `<td class="num">${nf(m.stock_posterior)}</td>
          <td>${esc(m.documento || '—')}</td>
          <td>${esc(m.responsable || '—')}</td>` : ''}
      </tr>`)}
    </tbody></table></div>`;
}

// ---- Reposición ----

async function vistaReposicion() {
  const lista = await api('/reposicion?deposito=' + estado.deposito);
  return `<div class="panel">
    <div class="panel__cab">
      <h2>Lista de reposición</h2>
      <span class="contador">${lista.length} artículo${lista.length === 1 ? '' : 's'} · ${esc(nombreDeposito(estado.deposito))}</span>
    </div>
    ${lista.length ? tablaReposicion(lista, true)
      : vacio('No hay nada que reponer', 'Todos los artículos están por encima del stock mínimo.')}
  </div>`;
}

function tablaReposicion(lista, completo = false) {
  const consolidado = esConsolidado();
  return `<div class="tabla-wrap"><table class="tabla">
    <thead><tr>
      <th>Producto</th>${consolidado ? '' : '<th>Local</th>'}<th>Estado</th>
      <th class="num">Stock</th><th class="num">Mínimo</th>
      <th class="num">Sugerido a comprar</th>${completo ? '<th>Proveedor habitual</th>' : ''}<th></th>
    </tr></thead>
    <tbody>${filasPorTandas(lista, (p) => {
      const objetivo = p.stock_maximo ?? (p.stock_minimo ? p.stock_minimo * 2 : 0);
      const sugerido = Math.max(0, objetivo - Number(p.stock_actual));
      return `<tr>
        <td><div class="principal">${esc(p.nombre)}</div><div class="secundario"><span class="sku">${esc(p.sku)}</span>${p.marca ? ' · ' + esc(p.marca) : ''}</div></td>
        ${consolidado ? '' : `<td style="white-space:nowrap">${esc(p.deposito_nombre || '—')}</td>`}
        <td>${tagEstado(p.estado_stock)}</td>
        <td class="num"><strong>${nf(p.stock_actual)}</strong> <span style="color:var(--gris-500)">${esc(abrevUnidad(p.unidad))}</span></td>
        <td class="num" style="color:var(--gris-500)">${nf(p.stock_minimo)}</td>
        <td class="num" style="font-weight:700;color:var(--naranja-oscuro)">${sugerido > 0 ? nf(sugerido) + ' ' + esc(abrevUnidad(p.unidad)) : '—'}</td>
        ${completo ? `<td>${esc(p.proveedor_habitual || '—')}</td>` : ''}
        <td><div class="acciones-celda">
          ${consolidado ? `<button class="btn btn--fantasma btn--chico" onclick="abrirProducto(${p.producto_id})">Ficha</button>`
            : `<button class="btn btn--fantasma btn--chico" onclick="abrirMovimiento(${p.producto_id}, 'entrada')">Ingresar</button>`}
        </div></td>
      </tr>`;
    })}
    </tbody></table></div>`;
}

// ---------------- modales ----------------

/** Cierra la ventana sin preguntar: para despues de guardar y para "Cancelar". */
function cerrarModal() { $('#modales').innerHTML = ''; modalUI.tocado = false; }

/** Se escribio algo en la ventana abierta desde que se abrio? */
const modalUI = { tocado: false, apretoFondo: false };
const hayModal = () => $('#modales').children.length > 0;

/**
 * Cerrar con Escape o tocando afuera es facil de hacer sin querer: si hay algo
 * cargado se pregunta antes. La venta tiene su propia pregunta (cerrarEditor).
 */
function pedirCerrarModal() {
  if (!hayModal()) return;
  if ($('#ed-buscar')) return cerrarEditor();
  if (modalUI.tocado && !confirm('Hay datos cargados sin guardar. ¿Cerrar igual?')) return;
  cerrarModal();
}

function cerrarMenuMas() { $('#menu-mas-lista')?.classList.remove('abierto'); }

function montarModal(html) {
  // Tiene que empezar y terminar afuera: seleccionar un texto y soltar el mouse
  // sobre el fondo no es querer cerrar
  $('#modales').innerHTML = `<div class="modal-fondo" onmousedown="modalUI.apretoFondo = event.target === this"
    onclick="if(event.target===this && modalUI.apretoFondo)pedirCerrarModal()">${html}</div>`;
  seguirTandas($('#modales'));
  modalUI.tocado = false;
}

function datosFormulario(sel) {
  const fd = new FormData($(sel));
  const o = {};
  for (const [k, v] of fd.entries()) o[k] = v;
  return o;
}

function errorEnModal(mensaje) {
  const lugar = $('#form-error');
  lugar.innerHTML = `<div class="aviso aviso--error">${esc(mensaje)}</div>`;
  // La ficha de Carga rápida no está en una ventana: se sube la página hasta el aviso
  if (!hayModal()) return lugar.scrollIntoView({ block: 'center' });
  $('.modal__cuerpo').scrollTop = 0;
  $('.modal-fondo').scrollTop = 0;
}

// ---- Ficha / alta / edición de producto ----

async function abrirProducto(id = null) {
  let p = {
    sku: '', codigo_barras: '', nombre: '', descripcion: '', marca: '', categoria: '', subcategoria: '',
    unidad: 'un', presentacion: '', unidades_por_bulto: 1, proveedor_habitual: '', codigo_proveedor: '',
    ultimo_costo: '', precio_venta: '', observaciones: '',
  };
  let porDeposito = [];
  let sLocal = { stock_minimo: 0, punto_reposicion: '', stock_maximo: '', sector: '', pasillo: '', estante: '' };

  if (id) {
    const r = await api('/productos/' + id);
    p = r.producto;
    porDeposito = r.stock;
    sLocal = porDeposito.find((x) => x.deposito_id === Number(estado.deposito)) || sLocal;
  }

  const u = estado.catalogos.unidades;
  const cats = estado.catalogos.categorias;
  const val = (k) => esc(p[k] ?? '');
  const valS = (k) => esc(sLocal[k] ?? '');
  const consolidado = esConsolidado();

  montarModal(`
    <div class="modal" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>${id ? 'Ficha del producto' : 'Nuevo producto'}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-producto" class="modal__cuerpo">
        <div id="form-error"></div>

        ${id && porDeposito.length ? `
        <div class="grupo-campos">
          <div class="grupo-titulo">Stock en cada local</div>
          <table class="tabla tabla--encajada">
            <thead><tr><th>Local</th><th class="num">Stock</th><th class="num">Mínimo</th><th>Ubicación</th><th>Estado</th></tr></thead>
            <tbody>${porDeposito.map((s) => `
              <tr>
                <td class="principal">${esc(s.deposito_nombre)}</td>
                <td class="num"><strong>${nf(s.stock_actual)}</strong> ${esc(abrevUnidad(p.unidad))}</td>
                <td class="num" style="color:var(--gris-500)">${nf(s.stock_minimo)}</td>
                <td>${ubicacion(s)}</td>
                <td>${tagEstado(s.estado_stock)}</td>
              </tr>`).join('')}
              <tr style="background:var(--gris-100)">
                <td class="principal">Total</td>
                <td class="num"><strong>${nf(porDeposito.reduce((a, s) => a + Number(s.stock_actual), 0))}</strong> ${esc(abrevUnidad(p.unidad))}</td>
                <td colspan="3"></td>
              </tr>
            </tbody>
          </table>
          <div class="aviso aviso--info" style="margin-top:14px">
            <span>El stock no se edita acá: se cambia registrando un movimiento o una transferencia,
            así queda trazado quién, cuándo y por qué.</span>
          </div>
        </div>` : ''}

        <div class="grupo-campos">
          <div class="grupo-titulo">Identificación · igual en todos los locales</div>
          <div class="campos">
            <div class="campo campo--ancho">
              <label>Nombre del producto <span class="obligatorio">*</span></label>
              <input type="text" name="nombre" value="${val('nombre')}" required placeholder="Ej: Cemento Loma Negra 50 kg">
              <span class="ayuda">Poné siempre marca y presentación: “Cemento Loma Negra 50 kg” no es lo mismo que “Cemento Holcim 50 kg”.</span>
            </div>
            <div class="campo">
              <label>SKU / código interno</label>
              <input type="text" name="sku" value="${val('sku')}" placeholder="Se genera solo si lo dejás vacío">
            </div>
            <div class="campo"><label>Código de barras</label><input type="text" name="codigo_barras" value="${val('codigo_barras')}" autocomplete="off" inputmode="numeric" placeholder="Hacé clic acá y pasá el lector">
              <span class="ayuda">Con el código cargado, en la venta alcanza con pasar el lector.</span></div>
            <div class="campo"><label>Marca</label><input type="text" name="marca" value="${val('marca')}"></div>
            <div class="campo">
              <label>Categoría</label>
              <input type="text" name="categoria" list="lista-cat" value="${val('categoria')}">
              <datalist id="lista-cat">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
            </div>
            <div class="campo"><label>Subcategoría</label><input type="text" name="subcategoria" value="${val('subcategoria')}"></div>
          </div>
        </div>

        <div class="grupo-campos">
          <div class="grupo-titulo">Unidad y presentación</div>
          <div class="campos">
            <div class="campo">
              <label>Unidad de stock <span class="obligatorio">*</span></label>
              <select name="unidad" required>
                ${u.map((x) => `<option value="${esc(x.codigo)}" ${p.unidad === x.codigo ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}
              </select>
              <span class="ayuda">Todo el stock se guarda en esta unidad.</span>
            </div>
            <div class="campo"><label>Presentación</label><input type="text" name="presentacion" value="${val('presentacion')}" placeholder="Caja x 12 / Bolsa 50 kg"></div>
            <div class="campo">
              <label>Unidades por bulto</label>
              <input type="number" name="unidades_por_bulto" step="0.0001" min="0.0001" value="${val('unidades_por_bulto') || 1}">
              <span class="ayuda">Si una caja trae 12, poné 12: cargar 1 caja va a sumar 12.</span>
            </div>
          </div>
        </div>

        ${consolidado ? `<div class="aviso aviso--info">
          <span>Los <strong>mínimos y la ubicación son de cada local</strong>. Elegí un local arriba
          para poder cargarlos.</span>
        </div>` : `
        <div class="grupo-campos">
          <div class="grupo-titulo">Niveles y ubicación · solo en ${esc(nombreDeposito(estado.deposito))}</div>
          <div class="campos">
            <div class="campo"><label>Stock mínimo</label><input type="number" name="stock_minimo" step="0.01" min="0" value="${valS('stock_minimo') || 0}"></div>
            <div class="campo"><label>Punto de reposición</label><input type="number" name="punto_reposicion" step="0.01" min="0" value="${valS('punto_reposicion')}"></div>
            <div class="campo"><label>Stock máximo</label><input type="number" name="stock_maximo" step="0.01" min="0" value="${valS('stock_maximo')}"></div>
            <div class="campo"><label>Sector</label><input type="text" name="sector" value="${valS('sector')}" placeholder="Galpón 1"></div>
            <div class="campo"><label>Pasillo</label><input type="text" name="pasillo" value="${valS('pasillo')}" placeholder="B"></div>
            <div class="campo"><label>Estante</label><input type="text" name="estante" value="${valS('estante')}" placeholder="3"></div>
            ${id ? '' : `<div class="campo campo--ancho">
              <label>Stock inicial contado en ${esc(nombreDeposito(estado.deposito))}</label>
              <input type="number" name="stock_inicial" step="0.01" min="0" value="0">
              <span class="ayuda">Se registra como recuento de inventario en el kardex.</span>
            </div>`}
          </div>
        </div>`}

        <div class="grupo-campos">
          <div class="grupo-titulo">Compra y venta · igual en todos los locales</div>
          <div class="campos">
            <div class="campo"><label>Proveedor habitual</label><input type="text" name="proveedor_habitual" list="lista-prov" value="${val('proveedor_habitual')}">
              <datalist id="lista-prov">${estado.catalogos.proveedores.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
            <div class="campo"><label>Código del proveedor</label><input type="text" name="codigo_proveedor" value="${val('codigo_proveedor')}">
              <span class="ayuda">Como figura en sus remitos.</span></div>
            ${puede('admin') || !p.id ? `<div class="campo"><label>Último costo (sin IVA)</label><input type="number" name="ultimo_costo" step="0.01" min="0" value="${val('ultimo_costo')}"></div>` : ''}
            <div class="campo"><label>Precio de venta (con IVA)</label><input type="number" name="precio_venta" step="0.01" min="0" value="${val('precio_venta')}"></div>
            <div class="campo"><label>IVA</label><select name="alicuota_iva">
              ${[21, 10.5, 27, 0].map((a) => `<option value="${a}" ${Number(p.alicuota_iva ?? 21) === a ? 'selected' : ''}>${String(a).replace('.', ',')} %</option>`).join('')}
            </select><span class="ayuda">Para la factura: casi todo es 21 %; hierro y algunos materiales, 10,5 %.</span></div>
            <div class="campo campo--ancho"><label>Observaciones</label><input type="text" name="observaciones" value="${val('observaciones')}"></div>
          </div>
        </div>
      </form>
      <div class="modal__pie">
        ${!id ? '' : p.activo
          ? `<button class="btn btn--peligro" onclick="darDeBaja(${id})" style="margin-right:auto">Dar de baja</button>`
          : `<button class="btn btn--fantasma" onclick="reactivarProducto(${id})" style="margin-right:auto">Volver a activar</button>`}
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarProducto(${id})">${id ? 'Guardar cambios' : 'Crear producto'}</button>
      </div>
    </div>
  `);
}

async function guardarProducto(id) {
  const datos = { ...datosFormulario('#form-producto'), deposito_id: estado.deposito };
  if (!datos.nombre?.trim()) return errorEnModal('El nombre del producto es obligatorio');
  try {
    if (id) await api('/productos/' + id, { method: 'PUT', body: JSON.stringify(datos) });
    else await api('/productos', { method: 'POST', body: JSON.stringify(datos) });
    cerrarModal();
    toast(id ? 'Producto actualizado' : 'Producto creado');
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

async function darDeBaja(id) {
  const nombre = $('#form-producto [name=nombre]')?.value || 'este producto';
  if (!confirm(`¿Dar de baja "${nombre}"?\n\nDeja de aparecer en las ventas y en las listas. No se borra: lo podés volver a activar desde Productos, eligiendo "Dados de baja".`)) return;
  try {
    await api('/productos/' + id, { method: 'DELETE' });
    cerrarModal();
    toast('Producto dado de baja');
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

async function reactivarProducto(id) {
  try {
    await api(`/productos/${id}/reactivar`, { method: 'POST', body: '{}' });
    cerrarModal();
    toast('Producto activado de nuevo');
    await render();
  } catch (e) {
    if ($('#form-error')) errorEnModal(e.message);
    else toast(e.message, 'error');
  }
}

// ---- Registrar movimiento ----

async function abrirMovimiento(productoId = null, tipoInicial = 'entrada') {
  if (esConsolidado()) {
    return toast('Elegí primero en qué local se hace el movimiento', 'error');
  }
  // La lista entera y del local elegido: la de la pantalla Productos puede estar filtrada
  let prods;
  try { prods = await traerCatalogo(estado.deposito); } catch (e) { return toast(e.message, 'error'); }
  const motivos = estado.catalogos.motivos;
  const local = nombreDeposito(estado.deposito);

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Registrar movimiento <span class="chip-local">${esc(local)}</span></h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-movimiento" class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="campos">
          ${campoProducto('mov-stock-actual')}
          <div class="campo">
            <label>Tipo <span class="obligatorio">*</span></label>
            <select name="tipo" id="mov-tipo" required>
              <option value="entrada" ${tipoInicial === 'entrada' ? 'selected' : ''}>Entrada</option>
              <option value="salida"  ${tipoInicial === 'salida' ? 'selected' : ''}>Salida</option>
              <option value="ajuste"  ${tipoInicial === 'ajuste' ? 'selected' : ''}>Ajuste de inventario</option>
            </select>
          </div>
          <div class="campo">
            <label>Motivo <span class="obligatorio">*</span></label>
            <select name="motivo" id="mov-motivo" required></select>
          </div>
          <div class="campo">
            <label id="mov-rotulo-cantidad">Cantidad <span class="obligatorio">*</span></label>
            <input type="number" name="cantidad" step="0.01" min="0" required>
          </div>
          <div class="campo">
            <label>Expresada en</label>
            <select name="ingresada_en" id="mov-unidad">
              <option value="unidad">Unidad de stock</option>
              <option value="bulto">Bultos</option>
            </select>
            <span class="ayuda" id="mov-conversion"></span>
          </div>
          <div class="campo"><label>Documento (remito / factura)</label><input type="text" name="documento" placeholder="R-0001-00012345"></div>
          <div class="campo"><label>Proveedor / cliente</label><input type="text" name="proveedor"></div>
          <div class="campo"><label>Responsable</label><input type="text" name="responsable" placeholder="Quién lo recibió o despachó"></div>
          <div class="campo"><label>Costo unitario</label><input type="number" name="costo_unitario" step="0.01" min="0"></div>
          <div class="campo campo--ancho"><label>Observaciones</label><input type="text" name="observaciones"></div>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarMovimiento()">Registrar</button>
      </div>
    </div>
  `);

  const refrescarMotivos = () => {
    const tipo = $('#mov-tipo').value;
    $('#mov-motivo').innerHTML = (motivos[tipo] || [])
      .map((m) => `<option value="${esc(m.codigo)}">${esc(m.nombre)}</option>`).join('');
    $('#mov-rotulo-cantidad').innerHTML = tipo === 'ajuste'
      ? 'Cantidad contada en el depósito <span class="obligatorio">*</span>'
      : 'Cantidad <span class="obligatorio">*</span>';
  };

  const refrescarProducto = (p) => {
    if (!p) { $('#mov-stock-actual').textContent = ''; $('#mov-conversion').textContent = ''; return; }
    $('#mov-stock-actual').textContent =
      `En ${local}: ${nf(p.stock_actual)} ${abrevUnidad(p.unidad)}` +
      (p.sector || p.pasillo ? ` · Ubicación: ${[p.sector, p.pasillo, p.estante].filter(Boolean).join(' · ')}` : '');
    $('#mov-conversion').textContent = Number(p.unidades_por_bulto) > 1
      ? `1 bulto = ${nf(p.unidades_por_bulto)} ${abrevUnidad(p.unidad)}`
      : 'Este producto no tiene bulto cargado';
  };

  $('#mov-tipo').addEventListener('change', refrescarMotivos);
  refrescarMotivos();
  conectarCampoProducto(prods, { elegido: productoId, alCambiar: refrescarProducto });
}

async function guardarMovimiento() {
  const datos = { ...datosFormulario('#form-movimiento'), deposito_id: estado.deposito };
  if (!datos.producto_id) return errorEnModal('Elegí el producto');
  if (!datos.cantidad) return errorEnModal('Cargá la cantidad');
  try {
    const r = await api('/movimientos', { method: 'POST', body: JSON.stringify(datos) });
    cerrarModal();
    toast(`${r.producto} en ${r.deposito}: ${nf(r.stock_anterior)} → ${nf(r.stock_posterior)} ${abrevUnidad(r.unidad)}`);
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

// ---- Transferencia entre locales ----

async function abrirTransferencia() {
  // Para transferir hace falta la lista completa de productos, sin filtrar por local
  let todos;
  try { todos = await traerCatalogo(0); } catch (e) { return toast(e.message, 'error'); }
  const deps = estado.catalogos.depositos;
  const origenPorDefecto = esConsolidado() ? deps[0].id : Number(estado.deposito);
  const destinoPorDefecto = (deps.find((d) => d.id !== origenPorDefecto) || deps[0]).id;

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Transferir entre locales</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-transferencia" class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="aviso aviso--info">
          <span>Se descuenta de un local y se suma en el otro en una sola operación.
          Si no hay stock suficiente en el origen, no se registra nada.</span>
        </div>
        <div class="campos">
          ${campoProducto('tr-stock')}
          <div class="campo">
            <label>Sale de <span class="obligatorio">*</span></label>
            <select name="deposito_origen" id="tr-origen" required>
              ${deps.map((d) => `<option value="${d.id}" ${d.id === origenPorDefecto ? 'selected' : ''}>${esc(d.nombre)}</option>`).join('')}
            </select>
          </div>
          <div class="campo">
            <label>Entra en <span class="obligatorio">*</span></label>
            <select name="deposito_destino" id="tr-destino" required>
              ${deps.map((d) => `<option value="${d.id}" ${d.id === destinoPorDefecto ? 'selected' : ''}>${esc(d.nombre)}</option>`).join('')}
            </select>
          </div>
          <div class="campo">
            <label>Cantidad <span class="obligatorio">*</span></label>
            <input type="number" name="cantidad" step="0.01" min="0" required>
          </div>
          <div class="campo">
            <label>Expresada en</label>
            <select name="ingresada_en">
              <option value="unidad">Unidad de stock</option>
              <option value="bulto">Bultos</option>
            </select>
            <span class="ayuda" id="tr-conversion"></span>
          </div>
          <div class="campo"><label>Remito interno</label><input type="text" name="documento" placeholder="Se genera solo si lo dejás vacío"></div>
          <div class="campo"><label>Responsable</label><input type="text" name="responsable" placeholder="Quién la llevó"></div>
          <div class="campo campo--ancho"><label>Observaciones</label><input type="text" name="observaciones"></div>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarTransferencia()">Transferir</button>
      </div>
    </div>
  `);

  const refrescar = async (p) => {
    const vale = esElUltimo('transferencia');
    $('#tr-stock').textContent = $('#tr-conversion').textContent = '';
    if (!p) return;
    let r;
    try { r = await api('/productos/' + p.producto_id); } catch (e) { return errorEnModal(e.message); }
    if (!vale() || !$('#tr-stock')) return;     // ya se eligió otro, o se cerró la ventana
    $('#tr-stock').textContent = r.stock
      .map((s) => `${s.deposito_nombre}: ${nf(s.stock_actual)} ${abrevUnidad(r.producto.unidad)}`)
      .join('  ·  ');
    $('#tr-conversion').textContent = Number(r.producto.unidades_por_bulto) > 1
      ? `1 bulto = ${nf(r.producto.unidades_por_bulto)} ${abrevUnidad(r.producto.unidad)}`
      : 'Este producto no tiene bulto cargado';
  };
  conectarCampoProducto(todos, { alCambiar: refrescar });
}

async function guardarTransferencia() {
  const datos = datosFormulario('#form-transferencia');
  if (!datos.producto_id) return errorEnModal('Elegí el producto');
  if (!datos.cantidad) return errorEnModal('Cargá la cantidad');
  if (datos.deposito_origen === datos.deposito_destino) {
    return errorEnModal('El origen y el destino no pueden ser el mismo local');
  }
  try {
    const r = await api('/transferencias', { method: 'POST', body: JSON.stringify(datos) });
    cerrarModal();
    toast(`${r.transferencia_id}: ${r.salida.deposito} ${nf(r.salida.stock_posterior)} · ${r.entrada.deposito} ${nf(r.entrada.stock_posterior)}`);
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

// ---------------- permisos en pantalla ----------------

/** Muestra u oculta lo que tiene data-permiso segun el rol de quien entro. */
function aplicarPermisos(raiz = document) {
  $$('[data-permiso]', raiz).forEach((el) => { el.hidden = !puede(el.dataset.permiso); });
}

/**
 * Retoques que dependen de quien inicio sesion y que se aplican a cualquier
 * pantalla o ventana que aparezca:
 *  - el casillero "Responsable" se completa solo con su nombre (el servidor
 *    lo graba asi de todos modos);
 *  - los botones de cosas que su rol no puede hacer no se muestran.
 * El servidor es el que manda: esto es solo para no ofrecer lo que va a rechazar.
 */
function decorarSegunUsuario() {
  if (!estado.usuario) return;
  $$('input[name=responsable], #ed-responsable').forEach((el) => {
    if (el.dataset.fijo) return;
    el.dataset.fijo = '1';
    el.value = estado.usuario.nombre;
    el.readOnly = true;
    el.classList.add('campo-fijo');
    el.title = 'Queda registrado a nombre de quien inició sesión';
  });
  const ocultar = (selector) => $$(selector).forEach((el) => { el.hidden = true; });
  if (!puede('anular')) ocultar('[onclick*="anularDocumento("], [onclick*="borrarCheque("]');
  if (!puede('stock_admin')) {
    ocultar('[onclick*="darDeBaja("], [onclick*="guardarProducto("]');
    ocultar('#mov-tipo option[value="ajuste"]');
  }
  if (!puede('ventas')) ocultar('[onclick*="abrirVenta("], [onclick*="abrirPresupuesto("]');
}

let decorarPendiente = false;
function vigilarPantalla() {
  new MutationObserver(() => {
    if (decorarPendiente) return;
    decorarPendiente = true;
    requestAnimationFrame(() => { decorarPendiente = false; decorarSegunUsuario(); });
  }).observe(document.body, { childList: true, subtree: true });
}

// ---------------- arranque ----------------

let eventosConectados = false;

function conectarEventos() {
  if (eventosConectados) return;
  eventosConectados = true;

  $('#selector-deposito').addEventListener('change', (e) => cambiarDeposito(e.target.value));
  $$('.nav__item').forEach((b) => b.addEventListener('click', () => ir(b.dataset.vista)));
  $('#btn-venta').addEventListener('click', () => abrirVenta());

  // Menú "Más": todo lo que no es vender queda acá, para no llenar la barra
  $('#btn-mas').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#menu-mas-lista').classList.toggle('abierto');
  });
  document.addEventListener('click', cerrarMenuMas);

  document.addEventListener('keydown', (e) => {
    if (!estado.usuario) return;
    if (e.key === 'Escape' && !e.defaultPrevented) { pedirCerrarModal(); cerrarMenuMas(); }
    // F2 abre la venta desde cualquier pantalla. Si ya hay una empezada, vuelve a ella
    if (e.key === 'F2' && puede('ventas')) {
      e.preventDefault();
      if ($('#ed-buscar')) return $('#ed-buscar').focus();
      pedirCerrarModal();
      if (!hayModal()) abrirVenta();
    }
  });

  for (const ev of ['input', 'change']) $('#modales').addEventListener(ev, () => { modalUI.tocado = true; });
  // Enter en una ventana con un solo casillero recargaba la pagina
  $('#modales').addEventListener('submit', (e) => e.preventDefault());
  // Recargar o cerrar con una venta a medio cargar
  window.addEventListener('beforeunload', (e) => {
    if ($('#ed-buscar') && editor.items.length) e.preventDefault();
  });

  vigilarPantalla();
}

/** Quién está usando el sistema, abajo en el menú. */
function mostrarUsuario() {
  const u = estado.usuario;
  $('#usuario-nombre').textContent = u.nombre;
  $('#usuario-rol').textContent = u.rol_nombre;
  $('#usuario-inicial').textContent = (u.nombre || '?').trim().charAt(0).toUpperCase();
  document.body.dataset.rol = u.rol;
}

/** Ya hay sesion: arma la pantalla de trabajo para esa persona. */
async function entrarAlSistema() {
  await cargarCatalogos();

  $('#ingreso').hidden = true;
  $('#ingreso').innerHTML = '';
  $('#app').hidden = false;
  document.body.classList.remove('sin-sesion');

  mostrarUsuario();

  // Selector de local en la barra de arriba
  const deps = estado.catalogos.depositos;
  $('#selector-deposito').innerHTML =
    `<option value="0">Todos los depósitos</option>` +
    deps.map((d) => `<option value="${d.id}">${esc(d.nombre)}</option>`).join('');
  $('#selector-deposito').value = String(estado.deposito);
  document.body.classList.toggle('es-consolidado', esConsolidado());

  conectarEventos();
  aplicarPermisos();

  // El icono instalado en el celular abre con ?vista=cheques. ir() ya vuelve
  // al panel si la vista no existe o la persona no tiene permiso.
  const inicial = new URLSearchParams(location.search).get('vista');
  await ir(inicial || 'panel');
}

// Instalable como app: el navegador solo lo permite con https o en localhost.
// Por el WiFi del local (http) no se registra y queda como acceso directo.
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

async function iniciar() {
  let s;
  try {
    s = await api('/sesion');
  } catch (e) {
    $('#ingreso').hidden = false;
    $('#ingreso').innerHTML = `<div class="ingreso__tarjeta"><div class="aviso aviso--error">${esc(e.message)}</div>
      <button class="btn btn--primario btn--grande" onclick="location.reload()">Reintentar</button></div>`;
    return;
  }
  if (!s.usuario) return mostrarIngreso(s);
  estado.usuario = s.usuario;
  if (s.usuario.debe_cambiar_clave) return mostrarClaveObligatoria();
  await entrarAlSistema();
}

iniciar();
