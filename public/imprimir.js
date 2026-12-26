/* ============================================================
   Comprobante imprimible: presupuesto o detalle de venta.
   Se abre como  imprimir.html?id=123
   ============================================================ */
'use strict';

function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Armar un formateador es lo caro: se arma uno solo de cada clase para toda la hoja
const ENTERO = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const CON_CENTAVOS = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cantidad = (n) => { const x = Number(n) || 0; return (Number.isInteger(x) ? ENTERO : CON_CENTAVOS).format(x); };
const plataExacta = (n) => '$ ' + cantidad(n);
const dosDecimales = (n) => '$ ' + CON_CENTAVOS.format(Number(n) || 0);

/** "2026-08-19 14:30:00" -> "19/08/2026" */
function fechaCorta(texto) {
  if (!texto) return '';
  // Va directo a la pagina: si no es una fecha, se muestra como texto comun
  const f = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(texto));
  return f ? `${f[3]}/${f[2]}/${f[1]}` : esc(texto);
}

function sumarDias(texto, dias) {
  const base = new Date(String(texto).slice(0, 10) + 'T12:00:00');
  if (Number.isNaN(base.getTime())) return '';
  base.setDate(base.getDate() + Number(dias || 0));
  return fechaCorta(base.toISOString().slice(0, 10));
}

const ABREV_UNIDAD = {
  un: 'u.', bolsa: 'bol.', caja: 'caj.', paquete: 'paq.', pallet: 'pal.',
  rollo: 'rollo', m: 'm', m2: 'm²', m3: 'm³', kg: 'kg', tn: 'tn', lt: 'L',
  juego: 'jgo.', barra: 'barra', chapa: 'chapa', tira: 'tira',
};

function unidadDeRenglon(it) {
  if (it.ingresada_en === 'bulto') return 'bulto' + (Number(it.cantidad) === 1 ? '' : 's');
  return ABREV_UNIDAD[it.unidad] || it.unidad || 'u.';
}

/** Pide algo a la API. Si la sesion no esta abierta, lo dice en criollo. */
async function pedir(ruta) {
  let r;
  try {
    r = await fetch('/api' + ruta, { credentials: 'same-origin' });
  } catch (e) {
    throw new Error('No hay conexión con el sistema. Fijate que la PC del local esté prendida y volvé a abrir la impresión.');
  }
  const j = await r.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor' }));
  if (r.status === 401) throw new Error('Tu sesión se cerró. Volvé al sistema, ingresá de nuevo y repetí la impresión.');
  if (!r.ok || !j.ok) throw new Error(j.error || 'No se pudo leer el comprobante');
  return j.data;
}

/** Resumen de cuenta corriente:  imprimir.html?cuenta=12&desde=2026-10-01 */
async function cargarCuenta(clienteId, desde) {
  const hoja = document.getElementById('hoja');
  hoja.innerHTML = '<div class="cargando">Preparando el resumen de cuenta…</div>';
  try {
    const cta = await pedir('/clientes/' + encodeURIComponent(clienteId) + '/cuenta' +
      (desde ? '?desde=' + encodeURIComponent(desde) : ''));
    document.title = 'Resumen de cuenta — ' + cta.cliente.nombre + ' — El Manantial';
    hoja.innerHTML = dibujarCuenta(cta);
  } catch (e) {
    hoja.innerHTML = '<div class="error-hoja">' + esc(e.message) + '</div>';
  }
}

