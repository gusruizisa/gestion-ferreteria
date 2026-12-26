/* ============================================================
   Carga rápida del catálogo inicial.

   Son DOS pasadas distintas a propósito:
     1. DECIDIR  — sentado, sin ir al depósito: ¿lo manejamos o no?
     2. CARGAR   — en el galpón, con la mercadería delante y el celular
                   en la mano, completando solo lo que no se sabe de memoria.

   Mezclar las dos es lo que hace que la carga de catálogo nunca termine:
   caminás el depósito preguntándote si vendés algo en vez de contarlo.
   ============================================================ */
'use strict';

const cargaEstado = {
  modo: 'resumen',      // resumen | decidir | cargar
  cola: [],             // lo que falta en el modo actual
  indice: 0,
  ultima: null,         // para deshacer la última decisión
  // La ubicación se arrastra entre productos: se recorre estante por estante,
  // así que diez seguidos comparten sector, pasillo y estante.
  ubicacion: { sector: '', pasillo: '', estante: '' },
  nombreEditado: false,
  guardando: false,     // hay una decisión o una ficha viajando al servidor
  escrito: null,        // lo que se había tipeado, si hay que volver a dibujar la misma ficha
  conteo: null,
};

// ---------------- datos ----------------

async function cargarSugeridos(estadoFiltro) {
  const p = new URLSearchParams();
  if (estadoFiltro) p.set('estado', estadoFiltro);
  return api('/sugeridos?' + p.toString());
}

// ---------------- vista principal ----------------

