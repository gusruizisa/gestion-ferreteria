/* ============================================================
   Ventas y presupuestos.
   El mismo editor de renglones sirve para los dos: la diferencia
   es que la venta descuenta stock y el presupuesto no.
   ============================================================ */
'use strict';

const editor = {
  tipo: 'venta',          // 'venta' | 'presupuesto'
  items: [],
  productos: [],
  presupuestoOrigen: null,
  codigoPendiente: null,   // codigo de barras leido que todavia no es de ningun producto
  conversion: null,        // presupuesto que se esta convirtiendo en venta
};

// ---------------- utilidades del editor ----------------

/** Precio de lista. Vacio si el producto no tiene: hay que escribirlo, no se vende a $ 0. */
function precioSugerido(p, en) {
  const base = Number(p.precio_venta) || 0;
  if (!(base > 0)) return '';
  return en === 'bulto' ? base * (Number(p.unidades_por_bulto) || 1) : base;
}

function totalEditor() {
  return editor.items.reduce((a, it) => a + (Number(it.cantidad) || 0) * (Number(it.precio_unitario) || 0), 0);
}

/** Cantidad del renglon en la unidad en que se lleva el stock. */
function enUnidades(it) {
  const n = Number(it.cantidad) || 0;
  return it.ingresada_en === 'bulto' ? n * (Number(it.unidades_por_bulto) || 1) : n;
}

function nombreUnidad(it) {
  if (it.ingresada_en === 'bulto') return 'bulto' + (Number(it.cantidad) === 1 ? '' : 's');
  return abrevUnidad(it.unidad);
}

// ---------------- abrir ----------------

async function abrirVenta() {
  if (esConsolidado()) {
    return toast('Elegí primero en qué local se hace la venta', 'error');
  }
  await abrirEditorDocumento('venta');
}

async function abrirPresupuesto() {
  if (esConsolidado()) {
    return toast('Elegí primero en qué local se emite el presupuesto', 'error');
  }
  await abrirEditorDocumento('presupuesto');
}

async function abrirEditorDocumento(tipo, precargar = null) {
  editor.tipo = tipo;
  editor.items = [];
  editor.presupuestoOrigen = null;
  editor.codigoPendiente = null;
  editor.conversion = null;
  // Los clientes son para autocompletar: si fallan, se escribe a mano y listo
  const pedidoClientes = api('/clientes').catch(() => []);
  editor.productos = await traerCatalogo(estado.deposito);

  if (precargar) {
    editor.items = precargar.items.map((it) => ({ ...it }));
    editor.presupuestoOrigen = precargar.presupuesto_id || null;
  }

  const esVenta = tipo === 'venta';
  const local = nombreDeposito(estado.deposito);

  montarModal(`
    <div class="modal modal--ancho" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>${esVenta ? 'Nueva venta' : 'Nuevo presupuesto'}
          <span class="chip-local">${esc(local)}</span></h2>
        <button class="cerrar" onclick="cerrarEditor()">&times;</button>
      </div>

      <div class="modal__cuerpo">
        <div id="form-error"></div>

        <div class="venta-cliente">
          <div class="campo campo--grande">
            <label>Cliente</label>
            <input type="text" id="ed-cliente" list="lista-clientes"
                   placeholder="${esVenta ? 'Consumidor final' : 'Nombre del cliente'}"
                   ${esVenta ? '' : 'required'}>
            <datalist id="lista-clientes"></datalist>
          </div>
          ${esVenta ? `
          <div class="campo">
            <label>Forma de pago</label>
            ${selectorFormaPago()}
          </div>` : `
          <div class="campo">
            <label>Validez (días)</label>
            <input type="number" id="ed-validez" min="1" max="365" value="15">
          </div>`}
          <div class="campo">
            <label>${esVenta ? 'Atendió' : 'Responsable'}</label>
            <input type="text" id="ed-responsable" placeholder="Tu nombre">
          </div>
        </div>

        ${esVenta ? datosDelPago() : ''}

        ${casilleroBuscador('ed-buscar', 'Pasá el lector, o escribí el nombre del producto…')}
        <div id="ed-codigo-pendiente"></div>

        <div id="ed-items"></div>

        <button class="btn btn--fantasma" style="margin-top:12px" onclick="agregarRenglonLibre()">
          + Agregar un renglón escrito a mano
        </button>

        <div class="campo campo--ancho" style="margin-top:18px">
          <label>Observaciones</label>
          <input type="text" id="ed-observaciones" placeholder="Lo que quieras que salga impreso">
        </div>
      </div>

      <div class="modal__pie modal__pie--venta">
        <div class="total-venta">
          <span class="total-venta__rotulo">Total</span>
          <span class="total-venta__monto" id="ed-total">$ 0</span>
        </div>
        <button class="btn btn--fantasma btn--grande" onclick="cerrarEditor()">Cancelar</button>
        <button class="btn btn--primario btn--grande" id="ed-confirmar" onclick="guardarDocumento()">
          ${esVenta ? 'Cobrar y descontar stock' : 'Emitir presupuesto'}
        </button>
      </div>
    </div>
  `);

  if (esVenta) conectarPago();

  conectarBuscadorVenta();
  pintarItems();
  setTimeout(() => $('#ed-buscar')?.focus(), 100);

  const clientes = await pedidoClientes;
  const lista = $('#lista-clientes');
  if (lista) lista.innerHTML = clientes.map((c) => `<option value="${esc(c.nombre)}">`).join('');
}

// ---------------- con qué paga (la venta y el presupuesto que se convierte) ----------------

const FORMAS_DE_VENTA = ['Efectivo', 'Transferencia', 'Tarjeta de débito', 'Tarjeta de crédito', 'QR', 'Cheque', 'Cuenta corriente'];