function dibujarCuenta(cta) {
  const c = cta.cliente;
  // En el papel que se lleva el cliente no van los renglones anulados
  const movs = cta.movimientos.filter((m) => !m.anulado);
  const saldo = cta.saldo;

  const pendientes = cta.pendientes.map((p) => `
    <tr>
      <td style="white-space:nowrap">${fechaCorta(p.fecha)}</td>
      <td class="descripcion" style="width:auto">${esc(p.descripcion)}
        ${p.se_actualiza && Math.abs(p.precio_hoy - p.precio_original) > 0.005 ? `<div class="sku">Se lo llevó a ${plataExacta(p.precio_original)}</div>` : ''}</td>
      <td class="num">${p.se_actualiza ? cantidad(p.pendiente) + ' ' + esc(p.unidad === 'bulto' ? 'bultos' : (ABREV_UNIDAD[p.unidad] || p.unidad || '')) : ''}</td>
      <td class="num">${p.se_actualiza ? plataExacta(p.precio_hoy) : ''}</td>
      <td class="num"><strong>${plataExacta(p.importe_hoy)}</strong></td>
    </tr>`).join('');

  const historia = movs.map((m) => `
    <tr>
      <td style="white-space:nowrap">${fechaCorta(m.fecha)}</td>
      <td class="descripcion" style="width:auto">
        ${esc(m.concepto)}
        ${(m.items || []).some((it) => it.producto_id) ? `<div class="sku">${m.items.map((it) => `${cantidad(it.cantidad)} ${esc(it.descripcion)}`).join(' · ')}</div>` : ''}
        ${m.cheque_numero && m.cheque_estado !== 'rechazado' ? `<div class="sku">Cheque a cobrar el ${fechaCorta(m.cheque_fecha_cobro)}</div>` : ''}
        ${m.observaciones ? `<div class="sku">${esc(m.observaciones)}</div>` : ''}
      </td>
      <td class="num">${m.tipo === 'cargo' ? plataExacta(m.importe) : ''}</td>
      <td class="num">${m.tipo === 'pago' ? plataExacta(m.importe) : ''}</td>
    </tr>`).join('');

  const datos = [
    { rotulo: 'Cliente', valor: esc(c.nombre) },
    { rotulo: 'Fecha del resumen', valor: fechaCorta(cta.emitido_en) },
  ];
  if (c.deposito_nombre) datos.push({ rotulo: 'Sucursal', valor: esc(c.deposito_nombre) });
  if (c.cuit) datos.push({ rotulo: 'CUIT / DNI', valor: esc(c.cuit) });
  if (c.direccion) datos.push({ rotulo: 'Dirección', valor: esc(c.direccion) });
  if (c.telefono) datos.push({ rotulo: 'Teléfono', valor: esc(c.telefono) });

  return `
  <div class="hoja">
    <div class="cabecera">
      <img class="marca" src="assets/logo-marca.svg" alt="">
      <img class="texto" src="assets/logo-texto-blanco.svg" alt="El Manantial — Ferretería y Corralón">
      <div class="datos-local"><strong>Cuenta corriente</strong><br>Ferretería y Corralón</div>
    </div>
    <div class="franja"></div>

    <div class="cuerpo">
      <div class="titulo-fila">
        <h1>Resumen de cuenta</h1>
      </div>

      <div class="datos">
        ${datos.map((d) => `
          <div class="dato">
            <div class="rotulo">${d.rotulo}</div>
            <div class="valor">${d.valor}</div>
          </div>`).join('')}
      </div>

      <h2 class="resumen-subtitulo">Lo que debe hoy</h2>
      <table class="renglones">
        <thead>
          <tr><th>Se lo llevó</th><th>Producto</th><th class="num">Falta pagar</th><th class="num">Precio hoy</th><th class="num">Importe</th></tr>
        </thead>
        <tbody>
          ${pendientes || '<tr><td colspan="5" style="text-align:center;color:#777;padding:18px">No debe nada</td></tr>'}
          ${cta.credito > 0.005 ? `<tr><td></td><td class="descripcion" style="width:auto">Plata que dejó a favor</td><td></td><td></td>
            <td class="num"><strong>− ${plataExacta(cta.credito)}</strong></td></tr>` : ''}
        </tbody>
      </table>

      <div class="total-fila">
        <span class="rotulo">${saldo > 0.005 ? 'Saldo a pagar hoy' : saldo < -0.005 ? 'Saldo a su favor' : 'Saldo'}</span>
        <span class="monto">${plataExacta(Math.abs(saldo))}</span>
      </div>

      ${historia ? `
      <h2 class="resumen-subtitulo">Movimientos${cta.desde ? ' desde el ' + fechaCorta(cta.desde) : ''}</h2>
      <table class="renglones">
        <thead><tr><th>Fecha</th><th>Concepto</th><th class="num">Se llevó</th><th class="num">Pagó</th></tr></thead>
        <tbody>${historia}</tbody>
      </table>` : ''}

      <div class="condiciones">
        <h2>Aclaraciones</h2>
        <ul>
          <li>Lo que se debe en mercadería se calcula con el precio de venta del día (en pesos, con IVA incluido).</li>
          <li>Lo ya pagado no cambia: cada pago cancela mercadería al precio del día en que se hizo.</li>
          <li>Los pagos con cheque quedan sujetos a su acreditación.</li>
          <li>Ante cualquier diferencia, acercate al local con este resumen.</li>
        </ul>
      </div>

      <div class="gracias">Gracias por confiar en El Manantial — Ferretería y Corralón.</div>

      <div class="pie">
        <span>El Manantial · Ferretería y Corralón</span>
        <span>Resumen de cuenta · ${esc(c.nombre)} · ${fechaCorta(cta.emitido_en)}</span>
      </div>
    </div>
  </div>`;
}

