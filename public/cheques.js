/* ============================================================
   Movimientos de cheques + calendario de fechas de cobro.
   ============================================================ */
'use strict';

const chequera = {
  anio: new Date().getFullYear(),
  mes: new Date().getMonth() + 1,
  filtro: { tipo: '', estado: '', q: '' },
  diaAbierto: null,
};

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DIAS_SEMANA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

const ROTULO_ESTADO_CHEQUE = {
  en_cartera: 'En cartera', depositado: 'Depositado', cobrado: 'Cobrado',
  endosado: 'Endosado', rechazado: 'Rechazado', entregado: 'Entregado',
  debitado: 'Debitado', anulado: 'Anulado',
};

function hoyISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fechaLinda(iso) {
  // Va directo a la pagina: si no es una fecha, no se muestra
  const f = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return f ? `${f[3]}/${f[2]}/${f[1]}` : '—';
}

// ---------------- vista principal ----------------

const pedirMes = () => api(`/cheques/calendario?anio=${chequera.anio}&mes=${chequera.mes}`);
const nombreDelMes = () => `${MESES[chequera.mes - 1]} ${chequera.anio}`;
const pedirListaDeCheques = () => listaLarga('/cheques', chequera.filtro);

async function vistaCheques() {
  const [resumen, calendario, lista] = await Promise.all([
    api('/cheques/resumen'),
    pedirMes(),
    pedirListaDeCheques(),
  ]);

  return `
    <div class="kpis">
      <div class="kpi kpi--ok">
        <div class="kpi__rotulo">A cobrar</div>
        <div class="kpi__valor" style="font-size:25px">${plata(resumen.a_cobrar)}</div>
        <div class="kpi__nota">${resumen.cant_a_cobrar} cheque${resumen.cant_a_cobrar === 1 ? '' : 's'} de clientes en cartera</div>
      </div>
      <div class="kpi kpi--atencion">
        <div class="kpi__rotulo">A pagar</div>
        <div class="kpi__valor" style="font-size:25px">${plata(resumen.a_pagar)}</div>
        <div class="kpi__nota">${resumen.cant_a_pagar} cheque${resumen.cant_a_pagar === 1 ? '' : 's'} propios entregados</div>
      </div>
      <div class="kpi ${resumen.vencidos_cantidad ? 'kpi--alerta' : 'kpi--ok'}">
        <div class="kpi__rotulo">Vencidos sin resolver</div>
        <div class="kpi__valor">${resumen.vencidos_cantidad}</div>
        <div class="kpi__nota">${resumen.vencidos_cantidad ? plata(resumen.vencidos_importe) + ' — pasó la fecha y siguen pendientes' : 'ninguno atrasado'}</div>
      </div>
      <div class="kpi ${resumen.cant_rechazados ? 'kpi--alerta' : ''}">
        <div class="kpi__rotulo">Rechazados</div>
        <div class="kpi__valor">${resumen.cant_rechazados}</div>
        <div class="kpi__nota">${resumen.cant_rechazados ? plata(resumen.rechazados) : 'ninguno'}</div>
      </div>
    </div>

    <div class="panel">
      <div class="panel__cab">
        <h2>Calendario de cobros y débitos</h2>
        <div class="derecha navegador-mes">
          <button class="btn btn--fantasma btn--chico" onclick="moverMes(-1)">‹</button>
          <span class="mes-actual">${nombreDelMes()}</span>
          <button class="btn btn--fantasma btn--chico" onclick="moverMes(1)">›</button>
          <button class="btn btn--fantasma btn--chico" onclick="mesDeHoy()">Hoy</button>
        </div>
      </div>
      <div id="cheques-mes">${dibujarCalendario(calendario)}</div>
      <div class="leyenda-calendario">
        <span><i class="punto punto--entra"></i> Entra plata (cheques de clientes)</span>
        <span><i class="punto punto--sale"></i> Sale plata (cheques propios)</span>
        <span><i class="punto punto--vencido"></i> Pasó la fecha y sigue pendiente</span>
      </div>
    </div>

    <div class="panel">
      <div class="panel__cab">
        <h2>Todos los cheques</h2>
        <span class="contador" id="cheques-cuantos">${lista.total}</span>
        <div class="derecha">
          <select onchange="filtrarCheques('tipo', this.value)">
            <option value="">Recibidos y emitidos</option>
            <option value="recibido" ${chequera.filtro.tipo === 'recibido' ? 'selected' : ''}>Solo recibidos</option>
            <option value="emitido"  ${chequera.filtro.tipo === 'emitido' ? 'selected' : ''}>Solo emitidos</option>
          </select>
          <button class="btn btn--primario btn--chico" onclick="abrirCheque()">+ Cargar cheque</button>
        </div>
      </div>
      <div id="cheques-lista">${listaDeCheques(lista)}</div>
    </div>
  `;
}

