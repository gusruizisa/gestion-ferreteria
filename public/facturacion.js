/* ============================================================
   Factura electronica (ARCA)
   - Pantalla "Facturación" (solo el dueño): datos fiscales,
     certificado, prueba de conexión y últimos comprobantes.
   - Modal "Facturar" desde una venta (mostrador y dueño).
   ============================================================ */
'use strict';

const facUI = { pedido: null, prueba: null };

const NOMBRE_AMBIENTE = { homologacion: 'Prueba (homologación)', produccion: 'Real (producción)' };

function opcionesCondicionIva(seleccionada) {
  const lista = (estado.catalogos && estado.catalogos.condiciones_iva) || { 5: 'Consumidor Final', 1: 'IVA Responsable Inscripto', 6: 'Responsable Monotributo', 4: 'IVA Sujeto Exento' };
  // Las de todos los dias primero
  const orden = [5, 1, 6, 4, ...Object.keys(lista).map(Number).filter((n) => ![5, 1, 6, 4].includes(n))];
  return orden.filter((n) => lista[n]).map((n) =>
    `<option value="${n}" ${Number(seleccionada) === n ? 'selected' : ''}>${esc(lista[n])}</option>`).join('');
}

function letraPara(condicion) {
  const a = (estado.catalogos && estado.catalogos.reciben_a) || [1, 6, 13, 16];
  return a.includes(Number(condicion)) ? 'A' : 'B';
}

function etiquetaEstadoFactura(f) {
  const t = { autorizada: ['Autorizada', 'ok'], pendiente: ['Pendiente', 'alerta'], rechazada: ['Rechazada', 'error'] }[f.estado] || [f.estado, ''];
  return `<span class="tag tag--fac-${t[1]}">${t[0]}</span>`;
}

// ---------------- pantalla de configuracion ----------------