/* ---------------- factura electronica:  imprimir.html?factura=ID ---------------- */

// Cada PC recuerda en que papel imprime: hoja A4 o ticketera de 80 mm
const CLAVE_FORMATO = 'manantial_formato_factura';
function formatoGuardado() {
  try { return localStorage.getItem(CLAVE_FORMATO) === 'ticket' ? 'ticket' : 'a4'; } catch (e) { return 'a4'; }
}
function guardarFormato(f) {
  try { localStorage.setItem(CLAVE_FORMATO, f); } catch (e) { /* sin almacenamiento: queda por esta vez */ }
}

let facturaCargada = null;

async function cargarFactura(id, formatoPedido) {
  const hoja = document.getElementById('hoja');
  hoja.innerHTML = '<div class="cargando">Preparando la factura…</div>';
  try {
    const f = await pedir('/facturas/' + encodeURIComponent(id));
    if (f.estado !== 'autorizada') throw new Error('Este comprobante todavía no tiene CAE: no se puede imprimir.');
    document.title = `${f.nombre} ${f.numero_texto} — El Manantial`;
    facturaCargada = f;
    agregarSelectorFormato();
    mostrarFactura(formatoPedido === 'ticket' || formatoPedido === 'a4' ? formatoPedido : formatoGuardado());
  } catch (e) {
    hoja.innerHTML = '<div class="error-hoja">' + esc(e.message) + '</div>';
  }
}

function mostrarFactura(formato) {
  const hoja = document.getElementById('hoja');
  const ticket = formato === 'ticket';
  document.body.classList.toggle('modo-ticket', ticket);
  hoja.innerHTML = ticket ? dibujarTicket(facturaCargada) : dibujarFactura(facturaCargada);
  document.querySelectorAll('.selector-formato button').forEach((b) =>
    b.classList.toggle('activo', b.dataset.formato === formato));

  // El largo del papel del ticket depende de cuantos renglones tenga
  let regla = document.getElementById('regla-pagina');
  if (!regla) {
    regla = document.createElement('style');
    regla.id = 'regla-pagina';
    document.head.appendChild(regla);
  }
  if (ticket) {
    const alto = Math.ceil(hoja.querySelector('.ticket').offsetHeight * 25.4 / 96) + 6;
    regla.textContent = `@page { size: 80mm ${alto}mm; margin: 0; @bottom-right { content: none; } }`;
  } else {
    regla.textContent = '';
  }
}

function agregarSelectorFormato() {
  if (document.querySelector('.selector-formato')) return;
  const barra = document.getElementById('barra');
  const sel = document.createElement('div');
  sel.className = 'selector-formato';
  sel.innerHTML = '<span>Papel:</span>' +
    '<button data-formato="a4">Hoja A4</button>' +
    '<button data-formato="ticket">Ticket 80 mm</button>';
  sel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    guardarFormato(b.dataset.formato);
    mostrarFactura(b.dataset.formato);
  });
  barra.insertBefore(sel, barra.querySelector('.ayuda-barra'));
}