const listaDeCheques = (lista) => (lista.length ? tablaCheques(lista)
  : vacio('Todavía no hay cheques cargados', 'Tocá “Cargar cheque” para agregar el primero.'));

// ---------------- calendario ----------------

/** Cambia solo el mes del calendario: el resto de la pantalla no se vuelve a pedir. */
async function pintarMes() {
  const vale = esElUltimo('mes');
  $('.mes-actual').textContent = nombreDelMes();
  try {
    const mes = await pedirMes();
    const caja = $('#cheques-mes');
    if (vale() && caja) caja.innerHTML = dibujarCalendario(mes);
  } catch (e) { toast(e.message, 'error'); }
}

function dibujarCalendario(cal) {
  const porFecha = {};
  for (const d of cal.dias) porFecha[d.fecha] = d;

  const hoy = hoyISO();
  const celdas = [];

  // Huecos hasta el primer día del mes
  for (let i = 0; i < cal.dia_semana_del_1; i++) {
    celdas.push('<div class="dia dia--fuera"></div>');
  }

  for (let d = 1; d <= cal.dias_en_el_mes; d++) {
    const iso = `${cal.anio}-${String(cal.mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const info = porFecha[iso];
    const esHoy = iso === hoy;
    const vencido = info && info.pendientes > 0 && iso < hoy;

    const clases = ['dia'];
    if (esHoy) clases.push('dia--hoy');
    if (info) clases.push('dia--con-cheques');
    if (vencido) clases.push('dia--vencido');

    celdas.push(`
      <div class="${clases.join(' ')}" ${info ? `onclick="verDia('${iso}')"` : ''}>
        <div class="dia__numero">${d}</div>
        ${info ? `
          <div class="dia__montos">
            ${info.entra > 0 ? `<span class="monto monto--entra">+${plataCorta(info.entra)}</span>` : ''}
            ${info.sale > 0 ? `<span class="monto monto--sale">−${plataCorta(info.sale)}</span>` : ''}
          </div>
          <div class="dia__cantidad">${info.cantidad} cheque${info.cantidad === 1 ? '' : 's'}</div>
        ` : ''}
      </div>`);
  }

  const totalEntra = cal.dias.reduce((a, d) => a + d.entra, 0);
  const totalSale = cal.dias.reduce((a, d) => a + d.sale, 0);

  return `
    <div class="calendario">
      <div class="calendario__semana">
        ${DIAS_SEMANA.map((d) => `<div class="calendario__rotulo">${d}</div>`).join('')}
      </div>
      <div class="calendario__grilla">${celdas.join('')}</div>
      ${(totalEntra || totalSale) ? `
        <div class="calendario__totales">
          <span>En el mes entra <strong class="entra">${plata(totalEntra)}</strong></span>
          <span>y sale <strong class="sale">${plata(totalSale)}</strong></span>
          <span class="saldo">Saldo del mes:
            <strong class="${totalEntra - totalSale >= 0 ? 'entra' : 'sale'}">${plata(totalEntra - totalSale)}</strong>
          </span>
        </div>` : '<div class="calendario__totales"><span>No hay cheques con fecha en este mes.</span></div>'}
    </div>`;
}

/** $ 1.250.000 -> $ 1,25 M para que entre en la celda del día */
function plataCorta(n) {
  const x = Number(n) || 0;
  if (x >= 1000000) return '$' + enTexto(x / 1000000, 0, 1) + 'M';
  if (x >= 1000) return '$' + enTexto(x / 1000, 0, 0) + 'k';
  return '$' + enTexto(x, 0, 0);
}

function moverMes(delta) {
  let m = chequera.mes + delta;
  let a = chequera.anio;
  if (m < 1) { m = 12; a--; }
  if (m > 12) { m = 1; a++; }
  chequera.mes = m;
  chequera.anio = a;
  pintarMes();
}

function mesDeHoy() {
  const d = new Date();
  chequera.anio = d.getFullYear();
  chequera.mes = d.getMonth() + 1;
  pintarMes();
}

async function verDia(iso) {
  const cheques = await api('/cheques?' + new URLSearchParams({ desde: iso, hasta: iso }).toString());
  const entra = cheques.filter((c) => c.mueve_plata && c.tipo === 'recibido').reduce((a, c) => a + Number(c.importe), 0);
  const sale = cheques.filter((c) => c.mueve_plata && c.tipo === 'emitido').reduce((a, c) => a + Number(c.importe), 0);

  montarModal(`
    <div class="modal" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Cheques del ${fechaLinda(iso)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <div class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="resumen-dia">
          <div><span>Entra</span><strong class="entra">${plata(entra)}</strong></div>
          <div><span>Sale</span><strong class="sale">${plata(sale)}</strong></div>
          <div><span>Saldo</span><strong class="${entra - sale >= 0 ? 'entra' : 'sale'}">${plata(entra - sale)}</strong></div>
        </div>
        ${tablaCheques(cheques, true)}
      </div>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cerrar</button>
      </div>
    </div>
  `);
}

// ---------------- tabla ----------------

function tablaCheques(lista, encajada = false) {
  const hoy = hoyISO();
  return `<div class="tabla-wrap"><table class="tabla ${encajada ? 'tabla--encajada' : ''}">
    <thead><tr>
      <th>Tipo</th><th>Cheque</th><th>Banco</th><th>De / para</th>
      <th>Fecha de cobro</th><th class="num">Importe</th><th>Estado</th><th></th>
    </tr></thead>
    <tbody>${filasPorTandas(lista, (c) => {
      const pendiente = ['en_cartera', 'depositado', 'entregado'].includes(c.estado);
      const atrasado = pendiente && c.fecha_cobro < hoy;
      return `
      <tr class="${atrasado ? 'fila--atrasada' : ''}">
        <td><span class="tag tag--${c.tipo === 'recibido' ? 'entrada' : 'salida'}">
          ${c.tipo === 'recibido' ? 'Recibido' : 'Emitido'}</span></td>
        <td class="principal sku">${esc(c.numero)}</td>
        <td>${esc(c.banco)}</td>
        <td>${esc(c.contraparte || c.cliente_nombre || '—')}</td>
        <td style="white-space:nowrap">
          ${fechaLinda(c.fecha_cobro)}
          ${atrasado ? '<div class="secundario" style="color:var(--rojo)">atrasado</div>' : ''}
        </td>
        <td class="num" style="font-weight:700;color:${!c.mueve_plata ? 'var(--gris-500)' : c.tipo === 'recibido' ? 'var(--verde)' : 'var(--rojo)'}">
          ${!c.mueve_plata ? '' : c.tipo === 'recibido' ? '+' : '−'}${plata(c.importe)}
        </td>
        <td><span class="tag tag--cheque-${esc(c.estado)}">${esc(ROTULO_ESTADO_CHEQUE[c.estado] || c.estado)}</span></td>
        <td><div class="acciones-celda">
          <button class="btn btn--fantasma btn--chico" onclick="abrirEstadoCheque(${c.id})">Cambiar estado</button>
        </div></td>
      </tr>`;
    })}
    </tbody></table></div>`;
}

async function filtrarCheques(campo, valor) {
  chequera.filtro[campo] = valor;
  const vale = esElUltimo('cheques');
  try {
    const lista = await pedirListaDeCheques();
    const caja = $('#cheques-lista');
    if (!vale() || !caja) return;
    $('#cheques-cuantos').textContent = lista.total;
    caja.innerHTML = listaDeCheques(lista);
    seguirTandas(caja);
  } catch (e) { toast(e.message, 'error'); }
}

// ---------------- alta ----------------

async function abrirCheque(tipoInicial = 'recibido') {
  const clientes = await api('/clientes').catch(() => []);
  const deps = estado.catalogos.depositos;

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Cargar cheque</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-cheque" class="modal__cuerpo">
        <div id="form-error"></div>

        <div class="selector-tipo-cheque">
          <label class="opcion-tipo">
            <input type="radio" name="tipo" value="recibido" ${tipoInicial === 'recibido' ? 'checked' : ''}
                   onchange="cambiarTipoCheque('recibido')">
            <span>
              <strong>Recibido de un cliente</strong>
              <small>En la fecha de cobro entra plata</small>
            </span>
          </label>
          <label class="opcion-tipo">
            <input type="radio" name="tipo" value="emitido" ${tipoInicial === 'emitido' ? 'checked' : ''}
                   onchange="cambiarTipoCheque('emitido')">
            <span>
              <strong>Emitido por nosotros</strong>
              <small>En la fecha de cobro sale plata</small>
            </span>
          </label>
        </div>

        <div class="campos">
          <div class="campo">
            <label>N° de cheque <span class="obligatorio">*</span></label>
            <input type="text" name="numero" required autofocus>
          </div>
          <div class="campo">
            <label>Banco <span class="obligatorio">*</span></label>
            <input type="text" name="banco" list="lista-bancos" required>
            <datalist id="lista-bancos">
              <option value="Banco Nación"><option value="Banco Macro"><option value="Banco Galicia">
              <option value="Banco Santander"><option value="BBVA"><option value="Banco Provincia">
              <option value="Banco Credicoop"><option value="Banco Patagonia"><option value="Banco del Tucumán">
              <option value="Banco Columbia"><option value="Banco Comafi"><option value="Banco Supervielle">
            </datalist>
          </div>
          <div class="campo">
            <label>Importe <span class="obligatorio">*</span></label>
            <input type="number" name="importe" step="0.01" min="0.01" required>
          </div>
          <div class="campo">
            <label id="rotulo-contraparte">Librado por</label>
            <input type="text" name="contraparte" list="lista-clientes-cheque"
                   placeholder="Quién firmó el cheque">
            <datalist id="lista-clientes-cheque">
              ${clientes.map((c) => `<option value="${esc(c.nombre)}">`).join('')}
            </datalist>
          </div>
          <div class="campo">
            <label>Fecha de emisión</label>
            <input type="date" name="fecha_emision" value="${hoyISO()}">
          </div>
          <div class="campo">
            <label id="rotulo-fecha-cobro">Fecha de cobro <span class="obligatorio">*</span></label>
            <input type="date" name="fecha_cobro" value="${hoyISO()}" required>
            <span class="ayuda">Es la fecha que se marca en el calendario.</span>
          </div>
          <div class="campo">
            <label>Local</label>
            <select name="deposito_id">
              <option value="">Sin especificar</option>
              ${deps.map((d) => `<option value="${d.id}" ${d.id === Number(estado.deposito) ? 'selected' : ''}>${esc(d.nombre)}</option>`).join('')}
            </select>
          </div>
          <div class="campo campo--ancho">
            <label>Observaciones</label>
            <input type="text" name="observaciones">
          </div>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarCheque()">Guardar cheque</button>
      </div>
    </div>
  `);
  cambiarTipoCheque(tipoInicial);
}

function cambiarTipoCheque(tipo) {
  const recibido = tipo === 'recibido';
  $('#rotulo-contraparte').textContent = recibido ? 'Librado por' : 'Entregado a';
  $('#rotulo-fecha-cobro').innerHTML = (recibido ? 'Fecha de cobro' : 'Fecha de débito')
    + ' <span class="obligatorio">*</span>';
  const inp = $('#form-cheque [name=contraparte]');
  if (inp) inp.placeholder = recibido ? 'Quién firmó el cheque' : 'A qué proveedor se lo dimos';
}

async function guardarCheque() {
  const datos = datosFormulario('#form-cheque');
  if (!datos.numero?.trim()) return errorEnModal('Falta el número del cheque');
  if (!datos.banco?.trim()) return errorEnModal('Falta el banco');
  if (!datos.importe) return errorEnModal('Falta el importe');
  if (!datos.fecha_cobro) return errorEnModal('Falta la fecha de cobro');

  try {
    const c = await api('/cheques', { method: 'POST', body: JSON.stringify(datos) });
    cerrarModal();
    toast(`Cheque ${c.numero} guardado — ${c.tipo === 'recibido' ? 'se cobra' : 'se debita'} el ${fechaLinda(c.fecha_cobro)}`);
    // Saltar al mes del cheque, así se ve marcado enseguida
    const [a, m] = c.fecha_cobro.split('-');
    chequera.anio = Number(a);
    chequera.mes = Number(m);
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

// ---------------- cambio de estado ----------------

async function abrirEstadoCheque(id) {
  const lista = await api('/cheques');
  const c = lista.find((x) => x.id === id);
  if (!c) return toast('No se encontró el cheque', 'error');

  const posibles = estado.catalogos.estados_cheque[c.tipo] || [];

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Cheque N° ${esc(c.numero)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-estado-cheque" class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="campos" style="margin-bottom:18px">
          <div class="campo"><label>Banco</label><div class="solo-lectura">${esc(c.banco)}</div></div>
          <div class="campo"><label>Importe</label><div class="solo-lectura">${plata(c.importe)}</div></div>
          <div class="campo"><label>${c.tipo === 'recibido' ? 'Librado por' : 'Entregado a'}</label>
            <div class="solo-lectura">${esc(c.contraparte || '—')}</div></div>
          <div class="campo"><label>${c.tipo === 'recibido' ? 'Se cobra el' : 'Se debita el'}</label>
            <div class="solo-lectura">${fechaLinda(c.fecha_cobro)}</div></div>
        </div>

        <div class="campo campo--ancho">
          <label>Nuevo estado</label>
          <select name="estado">
            ${posibles.map((e) => `<option value="${esc(e.codigo)}" ${e.codigo === c.estado ? 'selected' : ''}>
              ${esc(e.nombre)}${e.codigo === c.estado ? ' (actual)' : ''}</option>`).join('')}
          </select>
        </div>
        <div class="campo campo--ancho" style="margin-top:12px">
          <label>Observaciones</label>
          <input type="text" name="observaciones" value="${esc(c.observaciones || '')}">
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--peligro" style="margin-right:auto" onclick="borrarCheque(${c.id})">Borrar</button>
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarEstadoCheque(${c.id})">Guardar</button>
      </div>
    </div>
  `);
}

async function guardarEstadoCheque(id) {
  const datos = datosFormulario('#form-estado-cheque');
  try {
    const c = await api(`/cheques/${id}/estado`, { method: 'POST', body: JSON.stringify(datos) });
    cerrarModal();
    toast(c.cuenta_recargada ? `Cheque rechazado: ${plata(c.cuenta_recargada.importe)} volvieron a la cuenta del cliente`
      : c.cuenta_corregida ? `Cheque actualizado: se sacó de la cuenta del cliente el cargo por ${plata(c.cuenta_corregida.importe)}`
      : 'Cheque actualizado');
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

async function borrarCheque(id) {
  if (!confirm('¿Borrar este cheque? Solo se puede si todavía está pendiente.')) return;
  try {
    await api('/cheques/' + id, { method: 'DELETE' });
    cerrarModal();
    toast('Cheque borrado');
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}