async function vistaFacturacion() {
  const [cfg, ultimos] = await Promise.all([api('/facturacion'), api('/facturas?limite=60')]);
  const d = cfg.datos;
  const amb = d.ambiente || 'homologacion';
  const cert = cfg.certificados[amb];
  const real = amb === 'produccion';
  const v = (k) => esc(d[k] ?? '');

  return `
    <div class="fac-estado ${real ? 'fac-estado--real' : ''}">
      <div>
        <div class="fac-estado__rotulo">Ambiente</div>
        <div class="fac-estado__valor">${NOMBRE_AMBIENTE[amb]}</div>
        <div class="fac-estado__nota">${real
          ? 'Las facturas que se emiten tienen validez fiscal.'
          : 'Las facturas de prueba no tienen validez: sirven para probar todo sin riesgo.'}</div>
      </div>
      <div>
        ${cfg.lista_para_facturar
          ? '<span class="tag tag--fac-ok">Lista para facturar</span>'
          : `<div class="fac-estado__rotulo">Falta</div><div class="fac-estado__falta">${cfg.faltantes.map(esc).join(' · ')}</div>`}
      </div>
      <div class="fac-estado__acciones">
        ${real
          ? `<button class="btn btn--fantasma btn--chico" onclick="cambiarAmbiente('homologacion')">Volver a prueba</button>`
          : `<button class="btn btn--primario btn--chico" onclick="cambiarAmbiente('produccion')">Pasar a facturar en serio</button>`}
      </div>
    </div>

    <div class="fac-grilla">
      <div class="panel">
        <div class="panel__cab"><h2>1 · Datos fiscales</h2></div>
        <form id="form-fiscal" class="fac-cuerpo" onsubmit="event.preventDefault(); guardarDatosFiscales()">
          <div id="form-error"></div>
          <div class="campos">
            <div class="campo"><label>CUIT <span class="obligatorio">*</span></label><input type="text" name="cuit" value="${v('cuit')}" inputmode="numeric" placeholder="20-12345678-9"></div>
            <div class="campo"><label>Punto de venta <span class="obligatorio">*</span></label><input type="number" name="punto_venta" min="1" value="${v('punto_venta')}">
              <span class="ayuda">${real ? 'El que creaste en ARCA para "web services". No uses el de la caja registradora.' : 'En prueba sirve cualquiera, por ejemplo 1.'}</span></div>
            <div class="campo campo--ancho"><label>Razón social</label><input type="text" name="razon_social" value="${v('razon_social')}" placeholder="Como figura en ARCA"></div>
            <div class="campo campo--ancho"><label>Nombre de fantasía</label><input type="text" name="nombre_fantasia" value="${v('nombre_fantasia')}" placeholder="El Manantial — Ferretería y Corralón"></div>
            <div class="campo campo--ancho"><label>Domicilio comercial</label><input type="text" name="domicilio" value="${v('domicilio')}"></div>
            <div class="campo"><label>Ingresos Brutos</label><input type="text" name="iibb" value="${v('iibb')}"></div>
            <div class="campo"><label>Inicio de actividades</label><input type="date" name="inicio_actividades" value="${v('inicio_actividades')}"></div>
          </div>
          <div class="fac-pie"><button class="btn btn--primario">Guardar datos</button></div>
        </form>
      </div>

      <div class="panel">
        <div class="panel__cab"><h2>2 · Certificado de ARCA</h2>
          ${cert.instalado ? `<span class="tag tag--fac-ok" style="margin-left:auto">Instalado · vence ${esc(fechaDMA(cert.vence))}</span>` : ''}</div>
        <div class="fac-cuerpo">
          ${cert.error ? `<div class="aviso aviso--error"><span>${esc(cert.error)}</span></div>` : ''}
          <ol class="fac-pasos">
            <li><strong>Generá el pedido.</strong> El sistema crea una clave secreta que no sale de esta PC, y un pedido para ARCA.
              <div style="margin-top:8px"><button class="btn btn--fantasma btn--chico" onclick="generarPedidoCert('${amb}')">${cert.pedido_pendiente ? 'Generar otro pedido' : 'Generar el pedido'}</button>
              ${cert.pedido_pendiente ? `<button class="btn btn--fantasma btn--chico" onclick="descargarPedido('${amb}')">Descargar pedido.csr</button>` : ''}</div>
            </li>
            ${real ? `
            <li>Con tu clave fiscal, entrá a <strong>Administración de Certificados Digitales</strong>, agregá el alias <code>sistema-manantial</code>, subí el <code>pedido.csr</code> y descargá el certificado (<code>.crt</code>).</li>
            <li>En <strong>Administrador de Relaciones de Clave Fiscal</strong> → Nueva relación → ARCA → WebServices → <strong>Facturación Electrónica</strong>, y como representante elegí el certificado <code>sistema-manantial</code>.</li>
            <li>En <strong>Administración de puntos de venta y domicilios</strong> creá un punto de venta del tipo <strong>"RECE para aplicativo y web services"</strong>, y cargá su número arriba.</li>`
            : `
            <li>Con tu clave fiscal, adherí el servicio <strong>WSASS – Autogestión Certificados Homologación</strong> (desde Administrador de Relaciones).</li>
            <li>En WSASS: <strong>Nuevo certificado</strong>, alias <code>sistema-manantial-prueba</code>, pegá el contenido del pedido y copiá el certificado que te da.</li>
            <li>En WSASS: <strong>Crear autorización a servicio</strong> → servicio <code>wsfe</code> para ese alias.</li>`}
            <li><strong>Instalá el certificado</strong> acá abajo (elegí el archivo o pegá el texto).
              <div class="fac-cert">
                <input type="file" id="cert-archivo" accept=".crt,.pem,.cer,.txt">
                <textarea id="cert-texto" rows="3" placeholder="-----BEGIN CERTIFICATE-----"></textarea>
                <button class="btn btn--primario btn--chico" onclick="instalarCert('${amb}')">Instalar certificado</button>
              </div>
            </li>
          </ol>
          ${cert.pedido_pendiente && facUI.pedido && facUI.pedido.ambiente === amb ? `
            <label class="fac-rotulo">Pedido para copiar y pegar en ARCA</label>
            <textarea class="fac-pedido" readonly rows="6" onclick="this.select()">${esc(facUI.pedido.texto)}</textarea>` : ''}
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>3 · Probar la conexión</h2>
        <div class="derecha"><button class="btn btn--fantasma btn--chico" id="btn-probar" onclick="probarArca()">Probar ahora</button></div></div>
      <div class="fac-cuerpo" id="fac-prueba">${dibujarPrueba(facUI.prueba)}</div>
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>Últimos comprobantes</h2><span class="contador">${ultimos.length}</span></div>
      ${ultimos.length ? tablaFacturas(ultimos) : vacio('Todavía no hay facturas en este ambiente',
        'Se factura desde la venta: botón “Facturar”.')}
    </div>`;
}