/** La misma factura, angosta, para ticketera termica de 80 mm. */
function dibujarTicket(f) {
  const e = f.emisor;
  const esA = f.letra === 'A';
  const nc = f.clase === 'nota_credito';
  const prueba = f.ambiente !== 'produccion';
  const titulo = nc ? 'Nota de crédito' : 'Factura';
  const linea = '<div class="tk-linea"></div>';

  const renglones = f.items.map((it) => {
    const div = 1 + Number(it.alicuota_iva) / 100;
    const unit = esA ? it.precio_unitario / div : it.precio_unitario;
    const sub = esA ? it.subtotal / div : it.subtotal;
    return `
      <div class="tk-item">
        <div class="tk-desc">${esc(it.descripcion)}</div>
        <div class="tk-fila"><span>${cantidad(it.cantidad)} ${esc(unidadDeRenglon(it))} x ${dosDecimales(unit)}${esA ? ` (${String(it.alicuota_iva).replace('.', ',')} %)` : ''}</span>
          <span>${dosDecimales(sub)}</span></div>
      </div>`;
  }).join('');

  return `
  <div class="ticket">
    ${prueba ? '<div class="tk-prueba">*** SIN VALIDEZ FISCAL · PRUEBA ***</div>' : ''}
    <div class="tk-centro">
      <div class="tk-razon">${esc(e.nombre_fantasia || e.razon_social || '')}</div>
      ${e.nombre_fantasia && e.razon_social ? `<div>${esc(e.razon_social)}</div>` : ''}
      ${e.domicilio ? `<div>${esc(e.domicilio)}</div>` : ''}
      <div>CUIT ${esc(formatoCuit(e.cuit))}</div>
      ${e.iibb ? `<div>Ing. Brutos ${esc(e.iibb)}</div>` : ''}
      ${e.inicio_actividades ? `<div>Inicio de act. ${fechaCorta(e.inicio_actividades)}</div>` : ''}
      <div>${esc(e.condicion_iva)}</div>
    </div>
    ${linea}
    <div class="tk-centro">
      <div class="tk-titulo">${titulo} ${esc(f.letra)} <small>(COD. ${String(f.cbte_tipo).padStart(3, '0')})</small></div>
      <div class="tk-numero">N° ${esc(f.numero_texto)}</div>
      <div>Fecha ${fechaCorta(f.fecha)}</div>
    </div>
    ${linea}
    <div class="tk-receptor">
      <div>${esc(f.receptor_nombre)}</div>
      ${f.doc_tipo !== 99 ? `<div>${esc(f.doc_tipo_texto)} ${esc(f.doc_tipo === 80 ? formatoCuit(f.doc_nro) : f.doc_nro)}</div>` : ''}
      ${String(f.receptor_nombre).toLowerCase() !== String(f.condicion_iva_texto).toLowerCase() ? `<div>${esc(f.condicion_iva_texto)}</div>` : ''}
      ${f.receptor_domicilio ? `<div>${esc(f.receptor_domicilio)}</div>` : ''}
      ${nc && f.asociada ? `<div>Anula: ${esc(f.asociada.nombre)} ${esc(f.asociada.numero_texto)}</div>` : ''}
    </div>
    ${linea}
    ${renglones}
    ${linea}
    ${esA ? `
      <div class="tk-fila"><span>Neto gravado</span><span>${dosDecimales(f.neto)}</span></div>
      ${f.alicuotas.map((a) => `<div class="tk-fila"><span>IVA ${String(a.alicuota).replace('.', ',')} %</span><span>${dosDecimales(a.iva)}</span></div>`).join('')}` : ''}
    <div class="tk-fila tk-total"><span>TOTAL</span><span>${dosDecimales(f.total)}</span></div>
    <div class="tk-chico">Pago: ${esc(f.venta.forma_pago || 'Contado')}</div>
    ${!esA ? `
      ${linea}
      <div class="tk-chico">Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)</div>
      <div class="tk-fila tk-chico"><span>IVA contenido</span><span>${dosDecimales(f.iva)}</span></div>
      <div class="tk-fila tk-chico"><span>Otros imp. nac. indirectos</span><span>$ 0,00</span></div>` : ''}
    ${linea}
    <div class="tk-centro">
      <div class="tk-qr">${f.qr ? qrSvg(f.qr, { tam: 150 }) : ''}</div>
      <div><strong>Comprobante autorizado por ARCA</strong></div>
      <div>CAE ${esc(f.cae)}</div>
      <div>Vto. CAE ${fechaCorta(f.cae_vto)}</div>
      <div class="tk-chico" style="margin-top:6px">Venta N° ${String(f.venta.numero).padStart(3, '0')} · ${esc(f.venta.deposito_nombre)}</div>
      <div style="margin-top:6px">¡Gracias por su compra!</div>
    </div>
  </div>`;
}

