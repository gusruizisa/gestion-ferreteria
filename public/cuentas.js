/* ============================================================
   Cuentas corrientes: el fiado y las obras.
   Una pantalla para ver quién debe, y la cuenta de cada cliente
   con sus cargos, sus pagos y el saldo que fue quedando.
   ============================================================ */
'use strict';

const cuentasUI = {
  q: '',
  soloDeuda: true,
  datos: null,
  abierta: null,       // la cuenta que se esta mirando en el modal
  tramo: 'todo',
};

function hoyLocal() {
  const d = new Date();
  const dos = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

function fechaCortaAR(texto) {
  // Va directo a la pagina: si no es una fecha, no se muestra
  const f = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(texto || ''));
  return f ? `${f[3]}/${f[2]}/${f[1]}` : '—';
}

/** "$ 1.500,00 a favor" o "$ 1.500,00" en rojo, segun el signo. */
function saldoHtml(saldo, grande = false) {
  const n = Number(saldo) || 0;
  const clase = n > 0.005 ? 'saldo--debe' : n < -0.005 ? 'saldo--favor' : 'saldo--cero';
  const texto = n < -0.005 ? `${plata(-n)} a favor` : plata(n);
  return `<span class="saldo ${clase}${grande ? ' saldo--grande' : ''}">${texto}</span>`;
}

function antiguedadHtml(c) {
  if (!c.debe_desde) return '<span style="color:var(--gris-500)">—</span>';
  const d = c.dias_de_deuda;
  const clase = d > 60 ? 'tag--critico' : d > 30 ? 'tag--reponer' : 'tag--ok';
  const hace = d === 0 ? 'hoy' : d === 1 ? 'ayer' : `hace ${d} días`;
  return `<span class="tag ${clase}">${hace}</span>
    <div class="secundario">${fechaCortaAR(c.debe_desde)}</div>`;
}

// ---------------- listado ----------------

async function cargarCuentas() {
  const p = new URLSearchParams();
  if (cuentasUI.q) p.set('q', cuentasUI.q);
  if (cuentasUI.soloDeuda && !cuentasUI.q) p.set('solo_deuda', '1');
  if (estado.deposito) p.set('deposito', estado.deposito);
  const vale = esElUltimo('cuentas');
  const datos = await api('/cuentas?' + p.toString());
  if (vale() || !cuentasUI.datos) cuentasUI.datos = datos;
  return cuentasUI.datos;
}

async function vistaCuentas() {
  const { totales, por_sucursal: porSucursal } = await cargarCuentas();
  return `
    <div class="kpis">
      <div class="kpi ${totales.a_cobrar ? 'kpi--atencion' : 'kpi--ok'}">
        <div class="kpi__rotulo">Te deben</div>
        <div class="kpi__valor" style="font-size:26px">${plata(totales.a_cobrar)}</div>
        <div class="kpi__nota">${nf(totales.clientes_con_deuda, 0)} cliente${totales.clientes_con_deuda === 1 ? '' : 's'} con saldo</div>
      </div>
      <div class="kpi kpi--ok">
        <div class="kpi__rotulo">Cobrado este mes</div>
        <div class="kpi__valor" style="font-size:26px">${plata(totales.cobrado_este_mes)}</div>
        <div class="kpi__nota">pagos de cuentas corrientes</div>
      </div>
      <div class="kpi kpi--marca">
        <div class="kpi__rotulo">Fiado este mes</div>
        <div class="kpi__valor" style="font-size:26px">${plata(totales.fiado_este_mes)}</div>
        <div class="kpi__nota">lo que se llevaron sin pagar</div>
      </div>
      ${totales.a_favor ? `<div class="kpi">
        <div class="kpi__rotulo">Saldos a favor</div>
        <div class="kpi__valor" style="font-size:26px">${plata(totales.a_favor)}</div>
        <div class="kpi__nota">plata que dejaron adelantada</div>
      </div>` : ''}
    </div>

    ${porSucursal ? `<div class="cc-sucursales">
      ${porSucursal.map((p) => `
        <button class="cc-sucursal" ${p.deposito_id ? `onclick="cambiarDeposito(${p.deposito_id})"` : 'disabled'}>
          <span class="cc-sucursal__nombre">${esc(p.nombre)}</span>
          <strong>${plata(p.a_cobrar)}</strong>
          <small>${nf(p.clientes_con_deuda, 0)} cliente${p.clientes_con_deuda === 1 ? '' : 's'} con saldo${p.a_favor ? ` · ${plata(p.a_favor)} a favor` : ''}</small>
        </button>`).join('')}
    </div>` : ''}

    <div class="filtros">
      <div class="buscador">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="text" id="cc-q" placeholder="Buscar un cliente por nombre, teléfono o CUIT…" value="${esc(cuentasUI.q)}">
      </div>
      <div class="segmentos" id="cc-segmentos">
        <button class="${cuentasUI.soloDeuda ? 'activo' : ''}" data-solo="1">Los que deben</button>
        <button class="${cuentasUI.soloDeuda ? '' : 'activo'}" data-solo="0">Todas las cuentas</button>
      </div>
      <button class="btn btn--primario" style="margin-left:auto" onclick="abrirCliente()">+ Cargar una cuenta corriente</button>
    </div>

    <div class="panel" id="cc-panel">${panelCuentas()}</div>
  `;
}