async function vistaCarga() {
  const ficha = $('#form-carga');
  cargaEstado.escrito = ficha ? { id: actualItem()?.id, datos: datosFormulario('#form-carga') } : null;

  const r = await cargarSugeridos('resumen');
  cargaEstado.conteo = r.conteo;
  cargaEstado.rubros = r.rubros;
  const c = r.conteo;

  if (cargaEstado.modo !== 'resumen') return pantallaTanda();

  const decididos = c.total - c.pendientes;
  const faltanCargar = c.por_cargar;

  return `
    <div class="kpis">
      <div class="kpi kpi--marca">
        <div class="kpi__rotulo">Lista sugerida</div>
        <div class="kpi__valor">${nf(c.total, 0)}</div>
        <div class="kpi__nota">productos típicos de corralón</div>
      </div>
      <div class="kpi ${c.pendientes ? 'kpi--atencion' : 'kpi--ok'}">
        <div class="kpi__rotulo">Sin decidir</div>
        <div class="kpi__valor">${nf(c.pendientes, 0)}</div>
        <div class="kpi__nota">${nf(decididos, 0)} ya decididos</div>
      </div>
      <div class="kpi kpi--ok">
        <div class="kpi__rotulo">Los manejamos</div>
        <div class="kpi__valor">${nf((c.si || 0) + (c.a_pedido || 0), 0)}</div>
        <div class="kpi__nota">${nf(c.si, 0)} en stock · ${nf(c.a_pedido, 0)} a pedido</div>
      </div>
      <div class="kpi ${faltanCargar ? 'kpi--atencion' : 'kpi--ok'}">
        <div class="kpi__rotulo">Falta cargar</div>
        <div class="kpi__valor">${nf(faltanCargar, 0)}</div>
        <div class="kpi__nota">${nf(c.cargados, 0)} ya están en el maestro</div>
      </div>
    </div>

    <div class="pasos-carga">

      <div class="paso-carga ${c.pendientes ? '' : 'paso-carga--listo'}">
        <div class="paso-carga__n">1</div>
        <div class="paso-carga__cuerpo">
          <h2>Decidir qué manejamos</h2>
          <p>Uno por uno, Sí o No. Se hace sentado, no hace falta ir al depósito.
             Son unos 15 minutos.</p>
          ${barraProgreso(decididos, c.total)}
        </div>
        <button class="btn ${c.pendientes ? 'btn--primario' : 'btn--fantasma'} btn--grande"
                onclick="entrarModo('decidir')">
          ${c.pendientes ? 'Empezar' : 'Repasar'}
        </button>
      </div>

      <div class="paso-carga ${c.pendientes ? 'paso-carga--espera' : ''} ${faltanCargar ? '' : (c.cargados ? 'paso-carga--listo' : '')}">
        <div class="paso-carga__n">2</div>
        <div class="paso-carga__cuerpo">
          <h2>Cargar en el depósito</h2>
          <p>Solo los que dijiste que sí. Con la mercadería delante: marca, bulto,
             ubicación y lo que contaste. <strong>Sector por sector, estante por estante.</strong></p>
          ${barraProgreso(c.cargados, (c.si || 0) + (c.a_pedido || 0))}
          ${c.pendientes ? `<div class="paso-carga__aviso">Terminá el paso 1 primero: todavía faltan ${nf(c.pendientes, 0)} por decidir.</div>` : ''}
        </div>
        <button class="btn ${faltanCargar && !c.pendientes ? 'btn--primario' : 'btn--fantasma'} btn--grande"
                onclick="entrarModo('cargar')" ${faltanCargar ? '' : 'disabled'}>
          ${faltanCargar ? 'Empezar' : 'Completo'}
        </button>
      </div>
    </div>

    <div class="panel">
      <div class="panel__cab">
        <h2>Por rubro</h2>
        <div class="derecha">
          <button class="btn btn--fantasma btn--chico" onclick="agregarSugerido()">
            + Agregar uno que no está en la lista
          </button>
        </div>
      </div>
      <div class="tabla-wrap"><table class="tabla">
        <thead><tr>
          <th>Rubro</th><th class="num">Sugeridos</th><th class="num">Sin decidir</th>
          <th class="num">Los manejamos</th><th class="num">Cargados</th><th>Avance</th>
        </tr></thead>
        <tbody>${r.rubros.map((ru) => `
          <tr>
            <td class="principal">${esc(ru.rubro)}</td>
            <td class="num">${nf(ru.total, 0)}</td>
            <td class="num" style="color:${ru.pendientes ? 'var(--ambar)' : 'var(--gris-500)'};font-weight:${ru.pendientes ? 700 : 400}">${nf(ru.pendientes, 0)}</td>
            <td class="num">${nf(ru.elegidos, 0)}</td>
            <td class="num" style="font-weight:700">${nf(ru.cargados, 0)}</td>
            <td style="min-width:150px">${barraProgreso(ru.cargados, ru.elegidos, true)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    </div>

    <div class="aviso aviso--info">
      <span><strong>El stock mínimo dejalo vacío por ahora.</strong> Hoy sería adivinar.
      Se carga dentro de un mes, cuando tengas ventas reales y sepas cuánto se mueve
      por semana. Si lo inventás ahora, la pantalla de Reposición te va a mentir.</span>
    </div>
  `;
}

function barraProgreso(hecho, total, chica = false) {
  const t = Number(total) || 0;
  const h = Math.min(Number(hecho) || 0, t);
  const pct = t ? Math.round((h / t) * 100) : 0;
  return `
    <div class="progreso ${chica ? 'progreso--chica' : ''}">
      <div class="progreso__barra"><div class="progreso__relleno" style="width:${pct}%"></div></div>
      <span class="progreso__texto">${nf(h, 0)} de ${nf(t, 0)}</span>
    </div>`;
}

// ---------------- entrar a cada modo ----------------

const pantallaTanda = () => (cargaEstado.modo === 'decidir' ? pantallaDecidir() : pantallaCargar());

/**
 * Muestra el que sigue sin pedirle nada al servidor: la tanda entera ya está acá
 * y los números vinieron con la respuesta de lo que se acaba de guardar.
 */
function pintarTanda() {
  if (estado.vista !== 'carga' || cargaEstado.modo === 'resumen') return;
  turnoRender++;                       // si había otro dibujo en camino, ya es viejo
  $('#contenido').innerHTML = pantallaTanda();
  window.scrollTo(0, 0);
  const c = cargaEstado.conteo;
  avisoDeCarga(c.pendientes + c.por_cargar, c.cargados);
}

/** Si se cambió de local (o se volvió a dibujar) con la ficha a medio llenar, lo escrito vuelve a su lugar. */
function reponerFichaDeCarga() {
  const { escrito } = cargaEstado;
  cargaEstado.escrito = null;
  const ficha = $('#form-carga');
  if (!ficha || !escrito || escrito.id !== actualItem()?.id) return;
  for (const [nombre, valor] of Object.entries(escrito.datos)) {
    if (ficha.elements[nombre]) ficha.elements[nombre].value = valor;
  }
}

async function entrarModo(modo) {
  if (modo === 'cargar' && esConsolidado()) {
    return toast('Elegí primero en qué local estás cargando', 'error');
  }
  const r = await cargarSugeridos(modo === 'decidir' ? 'pendiente' : 'por_cargar');
  cargaEstado.conteo = r.conteo;
  cargaEstado.cola = r.items;
  cargaEstado.indice = 0;
  cargaEstado.ultima = null;
  cargaEstado.nombreEditado = false;

  if (!r.items.length) {
    cargaEstado.modo = 'resumen';
    await render();
    return toast(modo === 'decidir' ? 'Ya decidiste todos' : 'No queda nada por cargar');
  }
  cargaEstado.modo = modo;
  await render();
}

async function salirModo() {
  cargaEstado.modo = 'resumen';
  await render();
}

function actualItem() {
  return cargaEstado.cola[cargaEstado.indice] || null;
}

/** Lo que se ve al llegar al final de la lista. */
function finDeTanda(titulo, texto, botones, completo = true) {
  return `
    <div class="fin-tanda">
      ${completo ? `<div class="tilde-ok">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
      </div>` : ''}
      <h2>${titulo}</h2>
      <p>${texto}</p>
      <div class="fin-tanda__botones">${botones}</div>
    </div>`;
}

// ---------------- paso 1: decidir ----------------

function pantallaDecidir() {
  const it = actualItem();
  const c = cargaEstado.conteo;

  const deshacer = cargaEstado.ultima ? '<button class="btn btn--fantasma btn--chico" onclick="deshacerDecision()">Deshacer</button>' : '';

  // Los que se dejaron para después no están decididos: se dice cuántos son y se pueden repasar
  if (!it && c.pendientes) {
    return finDeTanda(`Te quedan ${nf(c.pendientes, 0)} sin decidir`,
      'Son los que dejaste para después. Podés repasarlos ahora o seguir otro día: lo que ya decidiste quedó guardado.',
      `<button class="btn btn--primario btn--grande" onclick="entrarModo('decidir')">Repasar los que faltan</button>
       <button class="btn btn--fantasma btn--grande" onclick="salirModo()">Volver</button>${deshacer}`, false);
  }

  if (!it) {
    return finDeTanda('Listo, los decidiste todos',
      'Ahora sí: agarrá el celular y andá al depósito a completar los que dijiste que sí.',
      `<button class="btn btn--primario btn--grande" onclick="entrarModo('cargar')">Ir al paso 2</button>
       <button class="btn btn--fantasma btn--grande" onclick="salirModo()">Volver</button>${deshacer}`);
  }

  const hechos = c.total - c.pendientes;

  return `
    <div class="tanda">
      <div class="tanda__cab">
        <button class="btn btn--fantasma btn--chico" onclick="salirModo()">‹ Salir</button>
        ${barraProgreso(hechos, c.total)}
        ${deshacer || '<span></span>'}
      </div>

      <div class="ficha-grande">
        <div class="ficha-grande__rubro">${esc(it.rubro)}</div>
        <h2 class="ficha-grande__nombre">${esc(it.nombre)}</h2>
        <div class="ficha-grande__unidad">${esc(it.unidad_texto || '')}</div>
        ${it.nota ? `<div class="ficha-grande__nota">${esc(it.nota)}</div>` : ''}
      </div>

      <div class="botones-decision">
        <button class="btn-decision btn-decision--si" onclick="decidir('si')">
          <strong>Sí, lo manejamos</strong>
          <small>Lo tenemos en stock</small>
        </button>
        <button class="btn-decision btn-decision--pedido" onclick="decidir('a_pedido')">
          <strong>Solo a pedido</strong>
          <small>Lo conseguimos pero no lo stockeamos</small>
        </button>
        <button class="btn-decision btn-decision--no" onclick="decidir('no')">
          <strong>No</strong>
          <small>No trabajamos esto</small>
        </button>
      </div>

      <div class="tanda__pie">
        <button class="btn btn--fantasma" onclick="saltarItem()">Lo decido después</button>
      </div>
    </div>`;
}

async function decidir(decision) {
  const it = actualItem();
  // Hasta que no aparece el siguiente, otro toque caeria sobre uno que no se llego a ver
  if (!it || cargaEstado.guardando) return;
  cargaEstado.guardando = true;
  try {
    const r = await api(`/sugeridos/${it.id}/decision`, {
      method: 'POST', body: JSON.stringify({ decision }),
    });
    cargaEstado.conteo = r.conteo;
    cargaEstado.ultima = { id: it.id, nombre: it.nombre, indice: cargaEstado.indice };
    cargaEstado.indice++;
    pintarTanda();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    cargaEstado.guardando = false;
  }
}

async function deshacerDecision() {
  const u = cargaEstado.ultima;
  if (!u || cargaEstado.guardando) return;
  cargaEstado.guardando = true;
  try {
    const r = await api(`/sugeridos/${u.id}/decision`, {
      method: 'POST', body: JSON.stringify({ decision: 'pendiente' }),
    });
    cargaEstado.conteo = r.conteo;
    cargaEstado.indice = u.indice;
    cargaEstado.ultima = null;
    pintarTanda();
    toast(`Volvimos a "${u.nombre}"`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    cargaEstado.guardando = false;
  }
}

function saltarItem() {
  if (cargaEstado.guardando) return;   // el que se está guardando ya pasa solo al siguiente
  cargaEstado.indice++;
  cargaEstado.ultima = null;
  cargaEstado.nombreEditado = false;
  pintarTanda();
}

// ---------------- paso 2: cargar ----------------

function pantallaCargar() {
  const it = actualItem();
  const c = cargaEstado.conteo;
  const u = cargaEstado.ubicacion;

  if (!it && c.por_cargar) {
    return finDeTanda(`Te quedan ${nf(c.por_cargar, 0)} sin cargar`,
      'Son los que salteaste. Lo que ya cargaste quedó guardado y se puede vender.',
      `<button class="btn btn--primario btn--grande" onclick="entrarModo('cargar')">Seguir con los que faltan</button>
       <button class="btn btn--fantasma btn--grande" onclick="salirModo()">Ver el resumen</button>`, false);
  }
  if (!it) {
    return finDeTanda('Tanda terminada',
      'Ya podés empezar a vender con estos productos. Lo que falte se da de alta solo, la primera vez que entre o salga.',
      '<button class="btn btn--primario btn--grande" onclick="salirModo()">Ver el resumen</button>');
  }

  const unidades = estado.catalogos.unidades;
  const total = (c.si || 0) + (c.a_pedido || 0);
  const hayUbicacion = u.sector || u.pasillo || u.estante;

  return `
    <div class="tanda">
      <div class="tanda__cab">
        <button class="btn btn--fantasma btn--chico" onclick="salirModo()">‹ Salir</button>
        ${barraProgreso(c.cargados, total)}
        <span class="chip-local">${esc(nombreDeposito(estado.deposito))}</span>
      </div>

      <form id="form-carga" class="form-carga">
        <div id="form-error"></div>

        <div class="ficha-grande ficha-grande--chica">
          <div class="ficha-grande__rubro">${esc(it.rubro)}${it.decision === 'a_pedido' ? ' · a pedido' : ''}</div>
          <h2 class="ficha-grande__nombre">${esc(it.nombre)}</h2>
        </div>

        ${hayUbicacion ? `
        <div class="ubicacion-fija">
          <div>
            <span class="ubicacion-fija__rotulo">Estás cargando en</span>
            <strong>${esc([u.sector, u.pasillo, u.estante].filter(Boolean).join(' · '))}</strong>
          </div>
          <button type="button" class="btn btn--fantasma btn--chico" onclick="cambiarUbicacion()">Cambiar</button>
        </div>` : ''}

        <div class="campos">
          <div class="campo campo--ancho">
            <label>Nombre que va a quedar <span class="obligatorio">*</span></label>
            <input type="text" name="nombre" id="carga-nombre" value="${esc(it.nombre)}"
                   oninput="cargaEstado.nombreEditado = true">
            <span class="ayuda">Se arma solo con la marca y la presentación. Podés escribirlo a mano si querés.</span>
          </div>

          <div class="campo">
            <label>Marca</label>
            <input type="text" name="marca" id="carga-marca" oninput="recomponerNombre()"
                   placeholder="Loma Negra, Acindar…">
          </div>

          <div class="campo">
            <label>Presentación</label>
            <input type="text" name="presentacion" id="carga-presentacion" oninput="recomponerNombre()"
                   value="${esc(it.unidad_texto || '')}" placeholder="Bolsa 50 kg">
          </div>

          <div class="campo">
            <label>Unidad de stock <span class="obligatorio">*</span></label>
            <select name="unidad" required>
              ${it.unidad ? '' : '<option value="">Elegí…</option>'}
              ${unidades.map((x) => `<option value="${esc(x.codigo)}" ${it.unidad === x.codigo ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}
            </select>
            <span class="ayuda">Cómo lo contás cuando hacés inventario.</span>
          </div>

          <div class="campo">
            <label>Unidades por bulto</label>
            <input type="number" name="unidades_por_bulto" step="0.0001" min="0.0001" value="1">
            <span class="ayuda">Si el pallet trae 180, poné 180.</span>
          </div>

          <div class="campo">
            <label>Sector</label>
            <input type="text" name="sector" value="${esc(u.sector)}" placeholder="Galpón 1">
          </div>
          <div class="campo">
            <label>Pasillo</label>
            <input type="text" name="pasillo" value="${esc(u.pasillo)}" placeholder="B">
          </div>
          <div class="campo">
            <label>Estante</label>
            <input type="text" name="estante" value="${esc(u.estante)}" placeholder="3">
          </div>

          <div class="campo">
            <label>Lo que contaste</label>
            <input type="number" name="stock_inicial" step="0.01" min="0" value="0">
            <span class="ayuda">Queda registrado como recuento de apertura.</span>
          </div>
          <div class="campo">
            <label>Contado en</label>
            <select name="stock_inicial_en">
              <option value="unidad">Unidades</option>
              <option value="bulto">Bultos</option>
            </select>
          </div>

          <div class="campo">
            <label>Precio de venta</label>
            <input type="number" name="precio_venta" step="0.01" min="0">
          </div>
          <div class="campo">
            <label>Último costo</label>
            <input type="number" name="ultimo_costo" step="0.01" min="0">
          </div>

          <div class="campo campo--ancho">
            <label>Código de barras</label>
            <input type="text" name="codigo_barras" id="carga-barras" autocomplete="off"
                   placeholder="Pasá la lectora, o dejalo vacío">
          </div>

          <div class="campo"><label>Proveedor habitual</label><input type="text" name="proveedor_habitual"></div>
          <div class="campo"><label>Responsable</label><input type="text" name="responsable" placeholder="Quién cargó"></div>
        </div>
      </form>

      <div class="tanda__pie tanda__pie--doble">
        <button class="btn btn--fantasma btn--grande" onclick="saltarItem()">Saltar este</button>
        <button class="btn btn--primario btn--grande" id="btn-guardar-carga"
                onclick="guardarDesdeSugerido()">Guardar y siguiente</button>
      </div>
    </div>`;
}

/** Arma "Producto Marca Presentación" mientras se escribe, salvo que lo hayan tocado. */
function recomponerNombre() {
  if (cargaEstado.nombreEditado) return;
  const it = actualItem();
  if (!it) return;
  const marca = ($('#carga-marca')?.value || '').trim();
  const pres = ($('#carga-presentacion')?.value || '').trim();
  const campo = $('#carga-nombre');
  if (campo) campo.value = [it.nombre, marca, pres].filter(Boolean).join(' ');
}

function cambiarUbicacion() {
  cargaEstado.ubicacion = { sector: '', pasillo: '', estante: '' };
  $('.ubicacion-fija')?.remove();
  const { sector, pasillo, estante } = $('#form-carga').elements;
  for (const campo of [sector, pasillo, estante]) campo.value = '';
  sector.focus();
}

async function guardarDesdeSugerido() {
  const it = actualItem();
  if (!it || cargaEstado.guardando) return;

  const datos = datosFormulario('#form-carga');
  if (!String(datos.nombre || '').trim()) return errorEnModal('Falta el nombre');
  if (!datos.unidad) return errorEnModal('Elegí la unidad de stock');

  const boton = $('#btn-guardar-carga');
  boton.disabled = true;
  boton.textContent = 'Guardando…';
  cargaEstado.guardando = true;

  try {
    const r = await api(`/sugeridos/${it.id}/producto`, {
      method: 'POST',
      body: JSON.stringify({ ...datos, deposito_id: estado.deposito }),
    });

    // La ubicación se arrastra al siguiente: se recorre estante por estante
    cargaEstado.ubicacion = {
      sector: datos.sector || '',
      pasillo: datos.pasillo || '',
      estante: datos.estante || '',
    };
    cargaEstado.conteo = r.conteo;
    cargaEstado.indice++;
    cargaEstado.nombreEditado = false;

    toast(`${r.producto.nombre} — ${r.producto.sku}`);
    // Si mientras se guardaba salieron de la tanda, hay que rehacer la pantalla que están mirando
    if (cargaEstado.modo === 'cargar') pintarTanda(); else if (estado.vista === 'carga') render();
    refrescarAvisos();                 // el menú cuenta los productos: se pone al día aparte, sin hacer esperar
  } catch (e) {
    if (!boton.isConnected) return toast(e.message, 'error');
    boton.disabled = false;
    boton.textContent = 'Guardar y siguiente';
    errorEnModal(e.message);
  } finally {
    cargaEstado.guardando = false;
  }
}

// ---------------- agregar uno que no está ----------------

function agregarSugerido() {
  const rubros = (cargaEstado.conteo && cargaEstado.rubros) || [];
  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Agregar a la lista</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-sugerido" class="modal__cuerpo">
        <div id="form-error"></div>
        <div class="aviso aviso--info">
          <span>Esto lo suma a la lista del relevamiento, no lo da de alta todavía.
          Después lo completás en el paso 2 como todos los demás.</span>
        </div>
        <div class="campos">
          <div class="campo campo--ancho">
            <label>Qué es <span class="obligatorio">*</span></label>
            <input type="text" name="nombre" required autofocus placeholder="Membrana líquida">
          </div>
          <div class="campo">
            <label>Rubro</label>
            <input type="text" name="rubro" list="lista-rubros" placeholder="Varios">
            <datalist id="lista-rubros">
              ${rubros.map((r) => `<option value="${esc(r.rubro)}">`).join('')}
            </datalist>
          </div>
          <div class="campo">
            <label>Cómo se vende</label>
            <input type="text" name="unidad_texto" placeholder="Balde 20 L">
          </div>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarSugerido()">Agregar</button>
      </div>
    </div>
  `);
}

async function guardarSugerido() {
  const datos = datosFormulario('#form-sugerido');
  if (!String(datos.nombre || '').trim()) return errorEnModal('Poné qué es');
  try {
    await api('/sugeridos', { method: 'POST', body: JSON.stringify(datos) });
    cerrarModal();
    toast('Agregado a la lista');
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}