function fechaDMA(t) {
  // Va directo a la pagina: si no es una fecha, no se muestra
  const f = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(t || ''));
  return f ? `${f[3]}/${f[2]}/${f[1]}` : '';
}

function dibujarPrueba(p) {
  if (!p) return '<p class="fac-gris">Comprueba que ARCA responde, que el certificado entra y qué número sigue en cada tipo de factura.</p>';
  if (p.error) return `<div class="aviso aviso--error"><span>${esc(p.error)}</span></div>`;
  return `<div class="fac-prueba-ok">
    <div><span class="tag tag--fac-ok">ARCA responde</span></div>
    <div><span class="tag tag--fac-ok">Certificado aceptado</span></div>
    ${p.ultimos ? Object.entries(p.ultimos).map(([t, n]) => `<div>${esc(t)}: última emitida <strong>${n}</strong>, sigue la <strong>${n + 1}</strong></div>`).join('') : ''}
  </div>`;
}

function tablaFacturas(lista) {
  return `<div class="tabla-wrap"><table class="tabla">
    <thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th class="num">Total</th><th>Estado</th><th>CAE</th><th></th></tr></thead>
    <tbody>${lista.map((f) => `
      <tr>
        <td style="white-space:nowrap">${fechaDMA(f.fecha)}</td>
        <td class="principal" style="white-space:nowrap">${esc(f.nombre)} ${f.numero_texto ? esc(f.numero_texto) : ''}
          <div class="secundario">Venta N° ${String(f.venta_numero).padStart(3, '0')}</div></td>
        <td>${esc(f.receptor_nombre)}${f.doc_tipo !== 99 ? `<div class="secundario">${esc(f.doc_tipo_texto)} ${esc(f.doc_nro)}</div>` : ''}</td>
        <td class="num" style="font-weight:700">${plata(f.clase === 'nota_credito' ? -f.total : f.total)}</td>
        <td>${etiquetaEstadoFactura(f)}${f.error && f.estado !== 'autorizada' ? `<div class="secundario" style="max-width:260px">${esc(f.error)}</div>` : ''}</td>
        <td style="font-variant-numeric:tabular-nums">${esc(f.cae || '')}</td>
        <td><div class="acciones-celda">
          ${f.estado === 'pendiente' ? `<button class="btn btn--primario btn--chico" onclick="reintentarFactura(${f.id})">Reintentar</button>` : ''}
          ${f.estado === 'autorizada' ? `<button class="btn btn--fantasma btn--chico" onclick="imprimirFactura(${f.id})">Imprimir</button>` : ''}
          ${f.clase === 'factura' && f.estado === 'autorizada' && !f.nota_id && f.venta_estado !== 'anulada'
            ? `<button class="btn btn--peligro btn--chico" onclick="anularFacturaPorError(${f.id})">Anular</button>` : ''}
        </div>${f.nota_id ? '<div class="secundario">Anulada con nota de crédito</div>' : ''}</td>
      </tr>`).join('')}
    </tbody></table></div>`;
}

async function guardarDatosFiscales() {
  try {
    await api('/facturacion', { method: 'PUT', body: JSON.stringify(datosFormulario('#form-fiscal')) });
    await actualizarCatalogosFacturacion();
    toast('Datos fiscales guardados');
    await render();
  } catch (e) {
    $('#form-error').innerHTML = `<div class="aviso aviso--error">${esc(e.message)}</div>`;
  }
}

async function actualizarCatalogosFacturacion() {
  try { estado.catalogos.facturacion = (await api('/catalogos')).facturacion; } catch (e) { /* no es grave */ }
}