function panelCuentas() {
  const lista = cuentasUI.datos.cuentas;
  return `
    <div class="panel__cab">
      <h2>${cuentasUI.q ? 'Resultado de la búsqueda' : cuentasUI.soloDeuda ? 'Clientes con saldo' : 'Todas las cuentas'}</h2>
      <span class="contador">${lista.length} cliente${lista.length === 1 ? '' : 's'}</span>
    </div>
    ${lista.length ? `<div class="tabla-wrap"><table class="tabla tabla--clic">
      <thead><tr><th>Cliente</th>${estado.deposito ? '' : '<th>Sucursal</th>'}<th class="num">Debe hoy</th><th>Debe desde</th><th>Último pago</th><th></th></tr></thead>
      <tbody>${filasPorTandas(lista, (c) => `
        <tr onclick="abrirCuenta(${c.id})">
          <td>
            <div class="principal">${esc(c.nombre)}</div>
            <div class="secundario">${[c.telefono, c.cuit].filter(Boolean).map(esc).join(' · ') || 'Sin teléfono cargado'}</div>
          </td>
          ${estado.deposito ? '' : `<td style="white-space:nowrap">${esc(c.deposito_nombre || '—')}</td>`}
          <td class="num">${saldoHtml(c.saldo)}</td>
          <td>${antiguedadHtml(c)}</td>
          <td style="white-space:nowrap;color:var(--gris-700)">${c.ultimo_pago ? fechaCortaAR(c.ultimo_pago) : '<span style="color:var(--gris-500)">Nunca pagó</span>'}</td>
          <td><div class="acciones-celda">
            <button class="btn btn--primario btn--chico" onclick="event.stopPropagation(); abrirPago(${c.id})">Cobrar</button>
            <button class="btn btn--fantasma btn--chico" onclick="event.stopPropagation(); abrirCuenta(${c.id})">Ver cuenta</button>
          </div></td>
        </tr>`)}
      </tbody></table></div>`
    : cuentasUI.q
      ? `<div class="vacio">
          <p>No hay ningún cliente con ese nombre</p>
          <small>Probá con otra parte del nombre, o cargalo ahora.</small>
          <div style="margin-top:16px"><button class="btn btn--primario" onclick="abrirCliente(null, cuentasUI.q)">+ Cargar la cuenta de “${esc(cuentasUI.q)}”</button></div>
        </div>`
      : `<div class="vacio">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          <p>${cuentasUI.soloDeuda ? 'Nadie debe nada' : 'Todavía no hay cuentas corrientes'}</p>
          <small>Una cuenta se abre sola al vender con forma de pago <strong>Cuenta corriente</strong>.<br>
          Para pasar lo que ya tenés anotado en el cuaderno, creá la cuenta y cargale los productos que se llevó.</small>
          <div style="margin-top:18px"><button class="btn btn--primario btn--grande" onclick="abrirCliente()">+ Cargar una cuenta corriente</button></div>
        </div>`}
  `;
}

/** Vuelve a pedir la lista y la dibuja, salvo que mientras tanto se haya pasado a otra pantalla. */
async function repintarCuentas() {
  const turno = turnoRender;
  if (!$('#cc-panel')) return;
  await cargarCuentas();
  const panel = $('#cc-panel');
  if (turno !== turnoRender || !panel) return;
  panel.innerHTML = panelCuentas();
  seguirTandas(panel);
}

function conectarCuentas() {
  let t;
  $('#cc-q')?.addEventListener('input', (e) => {
    clearTimeout(t);
    cuentasUI.q = e.target.value.trim();
    t = setTimeout(repintarCuentas, 220);
  });
  $$('#cc-segmentos button').forEach((b) => b.addEventListener('click', () => {
    cuentasUI.soloDeuda = b.dataset.solo === '1';
    $$('#cc-segmentos button').forEach((x) => x.classList.toggle('activo', x === b));
    repintarCuentas();
  }));
}

// ---------------- la cuenta de un cliente ----------------

const TRAMOS = {
  todo: { rotulo: 'Toda la historia', dias: null },
  d30:  { rotulo: 'Últimos 30 días', dias: 30 },
  d90:  { rotulo: 'Últimos 90 días', dias: 90 },
  anio: { rotulo: 'Este año', dias: 'anio' },
};