function selectorFormaPago() {
  return `<select id="ed-forma-pago">${FORMAS_DE_VENTA.map((f) => `<option>${f}</option>`).join('')}</select>`;
}

/** Lo que se pregunta de más según la forma de pago: la cuenta corriente y el cheque. */
function datosDelPago() {
  return `
        <div class="venta-cuenta" id="ed-cuenta" hidden>
          <div class="aviso aviso--info" style="margin-bottom:12px"><span>
            La venta queda <strong>anotada en la cuenta corriente</strong> del cliente.
            <span id="ed-cuenta-saldo"></span></span></div>
          <div class="campos">
            <div class="campo">
              <label>¿Deja una entrega ahora?</label>
              <input type="number" id="ed-entrega" step="0.01" min="0" inputmode="decimal" placeholder="0 = se lleva todo fiado">
              <span class="ayuda" id="ed-entrega-resto"></span>
            </div>
            <div class="campo">
              <label>La entrega es en</label>
              <select id="ed-entrega-forma">
                <option>Efectivo</option><option>Transferencia</option><option>Tarjeta de débito</option>
                <option>Tarjeta de crédito</option><option>QR</option>
              </select>
            </div>
          </div>
        </div>
        <div class="venta-cuenta" id="ed-cheque" hidden>
          <div class="grupo-titulo" style="margin:0 0 10px">Datos del cheque · queda cargado también en Cheques</div>
          <div class="campos">
            <div class="campo"><label>Número <span class="obligatorio">*</span></label>
              <input type="text" id="ed-ch-numero" inputmode="numeric" autocomplete="off"></div>
            <div class="campo"><label>Banco <span class="obligatorio">*</span></label>
              <input type="text" id="ed-ch-banco" list="ed-lista-bancos">
              <datalist id="ed-lista-bancos"><option>Macro</option><option>Nación</option><option>Galicia</option><option>Santander</option><option>BBVA</option><option>Tucumán</option><option>Credicoop</option><option>Supervielle</option></datalist></div>
            <div class="campo"><label>Se cobra el <span class="obligatorio">*</span></label>
              <input type="date" id="ed-ch-fecha" value="${hoyLocal()}"></div>
            <div class="campo"><label>Importe</label>
              <input type="number" id="ed-ch-importe" step="0.01" min="0.01" inputmode="decimal" placeholder="Igual al total"></div>
            <div class="campo"><label>Lo firma</label>
              <input type="text" id="ed-ch-firma" placeholder="El cliente"></div>
          </div>
        </div>`;
}

function conectarPago() {
  $('#ed-forma-pago').addEventListener('change', refrescarPago);
  $('#ed-cliente').addEventListener('change', refrescarPago);
  $('#ed-entrega').addEventListener('input', refrescarRestoEntrega);
}

/** Lo cargado en "con qué paga", listo para mandar. Tira un error si falta algo. */
function leerPago() {
  const forma = $('#ed-forma-pago').value;
  const datos = { forma_pago: forma };
  if (forma === 'Cuenta corriente') {
    if (!$('#ed-cliente').value.trim()) throw new Error('Para anotarlo en cuenta corriente poné el nombre del cliente');
    datos.entrega = Number($('#ed-entrega').value) || 0;
    datos.entrega_forma = $('#ed-entrega-forma').value;
  }
  if (forma === 'Cheque') {
    datos.cheque = {
      numero: $('#ed-ch-numero').value.trim(),
      banco: $('#ed-ch-banco').value.trim(),
      fecha_cobro: $('#ed-ch-fecha').value,
      importe: $('#ed-ch-importe').value,
      contraparte: $('#ed-ch-firma').value.trim(),
    };
    if (!datos.cheque.numero || !datos.cheque.banco || !datos.cheque.fecha_cobro) {
      throw new Error('Completá el número, el banco y la fecha de cobro del cheque');
    }
  }
  return datos;
}

const esEnCuenta = () => $('#ed-forma-pago')?.value === 'Cuenta corriente';
const totalAPagar = () => (editor.conversion ? Number(editor.conversion.total) : totalEditor());

/** Al elegir "Cuenta corriente" aparece la entrega y cuanto debe hoy ese cliente. */
async function refrescarPago() {
  const caja = $('#ed-cuenta');
  if (!caja) return;
  const enCuenta = esEnCuenta();
  caja.hidden = !enCuenta;
  $('#ed-cheque').hidden = $('#ed-forma-pago').value !== 'Cheque';
  $('#ed-confirmar').textContent = enCuenta ? 'Anotar en la cuenta y descontar stock' : 'Cobrar y descontar stock';
  $('#ed-cliente').placeholder = enCuenta ? 'Nombre del cliente (obligatorio)' : 'Consumidor final';
  refrescarRestoEntrega();
  if (!enCuenta) return;

  const nombre = $('#ed-cliente').value.trim();
  const aviso = $('#ed-cuenta-saldo');
  if (!nombre) { aviso.textContent = 'Escribí arriba a nombre de quién.'; return; }
  try {
    const r = await api('/cuentas?q=' + encodeURIComponent(nombre));
    const c = r.cuentas.find((x) => x.nombre.toLowerCase() === nombre.toLowerCase());
    aviso.innerHTML = !c ? `<strong>${esc(nombre)}</strong> es un cliente nuevo: se le abre la cuenta con esta venta.`
      : c.saldo > 0.005 ? `Hoy <strong>${esc(c.nombre)}</strong> ya debe <strong>${plata(c.saldo)}</strong>${c.dias_de_deuda > 30 ? `, desde hace ${c.dias_de_deuda} días` : ''}.`
      : c.saldo < -0.005 ? `<strong>${esc(c.nombre)}</strong> tiene <strong>${plata(-c.saldo)}</strong> a favor.`
      : `<strong>${esc(c.nombre)}</strong> está al día.`;
  } catch (e) { aviso.textContent = ''; }
}