async function cambiarAmbiente(amb) {
  const msg = amb === 'produccion'
    ? 'A partir de ahora las facturas van a tener validez fiscal ante ARCA.\n\nAntes tenés que haber instalado el certificado REAL (no el de prueba) y creado el punto de venta "web services".\n\n¿Pasamos a facturar en serio?'
    : 'Las facturas nuevas van a ser de prueba, sin validez. ¿Seguimos?';
  if (!confirm(msg)) return;
  try {
    await api('/facturacion', { method: 'PUT', body: JSON.stringify({ ambiente: amb }) });
    facUI.prueba = null;
    await actualizarCatalogosFacturacion();
    toast(amb === 'produccion' ? 'Listo: ahora se factura en serio' : 'Volviste al ambiente de prueba');
    await render();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function generarPedidoCert(amb) {
  try {
    const r = await api('/facturacion/pedido', { method: 'POST', body: JSON.stringify({ ambiente: amb }) });
    facUI.pedido = { ambiente: amb, texto: r.pedido };
    descargarTexto(r.pedido, amb === 'produccion' ? 'pedido-manantial.csr' : 'pedido-manantial-prueba.csr');
    toast('Pedido generado y descargado');
    await render();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function descargarPedido(amb) {
  try {
    const cfg = await api('/facturacion');
    const texto = cfg.certificados[amb].pedido;
    if (!texto) return toast('No hay pedido generado', 'error');
    facUI.pedido = { ambiente: amb, texto };
    descargarTexto(texto, amb === 'produccion' ? 'pedido-manantial.csr' : 'pedido-manantial-prueba.csr');
    await render();
  } catch (e) {
    toast(e.message, 'error');
  }
}

function descargarTexto(texto, nombre) {
  const url = URL.createObjectURL(new Blob([texto], { type: 'application/pkcs10' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function instalarCert(amb) {
  let texto = $('#cert-texto').value.trim();
  const archivo = $('#cert-archivo').files[0];
  if (!texto && archivo) texto = await archivo.text();
  if (!texto) return toast('Elegí el archivo del certificado o pegá su texto', 'error');
  try {
    await api('/facturacion/certificado', { method: 'POST', body: JSON.stringify({ ambiente: amb, certificado: texto }) });
    facUI.pedido = null;
    await actualizarCatalogosFacturacion();
    toast('Certificado instalado');
    await render();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function probarArca() {
  const b = $('#btn-probar');
  b.disabled = true;
  b.textContent = 'Probando…';
  try {
    facUI.prueba = await api('/facturacion/probar', { method: 'POST', body: '{}' });
  } catch (e) {
    facUI.prueba = { error: e.message };
  }
  $('#fac-prueba').innerHTML = dibujarPrueba(facUI.prueba);
  b.disabled = false;
  b.textContent = 'Probar de nuevo';
}

async function reintentarFactura(id) {
  try {
    const f = await api(`/facturas/${id}/reintentar`, { method: 'POST', body: '{}' });
    toast(f.estado === 'autorizada' ? `${f.nombre} ${f.numero_texto} autorizada` : f.error);
    await render();
  } catch (e) {
    toast(e.message, 'error');
    await render();
  }
}

function imprimirFactura(id) {
  window.open('imprimir.html?factura=' + id, '_blank');
}

// ---------------- facturar una venta ----------------

async function abrirFacturar(docId) {
  const d = await api('/documentos/' + docId);
  const fac = d.facturacion || {};
  const pendiente = (fac.comprobantes || []).find((f) => f.clase === 'factura' && f.estado === 'pendiente');
  // Si quedó una pendiente, se muestran los datos con los que se había pedido
  const c = pendiente ? {
    condicion_iva: pendiente.condicion_iva_receptor,
    cuit: pendiente.doc_nro === '0' ? '' : pendiente.doc_nro,
    direccion: pendiente.receptor_domicilio,
  } : (d.cliente || {});
  const condicion = c.condicion_iva ?? 5;
  const prueba = fac.ambiente !== 'produccion';
  const nombre = (pendiente ? pendiente.receptor_nombre : d.cliente_nombre) || '';
  const aNombreDe = /^consumidor final$/i.test(nombre) ? '' : nombre;

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Facturar la venta N° ${esc(d.numero_texto)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-facturar" class="modal__cuerpo" onsubmit="event.preventDefault(); confirmarFactura(${d.id})">
        <div id="form-error"></div>
        ${prueba ? '<div class="aviso aviso--info"><span>Estás en el ambiente de <strong>prueba</strong>: la factura no tiene validez fiscal.</span></div>' : ''}
        ${pendiente ? '<div class="aviso aviso--info"><span>Esta venta tiene una factura <strong>pendiente</strong> de un intento anterior. Al confirmar, el sistema primero averigua si ARCA ya la había autorizado; si no, la pide con los datos de acá abajo.</span></div>' : ''}
        <div class="fac-letra-fila">
          <div class="fac-letra" id="fac-letra">${letraPara(condicion)}</div>
          <div>
            <div class="fac-total">${plata(d.total)}</div>
            <div class="fac-gris">${esc(d.cliente_nombre)} · ${d.items.length} renglón${d.items.length === 1 ? '' : 'es'}</div>
          </div>
        </div>
        <div class="campos">
          <div class="campo campo--ancho"><label>Condición frente al IVA</label>
            <select name="condicion_iva" onchange="actualizarLetra(this.value)">${opcionesCondicionIva(condicion)}</select></div>
          <div class="campo campo--ancho"><label>CUIT o DNI <span id="doc-obligatorio" class="obligatorio" ${letraPara(condicion) === 'A' ? '' : 'hidden'}>*</span></label>
            <input type="text" name="documento" value="${esc(c.cuit || '')}" inputmode="numeric" placeholder="Opcional para consumidor final"></div>
          <div class="campo campo--ancho"><label>A nombre de</label>
            <input type="text" name="nombre" value="${esc(aNombreDe)}" placeholder="Consumidor final"></div>
          <div class="campo campo--ancho"><label>Domicilio</label>
            <input type="text" name="domicilio" value="${esc(c.direccion || '')}"></div>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" id="btn-facturar" onclick="confirmarFactura(${d.id})">Pedir el CAE a ARCA</button>
      </div>
    </div>`);
}

function actualizarLetra(condicion) {
  const l = letraPara(condicion);
  const el = $('#fac-letra');
  el.textContent = l;
  el.classList.remove('fac-letra--cambio');
  void el.offsetWidth;
  el.classList.add('fac-letra--cambio');
  $('#doc-obligatorio').hidden = l !== 'A';
}

async function confirmarFactura(docId) {
  const b = $('#btn-facturar');
  if (b.disabled) return;
  b.disabled = true;
  b.textContent = 'Esperando a ARCA…';
  const datos = datosFormulario('#form-facturar');
  try {
    const f = await api(`/ventas/${docId}/facturar`, { method: 'POST', body: JSON.stringify(datos) });
    await facturaEmitida(f);
  } catch (e) {
    b.disabled = false;
    b.textContent = e.datos && e.datos.pendiente ? 'Reintentar' : 'Pedir el CAE a ARCA';
    errorEnModal(e.message);
  }
}

async function facturaEmitida(f) {
  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cuerpo" style="text-align:center;padding:34px 26px">
        <div class="tilde-ok"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></div>
        <h2 style="margin:16px 0 6px;font-size:21px">${esc(f.nombre)} autorizada</h2>
        <p style="margin:0 0 4px;color:var(--gris-500);font-size:15px">N° ${esc(f.numero_texto)} · ${esc(f.receptor_nombre)}</p>
        <div style="font-size:32px;font-weight:700;color:var(--naranja);margin:14px 0 6px">${plata(f.total)}</div>
        <p style="margin:0;color:var(--gris-500);font-size:13.5px">CAE ${esc(f.cae)} · vence ${fechaDMA(f.cae_vto)}</p>
        ${f.observaciones ? `<div class="aviso aviso--info" style="margin:14px 0 0;text-align:left"><span>ARCA observó: ${esc(f.observaciones)}</span></div>` : ''}
        <div class="acciones-final">
          <button class="btn btn--primario btn--grande" onclick="imprimirFactura(${f.id}); cerrarModal()">Imprimir la factura</button>
          <button class="btn btn--fantasma btn--grande" onclick="cerrarModal()">Listo</button>
        </div>
      </div>
    </div>`);
  if (estado.vista === 'ventas' || estado.vista === 'facturacion') await render();
}

/** Bloque para el detalle de una venta: sus facturas y el boton. */
function bloqueFacturaDeVenta(d) {
  const fac = d.facturacion;
  if (!fac) return '';
  const vigentes = fac.comprobantes.filter((f) => f.estado !== 'rechazada');
  const anulada = d.estado === 'anulada';
  // Una factura cancelada por su nota de credito ya no cuenta
  const notaDe = (f) => vigentes.find((n) => n.clase === 'nota_credito' && n.factura_asociada_id === f.id);
  const cancelada = (f) => { const n = notaDe(f); return n && n.estado === 'autorizada'; };
  const filas = vigentes.map((f) => {
    const nota = f.clase === 'factura' ? notaDe(f) : null;
    return `
    <div class="fac-mini ${cancelada(f) ? 'fac-mini--anulada' : ''}">
      <div><strong>${esc(f.nombre)}</strong> ${f.numero_texto ? esc(f.numero_texto) : ''} ${etiquetaEstadoFactura(f)}
        ${cancelada(f) ? '<span class="tag tag--doc-anulada">Anulada con nota de crédito</span>' : ''}
        ${f.cae ? `<div class="secundario">CAE ${esc(f.cae)}${f.clase === 'factura' ? ` · ${esc(f.receptor_nombre)}` : ''}</div>` : ''}
        ${f.estado === 'pendiente' && f.error ? `<div class="secundario">${esc(f.error)}</div>` : ''}</div>
      <div class="acciones-celda">
        ${f.estado === 'autorizada' ? `<button class="btn btn--fantasma btn--chico" onclick="imprimirFactura(${f.id})">Imprimir</button>` : ''}
        ${f.estado === 'autorizada' && f.clase === 'factura' && !nota && !anulada && puede('anular')
          ? `<button class="btn btn--peligro btn--chico" onclick="anularFacturaPorError(${f.id}, ${d.id})">Anular factura</button>` : ''}
        ${f.estado === 'pendiente' ? `<button class="btn btn--primario btn--chico" onclick="reintentarDesdeVenta(${f.id}, ${d.id})">Reintentar</button>` : ''}
      </div>
    </div>`;
  }).join('');
  const tieneFactura = vigentes.some((f) => (f.clase === 'factura' && !cancelada(f)) ||
    (f.clase === 'nota_credito' && f.estado === 'pendiente'));
  const huboFactura = vigentes.some((f) => f.clase === 'factura');
  const ultimaRechazada = fac.comprobantes.filter((f) => f.estado === 'rechazada').at(-1);
  return `
    <div class="fac-bloque">
      <div class="grupo-titulo" style="margin:0 0 8px">Factura electrónica${fac.ambiente !== 'produccion' ? ' · prueba' : ''}</div>
      ${filas || `<div class="fac-gris">${anulada ? 'La venta está anulada.' : 'Esta venta todavía no tiene factura.'}</div>`}
      ${!tieneFactura && ultimaRechazada ? `<div class="secundario" style="color:var(--rojo, #b42318)">${anulada ? '' : 'Último intento rechazado: '}${esc(ultimaRechazada.error || '')}</div>` : ''}
      ${!tieneFactura && !anulada ? (fac.habilitada
        ? `<button class="btn btn--primario btn--chico" style="margin-top:8px" onclick="abrirFacturar(${d.id})">${huboFactura ? 'Facturar de nuevo' : 'Facturar'}</button>`
        : `<div class="fac-gris" style="margin-top:6px">${puede('admin') ? 'Para facturar, completá la configuración en <a href="#" onclick="cerrarModal(); ir(\'facturacion\'); return false">Facturación</a>.' : 'La factura electrónica todavía no está configurada.'}</div>`) : ''}
    </div>`;
}

/**
 * Factura hecha por error: ARCA no deja borrarla, se cancela con una nota de
 * credito por el mismo total. La venta y el stock no cambian.
 */
async function anularFacturaPorError(facturaId, docId) {
  const ok = confirm('Se va a emitir una NOTA DE CRÉDITO por el total, que cancela esta factura ante ARCA.\n\n' +
    'La venta y el stock quedan como están. Después podés volver a facturar con los datos correctos.\n\n¿Seguimos?');
  if (!ok) return;
  try {
    const nc = await api(`/facturas/${facturaId}/anular`, { method: 'POST', body: '{}' });
    toast(`${nc.nombre} ${nc.numero_texto} emitida: la factura quedó anulada`);
    if (confirm('¿Imprimís la nota de crédito para el cliente?')) imprimirFactura(nc.id);
  } catch (e) {
    toast(e.message, 'error');
  }
  if (docId && typeof verDocumento === 'function') await verDocumento(docId);
  else await render();
}

async function reintentarDesdeVenta(facturaId, docId) {
  try {
    const f = await api(`/facturas/${facturaId}/reintentar`, { method: 'POST', body: '{}' });
    // Era de una venta anulada y ARCA nunca la tuvo: no hay nada para imprimir
    if (f.estado !== 'autorizada') { toast(f.error); await verDocumento(docId); return; }
    await facturaEmitida(f);
  } catch (e) {
    toast(e.message, 'error');
    if (typeof verDocumento === 'function') await verDocumento(docId);
  }
}