function dibujarFactura(f) {
  const e = f.emisor;
  const esA = f.letra === 'A';
  const nc = f.clase === 'nota_credito';
  const prueba = f.ambiente !== 'produccion';
  const codigo = String(f.cbte_tipo).padStart(2, '0');
  const titulo = nc ? 'Nota de crédito' : 'Factura';

  const filas = f.items.map((it) => {
    const div = 1 + Number(it.alicuota_iva) / 100;
    const unit = esA ? it.precio_unitario / div : it.precio_unitario;
    const sub = esA ? it.subtotal / div : it.subtotal;
    return `
    <tr>
      <td class="descripcion">${esc(it.descripcion)}${it.detalle ? `<div class="sku">${esc(it.detalle)}</div>` : ''}</td>
      <td class="num">${cantidad(it.cantidad)} ${esc(unidadDeRenglon(it))}</td>
      <td class="num">${dosDecimales(unit)}</td>
      ${esA ? `<td class="num">${String(it.alicuota_iva).replace('.', ',')} %</td>` : ''}
      <td class="num">${dosDecimales(sub)}</td>
    </tr>`;
  }).join('');

  const totales = esA
    ? `<div class="fe-totales">
        <div><span>Subtotal neto gravado</span><span>${dosDecimales(f.neto)}</span></div>
        ${f.alicuotas.map((a) => `<div><span>IVA ${String(a.alicuota).replace('.', ',')} %</span><span>${dosDecimales(a.iva)}</span></div>`).join('')}
        <div class="fe-total"><span>Total</span><span>${dosDecimales(f.total)}</span></div>
      </div>`
    : `<div class="fe-totales">
        <div class="fe-total"><span>Total</span><span>${dosDecimales(f.total)}</span></div>
        <div class="fe-transparencia">Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)<br>
          IVA contenido: <strong>${dosDecimales(f.iva)}</strong> · Otros impuestos nacionales indirectos: <strong>$ 0,00</strong></div>
      </div>`;

  return `
  <div class="hoja ${prueba ? 'hoja--prueba' : ''}">
    ${prueba ? '<div class="fe-marca-agua">SIN VALIDEZ FISCAL · PRUEBA</div>' : ''}
    <div class="cabecera">
      <img class="marca" src="assets/logo-marca.svg" alt="">
      <img class="texto" src="assets/logo-texto-blanco.svg" alt="El Manantial — Ferretería y Corralón">
      <div class="datos-local"><strong>${esc(f.venta.deposito_nombre)}</strong><br>
        ${f.venta.deposito_direccion ? esc(f.venta.deposito_direccion) + '<br>' : ''}
        ${f.venta.deposito_telefono ? 'Tel. ' + esc(f.venta.deposito_telefono) : ''}</div>
    </div>
    <div class="franja"></div>

    <div class="cuerpo">
      <div class="fe-cab">
        <div class="fe-emisor">
          <div class="fe-razon">${esc(e.razon_social || e.nombre_fantasia || '')}</div>
          ${e.nombre_fantasia && e.razon_social ? `<div>${esc(e.nombre_fantasia)}</div>` : ''}
          ${e.domicilio ? `<div>${esc(e.domicilio)}</div>` : ''}
          <div>${esc(e.condicion_iva)}</div>
        </div>
        <div class="fe-letra"><span>${esc(f.letra)}</span><small>COD. ${codigo}</small></div>
        <div class="fe-comprobante">
          <div class="fe-titulo">${titulo}</div>
          <div class="fe-numero">N° ${esc(f.numero_texto)}</div>
          <div>Fecha: <strong>${fechaCorta(f.fecha)}</strong></div>
          <div>CUIT: ${esc(formatoCuit(e.cuit))}</div>
          ${e.iibb ? `<div>Ing. Brutos: ${esc(e.iibb)}</div>` : ''}
          ${e.inicio_actividades ? `<div>Inicio de actividades: ${fechaCorta(e.inicio_actividades)}</div>` : ''}
        </div>
      </div>

      <div class="datos fe-receptor">
        <div class="dato"><div class="rotulo">${nc ? 'Cliente' : 'Señor/es'}</div><div class="valor">${esc(f.receptor_nombre)}</div></div>
        <div class="dato"><div class="rotulo">Condición frente al IVA</div><div class="valor">${esc(f.condicion_iva_texto)}</div></div>
        ${f.doc_tipo !== 99 ? `<div class="dato"><div class="rotulo">${esc(f.doc_tipo_texto)}</div><div class="valor">${esc(f.doc_tipo === 80 ? formatoCuit(f.doc_nro) : f.doc_nro)}</div></div>` : ''}
        ${f.receptor_domicilio ? `<div class="dato"><div class="rotulo">Domicilio</div><div class="valor">${esc(f.receptor_domicilio)}</div></div>` : ''}
        <div class="dato"><div class="rotulo">Condición de venta</div><div class="valor">${esc(f.venta.forma_pago || 'Contado')}</div></div>
        ${nc && f.asociada ? `<div class="dato"><div class="rotulo">Comprobante que anula</div><div class="valor">${esc(f.asociada.nombre)} ${esc(f.asociada.numero_texto)} del ${fechaCorta(f.asociada.fecha)}</div></div>` : ''}
      </div>

      <table class="renglones fe-renglones">
        <thead><tr>
          <th>Descripción</th><th class="num">Cant.</th>
          <th class="num">${esA ? 'P. unit. neto' : 'P. unitario'}</th>
          ${esA ? '<th class="num">IVA</th>' : ''}
          <th class="num">${esA ? 'Subtotal neto' : 'Subtotal'}</th>
        </tr></thead>
        <tbody>${filas}</tbody>
      </table>

      ${totales}

      <div class="fe-pie">
        <div class="fe-qr">${f.qr ? qrSvg(f.qr, { tam: 116 }) : ''}</div>
        <div class="fe-cae">
          <div class="fe-arca">Comprobante autorizado por ARCA</div>
          <div>CAE N°: <strong>${esc(f.cae)}</strong></div>
          <div>Vencimiento del CAE: <strong>${fechaCorta(f.cae_vto)}</strong></div>
          <div class="fe-chico">Venta interna N° ${String(f.venta.numero).padStart(3, '0')}</div>
        </div>
      </div>

      <div class="pie">
        <span>El Manantial · Ferretería y Corralón</span>
        <span>${titulo} ${esc(f.letra)} ${esc(f.numero_texto)} · Original</span>
      </div>
    </div>
  </div>`;
}