function refrescarRestoEntrega() {
  const el = $('#ed-entrega-resto');
  if (!el) return;
  const entrega = Number($('#ed-entrega').value) || 0;
  const total = totalAPagar();
  el.textContent = !esEnCuenta() || !total ? ''
    : entrega > total ? 'La entrega no puede ser mayor al total'
    : `Queda debiendo ${plata(total - entrega)} de esta venta`;
}

function cerrarEditor() {
  if (editor.items.length && !confirm('Hay renglones cargados. ¿Salir sin guardar?')) return;
  editor.items = [];
  cerrarModal();
}

// ---------------- buscador ----------------

let cerrarResultados = () => {};

function conectarBuscadorVenta() {
  cerrarResultados = conectarBuscador($('#ed-buscar'), {
    lista: () => editor.productos,
    conStock: true,
    derecha: (p) => (Number(p.precio_venta) > 0 ? plata(p.precio_venta) : 'Sin precio'),
    alElegir: (p) => agregarProducto(p.producto_id),
    antesDeEnter: procesarCodigoLeido,
  });
}

// ---------------- lector de código de barras ----------------

/** Un texto que parece codigo de barras: solo numeros, de 6 o mas cifras. */
const pareceCodigo = (texto) => /^\d{6,}$/.test(String(texto || '').trim());

/** Pitido corto: quien pasa el lector mira la mercaderia, no la pantalla. */
let audioLector = null;
function pitido(bien) {
  try {
    audioLector = audioLector || new (window.AudioContext || window.webkitAudioContext)();
    const tocar = (frecuencia, desde, dura) => {
      const o = audioLector.createOscillator();
      const g = audioLector.createGain();
      o.type = 'square'; o.frequency.value = frecuencia; g.gain.value = 0.04;
      o.connect(g); g.connect(audioLector.destination);
      o.start(audioLector.currentTime + desde); o.stop(audioLector.currentTime + desde + dura);
    };
    if (bien) tocar(1250, 0, 0.07);
    else { tocar(240, 0, 0.16); tocar(240, 0.22, 0.16); }
  } catch (e) { /* sin sonido no pasa nada */ }
}

/**
 * Recibe lo que llego con Enter. Devuelve true si se hizo cargo (era un codigo),
 * false si hay que seguir con la busqueda comun por nombre.
 */
function procesarCodigoLeido(texto) {
  const codigo = String(texto || '').trim();
  const p = productoPorCodigo(editor.productos, codigo);
  if (p) {
    pitido(true);
    agregarProducto(p.producto_id, { destacar: true });
    return true;
  }
  if (!pareceCodigo(codigo)) return false;

  // Es un codigo, pero ningun producto de este local lo tiene cargado
  pitido(false);
  editor.codigoPendiente = codigo;
  $('#ed-buscar').value = '';
  cerrarResultados();
  pintarCodigoPendiente();
  $('#ed-buscar').focus();
  return true;
}

function pintarCodigoPendiente() {
  const caja = $('#ed-codigo-pendiente');
  if (!caja) return;
  const c = editor.codigoPendiente;
  if (!c) { caja.innerHTML = ''; return; }
  caja.innerHTML = `
    <div class="aviso aviso--error codigo-pendiente">
      <span>El código <strong class="sku">${esc(c)}</strong> no está cargado en ningún producto.
      ${puede('stock_admin')
        ? 'Buscá el producto por nombre y tocalo: <strong>le queda guardado ese código</strong> y entra en la venta.'
        : 'Buscalo por nombre para venderlo, y avisale al dueño o al depósito para que le carguen el código.'}</span>
      <button type="button" class="btn btn--fantasma btn--chico" onclick="olvidarCodigoPendiente()">Descartar</button>
    </div>`;
}

function olvidarCodigoPendiente() {
  editor.codigoPendiente = null;
  pintarCodigoPendiente();
  $('#ed-buscar')?.focus();
}

/** Le guarda al producto el codigo que se acaba de leer, para la proxima vez. */
async function asignarCodigoPendiente(p) {
  const codigo = editor.codigoPendiente;
  editor.codigoPendiente = null;
  pintarCodigoPendiente();
  if (!codigo || !puede('stock_admin')) return;
  if (p.codigo_barras && !confirm(`"${p.nombre}" ya tiene el código ${p.codigo_barras}. ¿Lo reemplazo por ${codigo}?`)) return;
  try {
    await api('/productos/' + p.producto_id, {
      method: 'PUT', body: JSON.stringify({ codigo_barras: codigo, deposito_id: 0 }),
    });
    p.codigo_barras = codigo;
    p.busca += '\n' + codigo;
    toast(`Código ${codigo} guardado en ${p.nombre}`);
  } catch (e) {
    toast(e.message, 'error');
  }
}

/**
 * El lector tambien funciona cuando el cursor no esta en ningun casillero:
 * junta las cifras que llegan seguidas y, al Enter, las trata como un codigo.
 * Un lector manda todo en un instante; una persona tipeando, no. Por eso solo
 * cuenta si las cifras llegaron muy rapido.
 */
const rafaga = { texto: '', ultimo: 0, lento: false };