function desdeDelTramo(tramo) {
  const t = TRAMOS[tramo] || TRAMOS.todo;
  if (!t.dias) return '';
  if (t.dias === 'anio') return hoyLocal().slice(0, 4) + '-01-01';
  const d = new Date();
  d.setDate(d.getDate() - t.dias);
  const dos = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

async function abrirCuenta(clienteId, tramo = 'todo') {
  cuentasUI.tramo = tramo;
  const desde = desdeDelTramo(tramo);
  let cta;
  try {
    cta = await api(`/clientes/${clienteId}/cuenta` + (desde ? '?desde=' + desde : ''));
  } catch (e) { return toast(e.message, 'error'); }
  cuentasUI.abierta = cta;
  const c = cta.cliente;
  const movs = cta.movimientos.slice().reverse();   // lo ultimo arriba

  montarModal(`
    <div class="modal modal--ancho" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>${esc(c.nombre)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <div class="modal__cuerpo">
        <div id="form-error"></div>

        <div class="cuenta-cabecera">
          <div class="cuenta-saldo ${cta.saldo > 0.005 ? 'cuenta-saldo--debe' : cta.saldo < -0.005 ? 'cuenta-saldo--favor' : ''}">
            <span class="cuenta-saldo__rotulo">${cta.saldo > 0.005 ? 'Debe' : cta.saldo < -0.005 ? 'Tiene a favor' : 'Está al día'}</span>
            <strong data-contar>${plata(Math.abs(cta.saldo))}</strong>
            <small>${cta.debe_desde
              ? `A precio de hoy · lo más viejo sin pagar es ${cta.dias_de_deuda === 0 ? 'de hoy' : `del ${fechaCortaAR(cta.debe_desde)} (hace ${cta.dias_de_deuda} día${cta.dias_de_deuda === 1 ? '' : 's'})`}`
              : 'No tiene nada pendiente'}</small>
          </div>
          <div class="cuenta-datos">
            <div><span>Sucursal</span>${esc(c.deposito_nombre || 'Sin sucursal')}</div>
            <div><span>Teléfono</span>${esc(c.telefono || '—')}</div>
            <div><span>CUIT / DNI</span>${esc(c.cuit || '—')}</div>
            <div><span>Dirección</span>${esc(c.direccion || '—')}</div>
            ${c.observaciones ? `<div><span>Notas</span>${esc(c.observaciones)}</div>` : ''}
            <button class="btn btn--fantasma btn--chico" onclick="abrirCliente(${c.id})">Editar datos</button>
          </div>
        </div>

        <div class="cuenta-acciones">
          <button class="btn btn--primario btn--grande" onclick="abrirPago(${c.id})">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
            Registrar un pago
          </button>
          <button class="btn btn--fantasma btn--grande" onclick="abrirCargo(${c.id})">+ Cargar productos que debe</button>
          <button class="btn btn--fantasma btn--grande" onclick="imprimirCuenta(${c.id})">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
            Imprimir resumen
          </button>
        </div>

        ${tablaPendientes(cta)}

        <div class="cuenta-tramo">
          <div class="grupo-titulo" style="margin:0;border:0;padding:0;width:auto">Historia de la cuenta</div>
          <select onchange="abrirCuenta(${c.id}, this.value)">
            ${Object.entries(TRAMOS).map(([k, t]) => `<option value="${k}" ${k === tramo ? 'selected' : ''}>${t.rotulo}</option>`).join('')}
          </select>
        </div>

        ${movs.length ? `<table class="tabla tabla--encajada tabla--cuenta">
          <thead><tr><th>Fecha</th><th>Concepto</th><th class="num">Se llevó</th><th class="num">Pagó</th><th></th></tr></thead>
          <tbody>
            ${filasPorTandas(movs, (m) => `
            <tr class="${m.anulado ? 'fila--anulada' : ''}">
              <td style="white-space:nowrap">${fechaCortaAR(m.fecha)}</td>
              <td>
                <div class="principal">${esc(m.concepto)}</div>
                ${(m.items || []).some((it) => it.producto_id) ? `<div class="secundario">${m.items.map((it) => `${nf(it.cantidad)} ${esc(it.ingresada_en === 'bulto' ? 'bultos' : abrevUnidad(it.unidad))} ${esc(it.descripcion)} a ${plata(it.precio_original)}`).join(' · ')}</div>` : ''}
                <div class="secundario">${[
                  m.anulado ? `ANULADO por ${m.anulado_por || '—'}: ${m.anulado_motivo || ''}` : null,
                  m.cheque_numero ? `Cheque ${m.cheque_estado === 'rechazado' ? 'RECHAZADO' : 'se cobra el ' + fechaCortaAR(m.cheque_fecha_cobro)}` : null,
                  m.observaciones,
                  m.responsable ? 'Cargó ' + m.responsable : null,
                ].filter(Boolean).map(esc).join(' · ')}</div>
              </td>
              <td class="num">${m.tipo === 'cargo' ? plata(m.importe) : ''}</td>
              <td class="num" style="color:var(--verde)">${m.tipo === 'pago' ? plata(m.importe) : ''}</td>
              <td><div class="acciones-celda">
                ${m.documento_id ? `<button class="btn btn--fantasma btn--chico" onclick="window.open('imprimir.html?id=${m.documento_id}','_blank')">Ver venta</button>` : ''}
                ${!m.anulado && puede('anular') && !(m.tipo === 'cargo' && m.documento_id)
                  ? `<button class="btn btn--peligro btn--chico" onclick="anularMovimientoCuenta(${m.id}, ${c.id})">Anular</button>` : ''}
              </div></td>
            </tr>`)}
          </tbody>
        </table>` : vacio('Sin movimientos en este período', 'Cambiá el período arriba para ver más atrás.')}
      </div>
    </div>
  `);
  contarNumeros($('.modal'));
}

/** Lo que debe HOY, renglon por renglon, con el precio del dia. */
function tablaPendientes(cta) {
  if (!cta.pendientes.length && !(cta.credito > 0.005)) return '';
  const cambio = (p) => p.se_actualiza && Math.abs(p.precio_hoy - p.precio_original) > 0.005;
  return `
    <div class="grupo-titulo" style="margin:18px 0 8px">Lo que debe hoy</div>
    ${cta.pendientes.some(cambio) ? '<div class="aviso aviso--info" style="margin-bottom:10px"><span>Algunos precios cambiaron desde que se los llevó: lo que debe ya está calculado <strong>con el precio de hoy</strong>.</span></div>' : ''}
    <table class="tabla tabla--encajada">
      <thead><tr><th>Se lo llevó</th><th>Producto</th><th class="num">Falta pagar</th><th class="num">Precio hoy</th><th class="num">Debe</th></tr></thead>
      <tbody>
        ${cta.pendientes.map((p) => `
        <tr>
          <td style="white-space:nowrap">${fechaCortaAR(p.fecha)}</td>
          <td><div class="principal">${esc(p.descripcion)}</div>
            ${!p.se_actualiza ? '<div class="secundario">Importe fijo</div>'
              : cambio(p) ? `<div class="secundario">Se lo llevó a ${plata(p.precio_original)}</div>` : ''}</td>
          <td class="num">${p.se_actualiza ? `${nf(p.pendiente)} ${esc(p.unidad === 'bulto' ? 'bultos' : abrevUnidad(p.unidad))}` : ''}</td>
          <td class="num">${p.se_actualiza ? plata(p.precio_hoy) : ''}</td>
          <td class="num"><strong>${plata(p.importe_hoy)}</strong></td>
        </tr>`).join('')}
        ${cta.credito > 0.005 ? `<tr><td></td><td class="principal" style="color:var(--verde)">Plata que dejó a favor</td><td></td><td></td>
          <td class="num" style="color:var(--verde)"><strong>− ${plata(cta.credito)}</strong></td></tr>` : ''}
        <tr style="background:var(--gris-100)"><td colspan="4" class="num principal">${cta.saldo < -0.005 ? 'Tiene a favor' : 'Total que debe hoy'}</td>
          <td class="num" style="font-weight:800;color:var(--naranja-oscuro)">${plata(Math.abs(cta.saldo))}</td></tr>
      </tbody>
    </table>`;
}

function imprimirCuenta(clienteId) {
  const desde = desdeDelTramo(cuentasUI.tramo);
  window.open(`imprimir.html?cuenta=${clienteId}` + (desde ? '&desde=' + desde : ''), '_blank');
}

async function refrescarDespuesDeCuenta(clienteId) {
  await render();
  if (clienteId) await abrirCuenta(clienteId, cuentasUI.tramo);
}

// ---------------- registrar un pago ----------------

async function abrirPago(clienteId) {
  let cta;
  try { cta = await api(`/clientes/${clienteId}/cuenta`); }
  catch (e) { return toast(e.message, 'error'); }
  const c = cta.cliente;
  const debe = cta.saldo > 0.005 ? cta.saldo : 0;

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Cobrar a ${esc(c.nombre)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-pago" class="modal__cuerpo" onsubmit="event.preventDefault(); guardarPago(${c.id})">
        <div id="form-error"></div>
        <div class="pago-debe">
          <span>${debe ? 'Debe en total' : cta.saldo < -0.005 ? 'Tiene a favor' : 'No debe nada'}</span>
          ${saldoHtml(cta.saldo, true)}
        </div>
        <div class="campos">
          <div class="campo campo--ancho campo--grande">
            <label>¿Cuánto paga? <span class="obligatorio">*</span></label>
            <div class="con-boton">
              <input type="number" name="importe" id="pago-importe" step="0.01" min="0.01" inputmode="decimal" required autofocus>
              ${debe ? `<button type="button" class="btn btn--fantasma" onclick="document.getElementById('pago-importe').value='${debe.toFixed(2)}'; actualizarRestoPago(${cta.saldo})">Paga todo</button>` : ''}
            </div>
            <span class="ayuda" id="pago-resto"></span>
          </div>
          <div class="campo">
            <label>¿Cómo paga?</label>
            <select name="forma_pago" id="pago-forma">
              ${cta.formas_de_pago.map((f) => `<option>${esc(f)}</option>`).join('')}
            </select>
          </div>
          <div class="campo">
            <label>Fecha</label>
            <input type="date" name="fecha" value="${hoyLocal()}" max="${hoyLocal()}">
          </div>
        </div>
        <div class="campos pago-cheque" id="pago-cheque" hidden>
          <div class="grupo-titulo campo--ancho" style="margin:6px 0 0">Datos del cheque · queda cargado también en Cheques</div>
          <div class="campo"><label>Número <span class="obligatorio">*</span></label><input type="text" name="ch_numero" inputmode="numeric"></div>
          <div class="campo"><label>Banco <span class="obligatorio">*</span></label><input type="text" name="ch_banco" list="lista-bancos-pago">
            <datalist id="lista-bancos-pago"><option>Macro</option><option>Nación</option><option>Galicia</option><option>Santander</option><option>BBVA</option><option>Tucumán</option><option>Credicoop</option><option>Supervielle</option></datalist></div>
          <div class="campo"><label>Se cobra el <span class="obligatorio">*</span></label><input type="date" name="ch_fecha_cobro" value="${hoyLocal()}"></div>
          <div class="campo"><label>Lo firma</label><input type="text" name="ch_contraparte" placeholder="${esc(c.nombre)}"></div>
        </div>
        <div class="campo" style="margin-top:13px">
          <label>Observaciones</label>
          <input type="text" name="observaciones" placeholder="Opcional: quién lo trajo, a cuenta de qué obra…">
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario btn--grande" id="pago-boton" onclick="guardarPago(${c.id})">Registrar el pago</button>
      </div>
    </div>
  `);

  $('#pago-forma').addEventListener('change', (e) => { $('#pago-cheque').hidden = e.target.value !== 'Cheque'; });
  $('#pago-importe').addEventListener('input', () => actualizarRestoPago(cta.saldo));
}

function actualizarRestoPago(saldo) {
  const v = Number($('#pago-importe').value) || 0;
  const resto = Math.round((saldo - v) * 100) / 100;
  $('#pago-resto').textContent = !v ? ''
    : resto > 0.005 ? `Después de este pago va a deber ${plata(resto)}`
    : resto < -0.005 ? `Le van a quedar ${plata(-resto)} a favor`
    : 'Con este pago queda al día';
}

async function guardarPago(clienteId) {
  const d = datosFormulario('#form-pago');
  if (!(Number(d.importe) > 0)) return errorEnModal('Poné cuánto paga');
  const cuerpo = {
    importe: Number(d.importe), forma_pago: d.forma_pago, fecha: d.fecha,
    observaciones: d.observaciones, deposito_id: estado.deposito || null,
  };
  if (d.forma_pago === 'Cheque') {
    cuerpo.cheque = { numero: d.ch_numero, banco: d.ch_banco, fecha_cobro: d.ch_fecha_cobro, contraparte: d.ch_contraparte };
  }
  const boton = $('#pago-boton');
  boton.disabled = true;
  try {
    const r = await api(`/clientes/${clienteId}/pagos`, { method: 'POST', body: JSON.stringify(cuerpo) });
    cerrarModal();
    toast(r.saldo > 0.005 ? `Pago registrado. ${r.cliente.nombre} queda debiendo ${plata(r.saldo)}`
      : r.saldo < -0.005 ? `Pago registrado. ${r.cliente.nombre} queda con ${plata(-r.saldo)} a favor`
      : `Pago registrado. ${r.cliente.nombre} quedó al día`);
    await refrescarDespuesDeCuenta(estado.vista === 'cuentas' ? clienteId : null);
  } catch (e) {
    boton.disabled = false;
    errorEnModal(e.message);
  }
}

/** Desde el menu "Más": elegir el cliente y cobrarle, sin pasar por la lista. */
async function abrirCobroRapido() {
  let datos;
  try { datos = await api('/cuentas?solo_deuda=1'); }
  catch (e) { return toast(e.message, 'error'); }
  if (!datos.cuentas.length) return toast('Ningún cliente tiene saldo pendiente');

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>¿A quién le cobrás?</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <div class="modal__cuerpo">
        <input type="text" id="cobro-q" placeholder="Escribí el nombre…" style="width:100%;font-size:16px;padding:12px 14px" autofocus>
        <div class="lista-cobro" id="cobro-lista"></div>
      </div>
    </div>
  `);
  const pintar = () => {
    const q = $('#cobro-q').value.trim().toLowerCase();
    const lista = datos.cuentas.filter((c) => !q || c.nombre.toLowerCase().includes(q)).slice(0, 30);
    $('#cobro-lista').innerHTML = lista.length ? lista.map((c) => `
      <button class="resultado" onclick="abrirPago(${c.id})">
        <div class="resultado__nombre">${esc(c.nombre)}</div>
        <div class="resultado__datos">${c.debe_desde ? 'Debe desde el ' + fechaCortaAR(c.debe_desde) : ''}</div>
        <div class="resultado__precio">${plata(c.saldo)}</div>
      </button>`).join('') : '<div class="resultado resultado--vacio">Nadie con ese nombre debe plata</div>';
  };
  $('#cobro-q').addEventListener('input', pintar);
  pintar();
}

// ---------------- cargar productos que debe ----------------
// La deuda se carga con productos: lo que debe sale del precio del dia y se
// actualiza solo cuando sube el precio. Lo que no es un producto (un flete,
// un saldo viejo en pesos) va como renglon de importe fijo.

const cargoUI = { clienteId: null, productos: [], renglones: [], nueva: false };

async function abrirCargo(clienteId, { nueva = false } = {}) {
  let cta;
  try {
    [cta, cargoUI.productos] = await Promise.all([api(`/clientes/${clienteId}/cuenta`), traerCatalogo(0)]);
  } catch (e) { return toast(e.message, 'error'); }
  Object.assign(cargoUI, { clienteId, renglones: [], nueva });
  const c = cta.cliente;

  montarModal(`
    <div class="modal" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>${nueva ? 'Cuenta creada · ¿qué debe?' : 'Cargar productos que debe'} · ${esc(c.nombre)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <div class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="aviso aviso--info"><span>Cargá <strong>los productos</strong> que se llevó. Lo que debe se calcula con el
          <strong>precio del día</strong>: si sube el precio, sube la deuda sola. Esto no descuenta stock (es para pasar el cuaderno).
          Si se lleva mercadería ahora, hacé una <strong>venta</strong> en cuenta corriente.</span></div>

        ${casilleroBuscador('cargo-buscar', 'Escribí el producto que se llevó…', 'autofocus')}

        <div id="cargo-renglones" style="margin-top:12px"></div>

        <button class="btn btn--fantasma" style="margin-top:10px" onclick="agregarCargoFijo()">
          + Otra cosa con importe fijo (flete, un saldo viejo en pesos)
        </button>

        <div class="campos" style="margin-top:16px">
          <div class="campo">
            <label>¿Cuándo se lo llevó?</label>
            <input type="date" id="cargo-fecha" value="${hoyLocal()}" max="${hoyLocal()}">
            <span class="ayuda">Si es deuda vieja del cuaderno, poné la fecha de entonces.</span>
          </div>
          <div class="campo"><label>Observaciones</label><input type="text" id="cargo-obs" placeholder="Opcional: obra, quién retiró…"></div>
        </div>
      </div>
      <div class="modal__pie">
        <div class="cargo-total" id="cargo-total"></div>
        <button class="btn btn--fantasma" onclick="abrirCuenta(${clienteId}, cuentasUI.tramo)">${nueva ? 'Ahora no' : 'Volver'}</button>
        <button class="btn btn--primario" id="cargo-boton" onclick="guardarCargo()">Cargar a la cuenta</button>
      </div>
    </div>`);

  conectarBuscador($('#cargo-buscar'), {
    lista: () => cargoUI.productos,
    derecha: (p) => (Number(p.precio_venta) > 0 ? plata(p.precio_venta) : '<span style="color:var(--rojo)">Sin precio</span>'),
    alElegir: (p) => agregarCargoProducto(p.producto_id),
  });
  pintarCargo();
}

function agregarCargoProducto(id) {
  const p = cargoUI.productos.find((x) => x.producto_id === id);
  if (!p) return;
  if (!(Number(p.precio_venta) > 0)) return toast(`"${p.nombre}" no tiene precio de venta: cargalo primero en la ficha del producto`, 'error');
  const ya = cargoUI.renglones.find((r) => r.producto_id === id);
  if (ya) ya.cantidad += 1;
  else cargoUI.renglones.push({ producto_id: id, descripcion: p.nombre, unidad: p.unidad, cantidad: 1, precio: Number(p.precio_venta) });
  $('#cargo-buscar').value = '';
  pintarCargo();
  $('#cargo-buscar').focus();
}

function agregarCargoFijo() {
  cargoUI.renglones.push({ producto_id: null, descripcion: '', unidad: 'un', cantidad: 1, precio: 0 });
  pintarCargo();
  const campos = $$('#cargo-renglones .cargo-fijo-desc');
  if (campos.length) campos[campos.length - 1].focus();
}

function cambiarRenglonCargo(i, campo, valor) {
  const r = cargoUI.renglones[i];
  if (!r) return;
  r[campo] = campo === 'descripcion' ? valor : Number(valor) || 0;
  actualizarTotalCargo();
}

function quitarRenglonCargo(i) {
  cargoUI.renglones.splice(i, 1);
  pintarCargo();
}

function pintarCargo() {
  const caja = $('#cargo-renglones');
  if (!caja) return;
  caja.innerHTML = cargoUI.renglones.length ? `
    <table class="tabla tabla--encajada">
      <thead><tr><th>Qué se llevó</th><th class="num">Cantidad</th><th class="num">Precio hoy</th><th class="num">Subtotal</th><th></th></tr></thead>
      <tbody>${cargoUI.renglones.map((r, i) => r.producto_id ? `
        <tr>
          <td><div class="principal">${esc(r.descripcion)}</div><div class="secundario">Se actualiza con el precio</div></td>
          <td class="num" style="white-space:nowrap"><input type="number" class="cargo-cant" min="0.01" step="any" value="${r.cantidad}" oninput="cambiarRenglonCargo(${i}, 'cantidad', this.value)"> ${esc(abrevUnidad(r.unidad))}</td>
          <td class="num">${plata(r.precio)}</td>
          <td class="num" id="cargo-sub-${i}"><strong>${plata(r.cantidad * r.precio)}</strong></td>
          <td><button class="btn btn--fantasma btn--chico" onclick="quitarRenglonCargo(${i})">Quitar</button></td>
        </tr>` : `
        <tr>
          <td><input type="text" class="cargo-fijo-desc" placeholder="Flete, saldo viejo…" value="${esc(r.descripcion)}" oninput="cambiarRenglonCargo(${i}, 'descripcion', this.value)">
            <div class="secundario">Importe fijo: no se actualiza</div></td>
          <td class="num">—</td>
          <td class="num"><input type="number" class="cargo-cant cargo-importe" min="0.01" step="0.01" placeholder="Importe" value="${r.precio || ''}" oninput="cambiarRenglonCargo(${i}, 'precio', this.value)"></td>
          <td class="num" id="cargo-sub-${i}"><strong>${plata(r.precio)}</strong></td>
          <td><button class="btn btn--fantasma btn--chico" onclick="quitarRenglonCargo(${i})">Quitar</button></td>
        </tr>`).join('')}
      </tbody>
    </table>` : '<div class="fac-gris" style="padding:6px 2px">Todavía no cargaste nada. Buscá arriba el primer producto.</div>';
  actualizarTotalCargo();
}

function actualizarTotalCargo() {
  let total = 0;
  cargoUI.renglones.forEach((r, i) => {
    const sub = r.producto_id ? r.cantidad * r.precio : r.precio;
    total += sub;
    const celda = $('#cargo-sub-' + i);
    if (celda) celda.innerHTML = `<strong>${plata(sub)}</strong>`;
  });
  const t = $('#cargo-total');
  if (t) t.innerHTML = cargoUI.renglones.length ? `Total hoy: <strong>${plata(total)}</strong>` : '';
}

async function guardarCargo() {
  if (!cargoUI.renglones.length) return errorEnModal('Cargá al menos un producto de lo que se llevó');
  for (const r of cargoUI.renglones) {
    if (r.producto_id && !(r.cantidad > 0)) return errorEnModal(`Poné la cantidad de "${r.descripcion}"`);
    if (!r.producto_id && (!r.descripcion.trim() || !(r.precio > 0))) return errorEnModal('Al renglón de importe fijo le falta qué es o el importe');
  }
  const boton = $('#cargo-boton');
  boton.disabled = true;
  try {
    const r = await api(`/clientes/${cargoUI.clienteId}/cargos`, {
      method: 'POST',
      body: JSON.stringify({
        fecha: $('#cargo-fecha').value,
        observaciones: $('#cargo-obs').value,
        deposito_id: estado.deposito || null,
        items: cargoUI.renglones.map((x) => (x.producto_id
          ? { producto_id: x.producto_id, cantidad: x.cantidad }
          : { descripcion: x.descripcion, cantidad: 1, precio_unitario: x.precio })),
      }),
    });
    toast(r.saldo > 0.005 ? `Cargado. Ahora debe ${plata(r.saldo)}` : 'Cargado a la cuenta');
    await refrescarDespuesDeCuenta(cargoUI.clienteId);
  } catch (e) {
    boton.disabled = false;
    errorEnModal(e.message);
  }
}

async function anularMovimientoCuenta(id, clienteId) {
  const motivo = prompt('¿Por qué se anula este movimiento? Queda anotado en la cuenta.');
  if (motivo === null) return;
  if (!motivo.trim()) return toast('Hay que anotar el motivo', 'error');
  try {
    await api(`/cuentas/movimientos/${id}/anular`, { method: 'POST', body: JSON.stringify({ motivo }) });
    toast('Movimiento anulado');
    await refrescarDespuesDeCuenta(clienteId);
  } catch (e) {
    errorEnModal(e.message);
  }
}

// ---------------- alta y edición de clientes ----------------

async function abrirCliente(id = null, nombreSugerido = '') {
  let c = { nombre: nombreSugerido || '', telefono: '', cuit: '', email: '', direccion: '', observaciones: '', deposito_id: estado.deposito || null };
  if (id) {
    c = cuentasUI.abierta && cuentasUI.abierta.cliente.id === id
      ? cuentasUI.abierta.cliente
      : (await api(`/clientes/${id}/cuenta`)).cliente;
  }
  const v = (k) => esc(c[k] ?? '');

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>${id ? 'Datos del cliente' : 'Cargar una cuenta corriente'}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-cliente" class="modal__cuerpo" onsubmit="event.preventDefault(); guardarCliente(${id})">
        <div id="form-error"></div>
        <div class="campos">
          <div class="campo campo--ancho">
            <label>Nombre o razón social <span class="obligatorio">*</span></label>
            <input type="text" name="nombre" value="${v('nombre')}" required autofocus>
          </div>
          <div class="campo campo--ancho">
            <label>Sucursal <span class="obligatorio">*</span></label>
            <select name="deposito_id" required>
              <option value="">Elegí de qué sucursal es el cliente…</option>
              ${estado.catalogos.depositos.map((d) => `<option value="${d.id}" ${Number(c.deposito_id) === d.id ? 'selected' : ''}>${esc(d.nombre)}</option>`).join('')}
            </select>
            <span class="ayuda">Cada local tiene sus clientes: así se ve cuánto le deben a cada uno.</span>
          </div>
          <div class="campo"><label>Teléfono</label><input type="text" name="telefono" value="${v('telefono')}" inputmode="tel"></div>
          <div class="campo"><label>CUIT / DNI</label><input type="text" name="cuit" value="${v('cuit')}"></div>
          <div class="campo campo--ancho"><label>Condición frente al IVA</label>
            <select name="condicion_iva">${opcionesCondicionIva(c.condicion_iva ?? 5)}</select>
            <span class="ayuda">Define si se le hace factura A o B.</span></div>
          <div class="campo campo--ancho"><label>Dirección u obra</label><input type="text" name="direccion" value="${v('direccion')}"></div>
          <div class="campo campo--ancho"><label>Notas</label><input type="text" name="observaciones" value="${v('observaciones')}" placeholder="Quién retira, hasta cuánto se le fía…"></div>
          ${id ? '' : `
          <div class="aviso aviso--info campo--ancho" style="margin:4px 0 0"><span>Después de crearla, cargás <strong>los productos</strong>
            que debe. El importe sale del precio del día y se actualiza solo si sube el precio.</span></div>`}
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="${id ? `abrirCuenta(${id}, cuentasUI.tramo)` : 'cerrarModal()'}">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarCliente(${id})">${id ? 'Guardar' : 'Crear la cuenta'}</button>
      </div>
    </div>
  `);
}

async function guardarCliente(id) {
  const d = datosFormulario('#form-cliente');
  if (!d.nombre?.trim()) return errorEnModal('El nombre es obligatorio');
  if (!d.deposito_id) return errorEnModal('Elegí de qué sucursal es el cliente');
  try {
    let cliente;
    if (id) {
      cliente = await api('/clientes/' + id, { method: 'PUT', body: JSON.stringify(d) });
    } else {
      cliente = await api('/clientes', { method: 'POST', body: JSON.stringify(d) });
    }
    cuentasUI.abierta = null;
    cerrarModal();
    toast(id ? 'Datos guardados' : 'Cuenta corriente creada');
    if (!id) { cuentasUI.soloDeuda = false; }
    await render();
    if (id) await abrirCuenta(cliente.id, 'todo');
    else await abrirCargo(cliente.id, { nueva: true });
  } catch (e) {
    errorEnModal(e.message);
  }
}