function formatoCuit(c) {
  const d = String(c || '').replace(/\D/g, '');
  return d.length === 11 ? `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}` : d;
}

async function cargar() {
  const parametros = new URLSearchParams(location.search);
  if (parametros.get('cuenta')) return cargarCuenta(parametros.get('cuenta'), parametros.get('desde'));
  if (parametros.get('factura')) return cargarFactura(parametros.get('factura'), parametros.get('formato'));

  const id = parametros.get('id');
  const hoja = document.getElementById('hoja');

  if (!id) {
    hoja.innerHTML = '<div class="error-hoja">No se indicó qué comprobante imprimir.</div>';
    return;
  }

  hoja.innerHTML = '<div class="cargando">Preparando el comprobante…</div>';

  let doc;
  try {
    doc = await pedir('/documentos/' + encodeURIComponent(id));
  } catch (e) {
    hoja.innerHTML = `<div class="error-hoja">${esc(e.message)}</div>`;
    return;
  }

  document.title = (doc.tipo === 'venta' ? 'Venta' : 'Presupuesto') +
    ` N° ${doc.numero_texto} — El Manantial`;
  hoja.innerHTML = dibujar(doc);
}

function dibujar(doc) {
  const esVenta = doc.tipo === 'venta';
  const anulado = doc.estado === 'anulado' || doc.estado === 'anulada';
  const titulo = esVenta ? 'Detalle de venta' : 'Presupuesto';

  const filas = doc.items.map((it) => `
    <tr>
      <td class="descripcion">
        ${esc(it.descripcion)}
        ${it.sku ? `<div class="sku">${esc(it.sku)}</div>` : ''}
      </td>
      <td class="detalle">${esc(it.detalle || '')}</td>
      <td class="num">${cantidad(it.cantidad)} ${esc(unidadDeRenglon(it))}</td>
      <td class="num">${plataExacta(it.precio_unitario)}</td>
      <td class="num">${plataExacta(it.subtotal)}</td>
    </tr>`).join('');

  const datos = [
    { rotulo: 'Cliente', valor: esc(doc.cliente_nombre) },
    { rotulo: 'Fecha', valor: fechaCorta(doc.fecha) },
  ];

  if (esVenta) {
    if (doc.forma_pago) datos.push({ rotulo: 'Forma de pago', valor: esc(doc.forma_pago) });
    if (doc.cuenta && doc.cuenta.entrega) datos.push({ rotulo: 'Entrega', valor: plataExacta(doc.cuenta.entrega) });
    if (doc.responsable) datos.push({ rotulo: 'Atendió', valor: esc(doc.responsable) });
    if (doc.presupuesto) {
      datos.push({ rotulo: 'Presupuesto de origen', valor: 'N° ' + String(doc.presupuesto.numero).padStart(3, '0') });
    }
  } else {
    datos.push({
      rotulo: 'Validez de la oferta',
      valor: `${doc.validez_dias} días desde la fecha de emisión` +
             (doc.fecha ? ` (hasta el ${sumarDias(doc.fecha, doc.validez_dias)})` : ''),
    });
    if (doc.forma_pago) datos.push({ rotulo: 'Formas de pago', valor: esc(doc.forma_pago) });
  }

  const condiciones = esVenta
    ? [
        'Los precios están expresados en pesos argentinos (ARS) e incluyen IVA.',
        'Este documento es un detalle de la mercadería entregada. No reemplaza a la factura.',
        'Los cambios se realizan dentro de los 10 días con este comprobante y la mercadería sin uso.',
        'La mercadería a granel y los materiales cortados a medida no tienen cambio.',
      ]
    : doc.condiciones;

  return `
  <div class="hoja">
    <div class="cabecera">
      <!-- Version horizontal del isologo: simbolo + texto, como en la papeleria -->
      <img class="marca" src="assets/logo-marca.svg" alt="">
      <img class="texto" src="assets/logo-texto-blanco.svg" alt="El Manantial — Ferretería y Corralón">
      <div class="datos-local">
        <strong>${esc(doc.deposito_nombre)}</strong><br>
        ${doc.deposito_direccion ? esc(doc.deposito_direccion) + '<br>' : ''}
        ${doc.deposito_telefono ? 'Tel. ' + esc(doc.deposito_telefono) : ''}
      </div>
    </div>
    <div class="franja"></div>

    <div class="cuerpo">
      <div class="titulo-fila">
        <h1>${esc(titulo)}</h1>
        ${anulado ? '<span class="anulado">Anulado</span>' : ''}
        <span class="numero">N° ${esc(doc.numero_texto)}</span>
      </div>

      <div class="datos">
        ${datos.map((d) => `
          <div class="dato">
            <div class="rotulo">${d.rotulo}</div>
            <div class="valor">${d.valor}</div>
          </div>`).join('')}
      </div>

      <table class="renglones">
        <thead>
          <tr>
            <th>Descripción</th>
            <th>Detalle</th>
            <th class="num">Cant.</th>
            <th class="num">P. unitario</th>
            <th class="num">Subtotal</th>
          </tr>
        </thead>
        <tbody>${filas}</tbody>
      </table>

      <div class="total-fila">
        <span class="rotulo">Total ${esVenta ? 'de la venta' : 'presupuesto'}</span>
        <span class="monto">${plataExacta(doc.total)}</span>
      </div>

      ${doc.observaciones ? `
        <div class="observaciones">
          <strong>Observaciones</strong>
          ${esc(doc.observaciones)}
        </div>` : ''}

      <div class="condiciones">
        <h2>Condiciones y observaciones</h2>
        <ul>${condiciones.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      </div>

      <div class="gracias">Gracias por confiar en El Manantial — Ferretería y Corralón.</div>

      ${esVenta ? `
        <div class="firma">
          <div>Firma del cliente</div>
          <div>Aclaración</div>
        </div>` : ''}

      <div class="pie">
        <span>El Manantial · Ferretería y Corralón · ${esc(doc.deposito_nombre)}</span>
        <span>${esc(titulo)} N° ${esc(doc.numero_texto)} </span>
      </div>
    </div>
  </div>`;
}

cargar();