document.addEventListener('keydown', async (e) => {
  if (!estado.usuario || !puede('ventas')) return;
  const enCasillero = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '');
  if (enCasillero || e.ctrlKey || e.altKey || e.metaKey) { rafaga.texto = ''; return; }

  const ahora = performance.now();
  if (/^\d$/.test(e.key)) {
    if (rafaga.texto && ahora - rafaga.ultimo > 80) rafaga.lento = true;
    if (!rafaga.texto) rafaga.lento = false;
    rafaga.texto += e.key;
    rafaga.ultimo = ahora;
    return;
  }
  if (e.key === 'Enter' && pareceCodigo(rafaga.texto) && !rafaga.lento && ahora - rafaga.ultimo < 200) {
    const codigo = rafaga.texto;
    rafaga.texto = '';
    e.preventDefault();
    const editorAbierto = Boolean($('#ed-buscar'));
    // Con otra ventana abierta (una ficha, un cobro) no se interrumpe
    if (!editorAbierto && $('#modales').children.length) return;
    if (!editorAbierto) {
      await abrirVenta();
      if (!$('#ed-buscar')) return;      // no se pudo abrir (falta elegir el local)
    }
    procesarCodigoLeido(codigo);
    return;
  }
  rafaga.texto = '';
});

function agregarProducto(productoId, opciones = {}) {
  const p = editor.productos.find((x) => x.producto_id === productoId);
  if (!p) return;

  // Venia un codigo sin dueño: el producto que se elige ahora se lo queda
  if (editor.codigoPendiente) asignarCodigoPendiente(p);

  // Si ya está en la lista, suma uno en vez de repetir el renglón
  const ya = editor.items.find((it) => it.producto_id === productoId && it.ingresada_en === 'unidad');
  if (ya) {
    ya.cantidad = Number(ya.cantidad) + 1;
  } else {
    editor.items.push({
      producto_id: p.producto_id,
      descripcion: p.nombre,
      detalle: p.presentacion || '',
      cantidad: 1,
      unidad: p.unidad,
      unidades_por_bulto: Number(p.unidades_por_bulto) || 1,
      ingresada_en: 'unidad',
      precio_unitario: precioSugerido(p, 'unidad'),
      stock_actual: Number(p.stock_actual),
    });
  }

  $('#ed-buscar').value = '';
  cerrarResultados();
  $('#ed-buscar').focus();
  pintarItems();

  // Marca un instante el renglon que acaba de entrar o de sumar
  if (opciones.destacar) {
    const i = editor.items.findIndex((it) => it.producto_id === productoId && it.ingresada_en === 'unidad');
    const fila = $$('#ed-items .item')[i];
    if (fila) {
      fila.classList.add('item--leido');
      fila.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
}

function agregarRenglonLibre() {
  editor.items.push({
    producto_id: null,
    descripcion: '',
    detalle: '',
    cantidad: 1,
    unidad: 'un',
    unidades_por_bulto: 1,
    ingresada_en: 'unidad',
    precio_unitario: '',
    stock_actual: null,
  });
  pintarItems();
  setTimeout(() => {
    const inputs = $$('#ed-items .item__descripcion');
    inputs[inputs.length - 1]?.focus();
  }, 50);
}

// ---------------- renglones ----------------

function pintarItems() {
  const caja = $('#ed-items');
  if (!caja) return;

  if (!editor.items.length) {
    caja.innerHTML = `<div class="items-vacio">
      <p>Todavía no cargaste nada</p>
      <small>Buscá el producto arriba y tocalo para agregarlo.</small>
    </div>`;
    actualizarTotal();
    return;
  }

  caja.innerHTML = `<div class="items">${editor.items.map((it, i) => {
    const subtotal = (Number(it.cantidad) || 0) * (Number(it.precio_unitario) || 0);

    return `
    <div class="item">
      <div class="item__linea1">
        ${it.producto_id
          ? `<div class="item__nombre">${esc(it.descripcion)}</div>`
          : `<input type="text" class="item__descripcion" placeholder="Descripción del renglón"
                    value="${esc(it.descripcion)}"
                    oninput="cambiarItem(${i}, 'descripcion', this.value)">`}
        <button class="item__quitar" onclick="quitarItem(${i})" title="Quitar">&times;</button>
      </div>

      <div class="item__linea2">
        <div class="item__campo">
          <label>Cantidad</label>
          <div class="contador">
            <button type="button" onclick="sumarCantidad(${i}, -1)">−</button>
            <input type="number" step="0.01" min="0.01" value="${it.cantidad}"
                   oninput="cambiarItem(${i}, 'cantidad', this.value)">
            <button type="button" onclick="sumarCantidad(${i}, 1)">+</button>
          </div>
        </div>

        <div class="item__campo">
          <label>En</label>
          <select onchange="cambiarUnidadItem(${i}, this.value)"
                  ${Number(it.unidades_por_bulto) > 1 ? '' : 'disabled'}>
            <option value="unidad" ${it.ingresada_en === 'unidad' ? 'selected' : ''}>${esc(abrevUnidad(it.unidad))}</option>
            <option value="bulto"  ${it.ingresada_en === 'bulto' ? 'selected' : ''}>bultos ×${nf(it.unidades_por_bulto)}</option>
          </select>
        </div>

        <div class="item__campo">
          <label>Precio unitario</label>
          <input type="number" step="0.01" min="0" value="${it.precio_unitario}" placeholder="¿A cuánto?"
                 oninput="cambiarItem(${i}, 'precio_unitario', this.value)">
        </div>

        <div class="item__campo item__campo--detalle">
          <label>Detalle</label>
          <input type="text" value="${esc(it.detalle || '')}" placeholder="Lo que sale en la columna Detalle"
                 oninput="cambiarItem(${i}, 'detalle', this.value)">
        </div>

        <div class="item__subtotal">
          <label>Subtotal</label>
          <strong>${plata(subtotal)}</strong>
        </div>
      </div>

      <div class="item__avisos"></div>
    </div>`;
  }).join('')}</div>`;

  actualizarTotal();
  actualizarAvisos();
}

/**
 * Lo que hay que saber de un renglon antes de cerrar la venta. El mismo
 * producto puede estar dos veces (sueltos y por bulto): el stock es uno solo.
 */
function avisosDeItem(it) {
  const avisos = [];
  if (editor.tipo === 'venta' && it.producto_id && it.stock_actual !== null) {
    const pedido = editor.items.filter((x) => x.producto_id === it.producto_id).reduce((a, x) => a + enUnidades(x), 0);
    if (pedido > it.stock_actual + 1e-6) {
      avisos.push(`Estás vendiendo ${nf(pedido)} ${esc(abrevUnidad(it.unidad))} y en este local hay
        ${nf(it.stock_actual)}. El sistema no va a dejar cerrar la venta.`);
    }
  }
  if (it.precio_unitario === '' && it.producto_id) {
    avisos.push('Este producto no tiene precio de venta cargado: escribí a cuánto va.');
  }
  return avisos;
}

/** Se llama en cada tecla: cambia solo los avisos, sin tocar el casillero en que se escribe. */
function actualizarAvisos() {
  $$('#ed-items .item').forEach((caja, i) => {
    const it = editor.items[i];
    if (!it) return;
    const avisos = avisosDeItem(it);
    caja.classList.toggle('item--alerta', avisos.length > 0);
    caja.querySelector('.item__avisos').innerHTML = avisos.map((a) => `<div class="item__aviso">${a}</div>`).join('');
  });
}

function cambiarItem(i, campo, valor) {
  if (!editor.items[i]) return;
  editor.items[i][campo] = (campo === 'cantidad' || campo === 'precio_unitario')
    ? (valor === '' ? '' : Number(valor))
    : valor;

  if (campo === 'cantidad' || campo === 'precio_unitario') {
    // Solo repintamos lo que cambia, para no perder el foco mientras se escribe
    actualizarTotal();
    actualizarSubtotal(i);
    actualizarAvisos();
  }
}

function actualizarSubtotal(i) {
  const it = editor.items[i];
  const caja = $$('#ed-items .item')[i];
  if (!it || !caja) return;
  const sub = (Number(it.cantidad) || 0) * (Number(it.precio_unitario) || 0);
  const destino = caja.querySelector('.item__subtotal strong');
  if (destino) destino.textContent = plata(sub);
}

function sumarCantidad(i, delta) {
  const it = editor.items[i];
  if (!it) return;
  const nueva = Math.max(0.01, Math.round(((Number(it.cantidad) || 0) + delta) * 100) / 100);
  it.cantidad = nueva;
  pintarItems();
}

function cambiarUnidadItem(i, en) {
  const it = editor.items[i];
  if (!it) return;
  if (it.ingresada_en === en) return;
  const p = editor.productos.find((x) => x.producto_id === it.producto_id);
  it.ingresada_en = en;
  if (p) {
    const lista = precioSugerido(p, en);
    // Sin precio de lista, el que se escribio a mano se pasa a la unidad nueva
    const factor = en === 'bulto' ? Number(it.unidades_por_bulto) || 1 : 1 / (Number(it.unidades_por_bulto) || 1);
    it.precio_unitario = lista !== '' || it.precio_unitario === '' ? lista
      : Math.round(it.precio_unitario * factor * 100) / 100;
  }
  pintarItems();
}

function quitarItem(i) {
  editor.items.splice(i, 1);
  pintarItems();
}

function actualizarTotal() {
  setTimeout(refrescarRestoEntrega, 0);
  const t = $('#ed-total');
  if (t) t.textContent = plata(totalEditor());
}

// ---------------- guardar ----------------

async function guardarDocumento() {
  if (!editor.items.length) return errorEnModal('No cargaste ningún renglón');

  for (const [i, it] of editor.items.entries()) {
    if (!String(it.descripcion || '').trim()) {
      return errorEnModal(`El renglón ${i + 1} no tiene descripción`);
    }
    if (!(Number(it.cantidad) > 0)) {
      return errorEnModal(`El renglón ${i + 1} tiene una cantidad inválida`);
    }
    if (it.precio_unitario === '' || it.precio_unitario === null) {
      return errorEnModal(`Falta el precio de "${it.descripcion}". Si va sin cargo, escribí 0.`);
    }
  }
  const gratis = editor.items.filter((it) => Number(it.precio_unitario) === 0).map((it) => it.descripcion);
  if (gratis.length && !confirm(`Va${gratis.length === 1 ? '' : 'n'} a $ 0: ${gratis.join(', ')}. ¿Está bien?`)) return;

  const esVenta = editor.tipo === 'venta';
  const cliente = $('#ed-cliente').value.trim();
  if (!esVenta && !cliente) return errorEnModal('Poné a nombre de quién va el presupuesto');
  const enCuenta = esVenta && esEnCuenta();
  let pago = {};
  if (esVenta) {
    try { pago = leerPago(); } catch (e) { return errorEnModal(e.message); }
  }

  const cuerpo = {
    deposito_id: estado.deposito,
    cliente_nombre: cliente || (esVenta ? 'Consumidor final' : ''),
    guardar_cliente: !!cliente,
    responsable: $('#ed-responsable').value.trim(),
    observaciones: $('#ed-observaciones').value.trim(),
    presupuesto_id: editor.presupuestoOrigen,
    items: editor.items.map((it) => ({
      producto_id: it.producto_id,
      descripcion: it.descripcion,
      detalle: it.detalle,
      cantidad: it.cantidad,
      unidad: it.unidad,
      ingresada_en: it.ingresada_en,
      precio_unitario: it.precio_unitario,
    })),
  };

  if (esVenta) Object.assign(cuerpo, pago);
  else cuerpo.validez_dias = Number($('#ed-validez').value) || 15;   // solo los presupuestos tienen validez

  const boton = $('#ed-confirmar');
  boton.disabled = true;
  boton.textContent = 'Guardando…';

  try {
    const doc = await api(esVenta ? '/ventas' : '/presupuestos', {
      method: 'POST',
      body: JSON.stringify(cuerpo),
    });
    editor.items = [];
    cerrarModal();
    await render();
    mostrarDocumentoGuardado(doc);
  } catch (e) {
    boton.disabled = false;
    boton.textContent = !esVenta ? 'Emitir presupuesto'
      : enCuenta ? 'Anotar en la cuenta y descontar stock' : 'Cobrar y descontar stock';
    errorEnModal(e.message);
  }
}

/** Después de guardar: ofrecer el comprobante impreso. */
function mostrarDocumentoGuardado(doc) {
  const esVenta = doc.tipo === 'venta';
  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cuerpo" style="text-align:center;padding:34px 26px">
        <div class="tilde-ok">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        <h2 style="margin:16px 0 6px;font-size:21px">
          ${esVenta ? 'Venta registrada' : 'Presupuesto emitido'}
        </h2>
        <p style="margin:0 0 4px;color:var(--gris-500);font-size:15px">
          N° ${esc(doc.numero_texto)} · ${esc(doc.cliente_nombre)}
        </p>
        <div style="font-size:32px;font-weight:700;color:var(--naranja);margin:14px 0 6px">
          ${plata(doc.total)}
        </div>
        ${esVenta ? `<p style="margin:0;color:var(--gris-500);font-size:13.5px">
          Ya se descontó el stock de ${esc(doc.deposito_nombre)}.
        </p>` : ''}
        ${doc.cheque ? `<div class="aviso aviso--info" style="margin:16px 0 0;text-align:left"><span>
          El cheque N° <strong>${esc(doc.cheque.numero)}</strong> quedó en Cheques: se cobra el ${fechaCortaAR(doc.cheque.fecha_cobro)}.
        </span></div>` : ''}
        ${doc.cuenta ? `<div class="aviso aviso--info" style="margin:16px 0 0;text-align:left"><span>
          Quedó anotado en la cuenta corriente${doc.cuenta.entrega ? `, con una entrega de <strong>${plata(doc.cuenta.entrega)}</strong>` : ''}.
          <strong>${esc(doc.cliente_nombre)}</strong> ${doc.cuenta.saldo > 0.005 ? `debe ahora <strong>${plata(doc.cuenta.saldo)}</strong>`
            : doc.cuenta.saldo < -0.005 ? `tiene <strong>${plata(-doc.cuenta.saldo)}</strong> a favor` : 'quedó al día'}.
        </span></div>` : ''}

        <div class="acciones-final">
          ${esVenta && estado.catalogos.facturacion && estado.catalogos.facturacion.habilitada ? `
          <button class="btn btn--primario btn--grande" onclick="abrirFacturar(${doc.id})">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
            Facturar${estado.catalogos.facturacion.ambiente !== 'produccion' ? ' (prueba)' : ''}
          </button>` : ''}
          <button class="btn ${esVenta && estado.catalogos.facturacion && estado.catalogos.facturacion.habilitada ? 'btn--fantasma' : 'btn--primario'} btn--grande" onclick="imprimirDocumento(${doc.id})">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
            ${esVenta ? 'Imprimir el detalle para el cliente' : 'Imprimir el presupuesto'}
          </button>
          <button class="btn btn--fantasma btn--grande" onclick="cerrarModal()">
            ${esVenta ? 'El cliente no lo quiere' : 'Listo'}
          </button>
        </div>
      </div>
    </div>
  `);
}

function imprimirDocumento(id) {
  window.open('imprimir.html?id=' + id, '_blank');
  cerrarModal();
}

// ---------------- listado de documentos ----------------

const DOCS_POR_VEZ = 100;
const docsUI = {
  venta: { q: '', desde: '', hasta: '', limite: DOCS_POR_VEZ, lista: [] },
  presupuesto: { q: '', desde: '', hasta: '', limite: DOCS_POR_VEZ, lista: [] },
};

async function cargarDocumentos(tipo) {
  const f = docsUI[tipo];
  const vale = esElUltimo(tipo);
  // Se pide uno de mas para saber si quedan
  const lista = await api('/documentos?' + new URLSearchParams({
    tipo, deposito: estado.deposito, q: f.q, desde: f.desde, hasta: f.hasta, limite: f.limite + 1,
  }));
  if (vale()) f.lista = lista;
}

async function vistaDocumentos(tipo) {
  await cargarDocumentos(tipo);
  const esVenta = tipo === 'venta';
  const f = docsUI[tipo];

  return `
    ${esConsolidado() ? `<div class="aviso aviso--info">
      <span>Estás viendo los de <strong>todos los locales</strong>. Para emitir uno nuevo, elegí un local arriba.</span>
    </div>` : ''}

    <div class="filtros">
      <div class="buscador">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="text" id="doc-q" placeholder="Buscar por cliente, número o producto…" value="${esc(f.q)}">
      </div>
      <label class="filtro-fecha">Desde <input type="date" id="doc-desde" value="${esc(f.desde)}"></label>
      <label class="filtro-fecha">Hasta <input type="date" id="doc-hasta" value="${esc(f.hasta)}"></label>
    </div>

    <div class="panel" id="doc-panel">${panelDocumentos(tipo)}</div>`;
}

function conectarDocumentos(tipo) {
  const f = docsUI[tipo];
  let t;
  const buscar = async () => {
    const turno = turnoRender;
    f.limite = DOCS_POR_VEZ;
    try {
      await cargarDocumentos(tipo);
      if (turno === turnoRender && $('#doc-panel')) {
        $('#doc-panel').innerHTML = panelDocumentos(tipo);
        seguirTandas($('#doc-panel'));
      }
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#doc-q').addEventListener('input', (e) => {
    f.q = e.target.value.trim();
    clearTimeout(t);
    t = setTimeout(buscar, 220);
  });
  for (const campo of ['desde', 'hasta']) {
    $('#doc-' + campo).addEventListener('change', (e) => { f[campo] = e.target.value; buscar(); });
  }
}

function verMasDocumentos(tipo) {
  docsUI[tipo].limite = Math.min(499, docsUI[tipo].limite + DOCS_POR_VEZ * 2);
  render();
}

function panelDocumentos(tipo) {
  const esVenta = tipo === 'venta';
  const f = docsUI[tipo];
  const docs = f.lista.slice(0, f.limite);
  const quedan = f.lista.length > f.limite;
  const buscando = f.q || f.desde || f.hasta;
  return `
      <div class="panel__cab">
        <h2>${buscando ? 'Resultado de la búsqueda' : esVenta ? 'Ventas registradas' : 'Presupuestos'}</h2>
        <span class="contador">${quedan ? `las últimas ${docs.length}` : docs.length}</span>
        ${esConsolidado() ? '' : `<div class="derecha">
          <button class="btn btn--primario btn--chico" onclick="${esVenta ? 'abrirVenta()' : 'abrirPresupuesto()'}">
            + ${esVenta ? 'Nueva venta' : 'Nuevo presupuesto'}
          </button>
        </div>`}
      </div>
      ${docs.length ? tablaDocumentos(docs, tipo) : buscando ? vacio('No hay nada con esos datos', 'Probá con otra parte del nombre o con otras fechas.') : vacio(
        esVenta ? 'Todavía no hay ventas cargadas' : 'Todavía no hay presupuestos',
        esVenta ? 'Tocá el botón VENTA de arriba para cargar la primera.'
                : 'Tocá “Nuevo presupuesto” para hacer el primero.')}
      ${quedan ? `<div style="padding:14px;text-align:center">${f.limite < 499
        ? `<button class="btn btn--fantasma" onclick="verMasDocumentos('${tipo}')">Ver más viejas</button>`
        : '<span class="texto-suave">Para ver más viejas, elegí las fechas arriba.</span>'}</div>` : ''}`;
}

const ROTULO_ESTADO_DOC = {
  emitido: 'Emitido', aceptado: 'Aceptado', vencido: 'Vencido',
  anulado: 'Anulado', emitida: 'Emitida', anulada: 'Anulada',
};

function tablaDocumentos(docs, tipo) {
  const esVenta = tipo === 'venta';
  return `<div class="tabla-wrap"><table class="tabla">
    <thead><tr>
      <th>N°</th><th>Fecha</th><th>Cliente</th><th>Local</th>
      <th class="num">Renglones</th><th class="num">Total</th><th>Estado</th><th></th>
    </tr></thead>
    <tbody>${filasPorTandas(docs, (d) => `
      <tr class="${d.estado === 'anulado' || d.estado === 'anulada' ? 'fila--anulada' : ''}">
        <td class="principal">${String(d.numero).padStart(3, '0')}</td>
        <td style="white-space:nowrap">${esc(String(d.fecha).slice(0, 10).split('-').reverse().join('/'))}</td>
        <td class="principal">${esc(d.cliente_nombre)}</td>
        <td style="white-space:nowrap">${esc(d.deposito_nombre)}</td>
        <td class="num">${d.renglones}</td>
        <td class="num" style="font-weight:700">${plata(d.total)}</td>
        <td><span class="tag tag--doc-${esc(d.estado)}">${esc(ROTULO_ESTADO_DOC[d.estado] || d.estado)}</span></td>
        <td><div class="acciones-celda">
          ${!esVenta && d.estado === 'emitido' && !esConsolidado()
            ? `<button class="btn btn--primario btn--chico" onclick="convertirPresupuesto(${d.id})">Convertir en venta</button>` : ''}
          <button class="btn btn--fantasma btn--chico" onclick="window.open('imprimir.html?id=${d.id}','_blank')">Imprimir</button>
          <button class="btn btn--fantasma btn--chico" onclick="verDocumento(${d.id})">Ver</button>
        </div></td>
      </tr>`)}
    </tbody></table></div>`;
}

async function verDocumento(id) {
  const d = await api('/documentos/' + id);
  const esVenta = d.tipo === 'venta';
  const anulado = d.estado === 'anulado' || d.estado === 'anulada';

  montarModal(`
    <div class="modal" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>${esVenta ? 'Venta' : 'Presupuesto'} N° ${esc(d.numero_texto)}
          <span class="tag tag--doc-${esc(d.estado)}" style="margin-left:10px">${esc(ROTULO_ESTADO_DOC[d.estado] || d.estado)}</span>
        </h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <div class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="campos" style="margin-bottom:20px">
          <div class="campo"><label>Cliente</label><div class="solo-lectura">${esc(d.cliente_nombre)}</div></div>
          <div class="campo"><label>Fecha</label><div class="solo-lectura">${esc(String(d.fecha).slice(0, 16))}</div></div>
          <div class="campo"><label>Local</label><div class="solo-lectura">${esc(d.deposito_nombre)}</div></div>
          ${d.forma_pago ? `<div class="campo"><label>Forma de pago</label><div class="solo-lectura">${esc(d.forma_pago)}</div></div>` : ''}
          ${d.responsable ? `<div class="campo"><label>Responsable</label><div class="solo-lectura">${esc(d.responsable)}</div></div>` : ''}
          ${d.venta ? `<div class="campo"><label>Convertido en</label><div class="solo-lectura">Venta N° ${String(d.venta.numero).padStart(3, '0')}</div></div>` : ''}
          ${d.presupuesto ? `<div class="campo"><label>Nació del</label><div class="solo-lectura">Presupuesto N° ${String(d.presupuesto.numero).padStart(3, '0')}</div></div>` : ''}
        </div>

        <table class="tabla tabla--encajada">
          <thead><tr><th>Descripción</th><th class="num">Cant.</th><th class="num">P. unit.</th><th class="num">Subtotal</th></tr></thead>
          <tbody>${d.items.map((it) => `
            <tr>
              <td><div class="principal">${esc(it.descripcion)}</div>
                  ${it.detalle ? `<div class="secundario">${esc(it.detalle)}</div>` : ''}</td>
              <td class="num">${nf(it.cantidad)} ${esc(it.ingresada_en === 'bulto' ? 'bultos' : abrevUnidad(it.unidad))}</td>
              <td class="num">${plata(it.precio_unitario)}</td>
              <td class="num">${plata(it.subtotal)}</td>
            </tr>`).join('')}
            <tr style="background:var(--gris-100)">
              <td colspan="3" class="num principal">Total</td>
              <td class="num" style="font-weight:700;color:var(--naranja-oscuro)">${plata(d.total)}</td>
            </tr>
          </tbody>
        </table>

        ${d.observaciones ? `<div class="aviso aviso--info" style="margin-top:16px"><span>${esc(d.observaciones)}</span></div>` : ''}
        ${esVenta ? bloqueFacturaDeVenta(d) : ''}
      </div>
      <div class="modal__pie">
        ${!anulado ? `<button class="btn btn--peligro" style="margin-right:auto" onclick="anularDocumento(${d.id}, '${esVenta ? 'venta' : 'presupuesto'}')">Anular</button>` : ''}
        ${!esVenta && d.estado === 'emitido' && !esConsolidado()
          ? `<button class="btn btn--fantasma" onclick="convertirPresupuesto(${d.id})">Convertir en venta</button>` : ''}
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cerrar</button>
        <button class="btn btn--primario" onclick="window.open('imprimir.html?id=${d.id}','_blank')">Imprimir</button>
      </div>
    </div>
  `);
}

/** Convertir en venta: falta saber una sola cosa, con qué paga. */
async function convertirPresupuesto(id) {
  const d = await api('/documentos/' + id).catch((e) => { toast(e.message, 'error'); return null; });
  if (!d) return;
  editor.items = [];
  editor.conversion = d;
  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Convertir en venta el presupuesto N° ${esc(d.numero_texto)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <div class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="pago-debe"><span>${esc(d.cliente_nombre)} · ${d.items.length} ${d.items.length === 1 ? 'renglón' : 'renglones'}</span>
          <strong>${plata(d.total)}</strong></div>
        <input type="hidden" id="ed-cliente" value="${esc(d.cliente_nombre)}">
        <div class="campos" style="margin-bottom:14px">
          <div class="campo campo--ancho"><label>¿Con qué paga?</label>${selectorFormaPago()}</div>
        </div>
        ${datosDelPago()}
        <div class="aviso aviso--info" style="margin-top:14px"><span>Se descuenta el stock de todos los renglones en
          <strong>${esc(nombreDeposito(estado.deposito))}</strong>.</span></div>
      </div>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" id="ed-confirmar" onclick="confirmarConversion(${d.id})">Cobrar y descontar stock</button>
      </div>
    </div>`);
  conectarPago();
}

async function confirmarConversion(id) {
  let pago;
  try { pago = leerPago(); } catch (e) { return errorEnModal(e.message); }
  try {
    const venta = await api(`/presupuestos/${id}/convertir`, {
      method: 'POST',
      body: JSON.stringify({ ...pago, deposito_id: estado.deposito }),
    });
    cerrarModal();
    await render();
    mostrarDocumentoGuardado(venta);
  } catch (e) {
    if ($('#form-error')) errorEnModal(e.message);
    else toast(e.message, 'error');
  }
}

async function anularDocumento(id, que) {
  const motivo = prompt(`¿Por qué se anula ${que === 'venta' ? 'esta venta' : 'este presupuesto'}?`);
  if (motivo === null) return;
  try {
    const r = await api(`/documentos/${id}/anular`, { method: 'POST', body: JSON.stringify({ motivo }) });
    cerrarModal();
    if (r.cheque) {
      alert(`El cheque N° ${r.cheque.numero} (${r.cheque.banco}) con que se cobró figura como ${ROTULO_ESTADO_CHEQUE[r.cheque.estado].toLowerCase()} y quedó en Cheques. Arreglá esa plata con el cliente.`);
    }
    const nc = r && r.nota_credito;
    if (nc && nc.estado === 'autorizada') {
      toast('Venta anulada: el stock volvió y se emitió la nota de crédito');
      if (confirm('Se emitió la nota de crédito de la factura. ¿La imprimís para el cliente?')) imprimirFactura(nc.id);
    } else if (nc) {
      toast('Venta anulada y el stock volvió, pero falta cerrar la factura con ARCA, que no respondió. Reintentá desde la venta.', 'error');
    } else {
      toast(que === 'venta' ? 'Venta anulada, el stock volvió al depósito' : 'Presupuesto anulado');
    }
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}
