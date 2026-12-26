/* ============================================================
   Ingreso al sistema y administración de usuarios.
   La clave viaja una sola vez al ingresar; después el navegador
   guarda una sesión que el servidor reconoce.
   ============================================================ */
'use strict';

const LOGO_INGRESO = '<img class="ingreso__logo" src="assets/logo-manantial-blanco.svg" alt="El Manantial">';

function marcoIngreso(contenido) {
  const cont = $('#ingreso');
  $('#app').hidden = true;
  document.body.classList.add('sin-sesion');
  cont.hidden = false;
  cont.innerHTML = `
    <svg class="ingreso__iso" viewBox="0 0 440.62 381.59" aria-hidden="true"><polygon fill="currentColor" points="76.56 190.79 131.46 95.7 220.31 147.91 309.25 95.85 364.07 190.79 292.19 315.29 291.96 315.29 330.24 381.59 330.47 381.59 440.62 190.79 330.47 0 220.31 66.3 110.16 0 0 190.79 110.16 381.59 110.16 381.59 148.43 315.29 76.56 190.79"/></svg>
    <div class="ingreso__caja">
      <div class="ingreso__marca">${LOGO_INGRESO}<span>Control de stock</span></div>
      <div class="ingreso__tarjeta">${contenido}</div>
      <div class="ingreso__pie">Ferretería y Corralón El Manantial</div>
    </div>`;
}

function errorIngreso(mensaje) {
  const caja = $('#ingreso-error');
  if (!caja) return;
  caja.innerHTML = `<div class="aviso aviso--error">${esc(mensaje)}</div>`;
  const tarjeta = $('.ingreso__tarjeta');
  tarjeta.classList.remove('tiembla');
  void tarjeta.offsetWidth;
  tarjeta.classList.add('tiembla');
}

function ojoClave(idCampo) {
  return `<button type="button" class="ver-clave" onclick="alternarClave('${idCampo}', this)" aria-label="Mostrar u ocultar la clave">Ver</button>`;
}

function alternarClave(id, boton) {
  const campo = document.getElementById(id);
  const visible = campo.type === 'text';
  campo.type = visible ? 'password' : 'text';
  boton.textContent = visible ? 'Ver' : 'Ocultar';
}

// ---------------- ingresar ----------------

function mostrarIngreso(s = {}) {
  if (s.sin_usuarios) return mostrarPrimerUsuario(s);

  marcoIngreso(`
    <h1>Ingresar</h1>
    <p class="ingreso__bajada">Poné tu usuario y tu clave para empezar a trabajar.</p>
    ${s.aviso ? `<div class="aviso aviso--info"><span>${esc(s.aviso)}</span></div>` : ''}
    <div id="ingreso-error"></div>
    <form id="form-ingreso" autocomplete="on">
      <div class="campo">
        <label for="in-usuario">Usuario</label>
        <input type="text" id="in-usuario" name="usuario" autocomplete="username" autocapitalize="none"
               spellcheck="false" required>
      </div>
      <div class="campo">
        <label for="in-clave">Clave</label>
        <div class="con-ojo">
          <input type="password" id="in-clave" name="clave" autocomplete="current-password" required>
          ${ojoClave('in-clave')}
        </div>
      </div>
      <button class="btn btn--primario btn--grande btn--bloque" id="in-boton">Entrar</button>
    </form>
    <p class="ingreso__ayuda">¿Te olvidaste la clave? Pedile al dueño que te ponga una nueva desde <strong>Usuarios</strong>.</p>
  `);

  $('#form-ingreso').addEventListener('submit', async (e) => {
    e.preventDefault();
    const boton = $('#in-boton');
    boton.disabled = true; boton.textContent = 'Entrando…';
    try {
      const r = await api('/sesion', {
        method: 'POST',
        body: JSON.stringify({ usuario: $('#in-usuario').value, clave: $('#in-clave').value }),
      });
      estado.usuario = r.usuario;
      if (r.usuario.debe_cambiar_clave) return mostrarClaveObligatoria($('#in-clave').value);
      await entrarAlSistema();
    } catch (err) {
      boton.disabled = false; boton.textContent = 'Entrar';
      errorIngreso(err.message);
      $('#in-clave').select();
    }
  });
  setTimeout(() => $('#in-usuario')?.focus(), 60);
}

// ---------------- primera vez ----------------

function mostrarPrimerUsuario(s) {
  if (!s.en_esta_pc) {
    return marcoIngreso(`
      <h1>Falta un paso</h1>
      <p class="ingreso__bajada">El sistema todavía no tiene ningún usuario.</p>
      <div class="aviso aviso--info"><span>El usuario del dueño se crea <strong>desde la PC donde está
      instalado el sistema</strong>, entrando a <strong>http://localhost:4321</strong>. Es así para que nadie
      más pueda adelantarse. Después ya vas a poder entrar desde acá.</span></div>
      <button class="btn btn--fantasma btn--grande btn--bloque" onclick="location.reload()">Ya lo creé, reintentar</button>
    `);
  }

  marcoIngreso(`
    <h1>Bienvenido</h1>
    <p class="ingreso__bajada">Es la primera vez que se abre el sistema. Creá el usuario del
      <strong>dueño</strong>: es el que después da de alta al resto.</p>
    <div id="ingreso-error"></div>
    <form id="form-primero" autocomplete="off">
      <div class="campo">
        <label for="pu-nombre">Tu nombre</label>
        <input type="text" id="pu-nombre" placeholder="Como querés que figure en los comprobantes" required>
      </div>
      <div class="campo">
        <label for="pu-usuario">Usuario para ingresar</label>
        <input type="text" id="pu-usuario" autocapitalize="none" spellcheck="false" autocomplete="username"
               placeholder="En minúsculas y sin espacios" required>
      </div>
      <div class="campo">
        <label for="pu-clave">Clave</label>
        <div class="con-ojo">
          <input type="password" id="pu-clave" autocomplete="new-password" minlength="${s.clave_minima || 8}" required>
          ${ojoClave('pu-clave')}
        </div>
        <span class="ayuda">Al menos ${s.clave_minima || 8} caracteres. Que no sea la de otro lado: con esta clave se
          va a poder entrar al sistema desde internet.</span>
      </div>
      <div class="campo">
        <label for="pu-clave2">Repetí la clave</label>
        <input type="password" id="pu-clave2" autocomplete="new-password" required>
      </div>
      <button class="btn btn--primario btn--grande btn--bloque" id="pu-boton">Crear y entrar</button>
    </form>
  `);

  $('#form-primero').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('#pu-clave').value !== $('#pu-clave2').value) return errorIngreso('Las dos claves no coinciden');
    const boton = $('#pu-boton');
    boton.disabled = true;
    try {
      const r = await api('/primer-usuario', {
        method: 'POST',
        body: JSON.stringify({
          nombre: $('#pu-nombre').value, usuario: $('#pu-usuario').value, clave: $('#pu-clave').value,
        }),
      });
      estado.usuario = r.usuario;
      await entrarAlSistema();
      toast('Listo. Ahora podés dar de alta al resto desde Usuarios.');
    } catch (err) {
      boton.disabled = false;
      errorIngreso(err.message);
    }
  });
  setTimeout(() => $('#pu-nombre')?.focus(), 60);
}

// ---------------- clave provisoria: hay que cambiarla ----------------

function mostrarClaveObligatoria(claveActual = '') {
  marcoIngreso(`
    <h1>Elegí tu clave</h1>
    <p class="ingreso__bajada">Hola${estado.usuario ? ', ' + esc(estado.usuario.nombre.split(' ')[0]) : ''}. La clave que te dieron
      es provisoria. Antes de seguir, poné una que sepas solamente vos.</p>
    <div id="ingreso-error"></div>
    <form id="form-obligatoria" autocomplete="off">
      ${claveActual ? '' : `<div class="campo">
        <label for="co-actual">La clave provisoria que te dieron</label>
        <input type="password" id="co-actual" autocomplete="current-password" required>
      </div>`}
      <div class="campo">
        <label for="co-nueva">Tu clave nueva</label>
        <div class="con-ojo">
          <input type="password" id="co-nueva" autocomplete="new-password" minlength="8" required>
          ${ojoClave('co-nueva')}
        </div>
        <span class="ayuda">Al menos 8 caracteres.</span>
      </div>
      <div class="campo">
        <label for="co-nueva2">Repetila</label>
        <input type="password" id="co-nueva2" autocomplete="new-password" required>
      </div>
      <button class="btn btn--primario btn--grande btn--bloque" id="co-boton">Guardar y entrar</button>
    </form>
    <p class="ingreso__ayuda"><a href="#" onclick="cerrarSesion(); return false;">Salir</a></p>
  `);

  $('#form-obligatoria').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('#co-nueva').value !== $('#co-nueva2').value) return errorIngreso('Las dos claves no coinciden');
    const boton = $('#co-boton');
    boton.disabled = true;
    try {
      await api('/sesion/clave', {
        method: 'POST',
        body: JSON.stringify({
          clave_actual: claveActual || $('#co-actual').value,
          clave_nueva: $('#co-nueva').value,
        }),
      });
      estado.usuario.debe_cambiar_clave = 0;
      await entrarAlSistema();
      toast('Clave guardada');
    } catch (err) {
      boton.disabled = false;
      errorIngreso(err.message);
    }
  });
  setTimeout(() => ($('#co-actual') || $('#co-nueva'))?.focus(), 60);
}

// ---------------- salir / cambiar la clave propia ----------------

async function cerrarSesion() {
  try { await api('/sesion', { method: 'DELETE' }); } catch (e) { /* igual salimos */ }
  estado.usuario = null;
  cerrarModal();
  mostrarIngreso({});
}

function abrirCambioDeClave() {
  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Cambiar mi clave</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-clave" class="modal__cuerpo" autocomplete="off">
        <div id="form-error"></div>
        <div class="campos">
          <div class="campo campo--ancho">
            <label>Clave actual</label>
            <input type="password" name="clave_actual" autocomplete="current-password" required>
          </div>
          <div class="campo campo--ancho">
            <label>Clave nueva</label>
            <input type="password" name="clave_nueva" autocomplete="new-password" minlength="8" required>
            <span class="ayuda">Al menos 8 caracteres. Se cierran las sesiones abiertas en otros equipos.</span>
          </div>
          <div class="campo campo--ancho">
            <label>Repetí la clave nueva</label>
            <input type="password" name="clave_nueva2" autocomplete="new-password" required>
          </div>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarMiClave()">Guardar</button>
      </div>
    </div>
  `);
}

async function guardarMiClave() {
  const d = datosFormulario('#form-clave');
  if (!d.clave_actual || !d.clave_nueva) return errorEnModal('Completá las claves');
  if (d.clave_nueva !== d.clave_nueva2) return errorEnModal('Las dos claves nuevas no coinciden');
  try {
    await api('/sesion/clave', {
      method: 'POST',
      body: JSON.stringify({ clave_actual: d.clave_actual, clave_nueva: d.clave_nueva }),
    });
    cerrarModal();
    toast('Clave cambiada');
  } catch (e) {
    errorEnModal(e.message);
  }
}

// ---------------- pantalla de usuarios (solo el dueño) ----------------

let usuariosCargados = { usuarios: [], roles: {} };
let grupoRegistro = '';

const GRUPOS_REGISTRO = { '': 'Todo', ingresos: 'Ingresos', precios: 'Precios', productos: 'Productos', usuarios: 'Usuarios', otros: 'Otros' };
const ROTULO_ACCION = {
  ingreso: 'Entró', ingreso_fallido: 'No pudo entrar', salida: 'Salió', sesion: 'Sesión', clave: 'Clave',
  precio: 'Precio', venta_rebajada: 'Venta rebajada', producto: 'Producto', usuario: 'Usuario',
  cheque: 'Cheque', cliente: 'Cliente', local: 'Local', facturacion: 'Facturación',
};
const ACCION_A_MIRAR = new Set(['ingreso_fallido', 'venta_rebajada']);
const desdeDonde = (origen, internet) => (internet ? 'Internet · ' : '') + (!origen || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(origen) ? 'PC principal' : origen.replace('::ffff:', ''));

/** Cambia solo la lista del registro: el resto de la pantalla no se vuelve a pedir. */
async function filtrarRegistro(grupo) {
  grupoRegistro = grupo;
  $$('#registro-grupos button').forEach((b) => b.classList.toggle('activo', b.dataset.grupo === grupo));
  try {
    const movidas = await api(`/registro?limite=100&grupo=${grupo}`);
    // Si tocaron otro grupo antes de que llegara, vale el último
    const lista = $('#registro-lista');
    if (lista && grupo === grupoRegistro) lista.innerHTML = tablaRegistro(movidas);
  } catch (e) { toast(e.message, 'error'); }
}

function tablaRegistro(movidas) {
  if (!movidas.length) return '<div class="vacio"><p>Todavía no hay nada anotado acá</p></div>';
  return `<div class="tabla-wrap"><table class="tabla">
    <thead><tr><th>Qué pasó</th><th></th><th>Quién</th><th>Cuándo</th></tr></thead>
    <tbody>${movidas.map((m) => `
      <tr>
        <td>${esc(m.detalle || '—')}</td>
        <td><span class="tag ${ACCION_A_MIRAR.has(m.accion) ? 'tag--reponer' : 'tag--doc-anulado'}">${esc(ROTULO_ACCION[m.accion] || m.accion)}</span></td>
        <td>${esc(m.usuario || '—')}<div class="secundario">${esc(desdeDonde(m.origen))}</div></td>
        <td style="white-space:nowrap;color:var(--gris-700)">${esc(String(m.fecha).slice(0, 16))}</td>
      </tr>`).join('')}
    </tbody></table></div>`;
}

async function cerrarSesionDe(id) {
  try {
    await api('/sesiones/' + id, { method: 'DELETE' });
    toast('Sesión cerrada');
    await render();
  } catch (e) { toast(e.message, 'error'); }
}

async function vistaUsuarios() {
  let sesiones, movidas;
  [usuariosCargados, sesiones, movidas] = await Promise.all([
    api('/usuarios'), api('/sesiones'), api(`/registro?limite=100&grupo=${grupoRegistro}`)]);
  const { usuarios, roles } = usuariosCargados;
  const activos = usuarios.filter((u) => u.activo).length;

  return `
    <div class="roles">
      ${Object.entries(roles).map(([codigo, r]) => `
        <div class="rol rol--${esc(codigo)}">
          <span class="tag tag--rol-${esc(codigo)}">${esc(r.nombre)}</span>
          <p>${esc(r.detalle)}</p>
        </div>`).join('')}
    </div>

    <div class="panel">
      <div class="panel__cab">
        <h2>Personas con acceso</h2>
        <span class="contador">${activos} activa${activos === 1 ? '' : 's'}</span>
        <div class="derecha">
          <button class="btn btn--primario btn--chico" onclick="abrirUsuario()">+ Nuevo usuario</button>
        </div>
      </div>
      <div class="tabla-wrap"><table class="tabla">
        <thead><tr><th>Persona</th><th>Rol</th><th>Local habitual</th><th>Último ingreso</th><th>Estado</th><th></th></tr></thead>
        <tbody>${usuarios.map((u) => `
          <tr class="${u.activo ? '' : 'fila--anulada'}">
            <td>
              <div class="principal">${esc(u.nombre)}${u.id === estado.usuario.id ? ' <span class="chip-local">vos</span>' : ''}</div>
              <div class="secundario sku">${esc(u.usuario)}</div>
            </td>
            <td><span class="tag tag--rol-${esc(u.rol)}">${esc(u.rol_nombre)}</span></td>
            <td>${u.deposito_id ? esc(nombreDeposito(u.deposito_id)) : '<span style="color:var(--gris-500)">Cualquiera</span>'}</td>
            <td style="white-space:nowrap;color:var(--gris-700)">${u.ultimo_ingreso ? esc(String(u.ultimo_ingreso).slice(0, 16)) : 'Nunca entró'}</td>
            <td>${!u.activo ? '<span class="tag tag--doc-anulado">Desactivado</span>'
              : u.debe_cambiar_clave ? '<span class="tag tag--reponer">Clave provisoria</span>'
              : '<span class="tag tag--ok">Activo</span>'}</td>
            <td><div class="acciones-celda">
              ${u.id === estado.usuario.id ? '' : `<button class="btn btn--fantasma btn--chico" onclick="abrirClaveProvisoria(${u.id})">Nueva clave</button>`}
              <button class="btn btn--fantasma btn--chico" onclick="abrirUsuario(${u.id})">Editar</button>
            </div></td>
          </tr>`).join('')}
        </tbody></table></div>
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>Locales</h2><span class="contador">${estado.catalogos.depositos.length}</span></div>
      <div class="tabla-wrap"><table class="tabla">
        <thead><tr><th>Nombre</th><th>Dirección</th><th>Teléfono</th><th></th></tr></thead>
        <tbody>${estado.catalogos.depositos.map((d) => `
          <tr>
            <td class="principal">${esc(d.nombre)}</td>
            <td>${esc(d.direccion || '—')}</td>
            <td>${esc(d.telefono || '—')}</td>
            <td><div class="acciones-celda"><button class="btn btn--fantasma btn--chico" onclick="abrirLocal(${d.id})">Editar</button></div></td>
          </tr>`).join('')}
        </tbody></table></div>
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>Sesiones abiertas</h2><span class="contador">${sesiones.length}</span></div>
      <div class="tabla-wrap"><table class="tabla">
        <thead><tr><th>Persona</th><th>Desde</th><th>Entró</th><th>Último uso</th><th></th></tr></thead>
        <tbody>${sesiones.map((s) => `
          <tr>
            <td class="principal">${esc(s.nombre)}${s.esta ? ' <span class="chip-local">esta</span>' : ''}</td>
            <td>${esc(desdeDonde(s.origen, s.por_internet))}</td>
            <td style="white-space:nowrap">${esc(String(s.creada_en).slice(0, 16))}</td>
            <td style="white-space:nowrap">${esc(String(s.ultimo_uso || '').slice(0, 16))}</td>
            <td><div class="acciones-celda">${s.esta ? '' : `<button class="btn btn--fantasma btn--chico" onclick="cerrarSesionDe(${Number(s.id)})">Cerrar</button>`}</div></td>
          </tr>`).join('')}
        </tbody></table></div>
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>Registro de actividad</h2>
        <div class="derecha"><div class="segmentos" id="registro-grupos">${Object.entries(GRUPOS_REGISTRO).map(([g, rotulo]) =>
          `<button class="${g === grupoRegistro ? 'activo' : ''}" data-grupo="${g}" onclick="filtrarRegistro('${g}')">${rotulo}</button>`).join('')}</div></div>
      </div>
      <div id="registro-lista">${tablaRegistro(movidas)}</div>
    </div>
  `;
}

function abrirLocal(id) {
  const d = estado.catalogos.depositos.find((x) => x.id === id);
  if (!d) return;
  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab"><h2>Datos del local</h2><button class="cerrar" onclick="cerrarModal()">&times;</button></div>
      <form id="form-local" class="modal__cuerpo" onsubmit="event.preventDefault(); guardarLocal(${id})">
        <div id="form-error"></div>
        <div class="campos">
          <div class="campo campo--ancho"><label>Nombre <span class="obligatorio">*</span></label>
            <input type="text" name="nombre" value="${esc(d.nombre)}" required autofocus>
            <span class="ayuda">Es como aparece en el selector de arriba y en los comprobantes.</span></div>
          <div class="campo campo--ancho"><label>Dirección</label><input type="text" name="direccion" value="${esc(d.direccion || '')}"></div>
          <div class="campo"><label>Teléfono</label><input type="text" name="telefono" value="${esc(d.telefono || '')}" inputmode="tel"></div>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarLocal(${id})">Guardar</button>
      </div>
    </div>`);
}

async function guardarLocal(id) {
  const d = datosFormulario('#form-local');
  if (!d.nombre || !d.nombre.trim()) return errorEnModal('El nombre es obligatorio');
  try {
    await api('/depositos/' + id, { method: 'PUT', body: JSON.stringify(d) });
    estado.catalogos = await api('/catalogos');
    const sel = $('#selector-deposito');
    if (sel) {
      const actual = sel.value;
      Array.from(sel.options).forEach((o) => {
        const dep = estado.catalogos.depositos.find((x) => String(x.id) === o.value);
        if (dep) o.textContent = dep.nombre;
      });
      sel.value = actual;
    }
    cerrarModal();
    toast('Local guardado');
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

function opcionesDeRol(elegido) {
  return Object.entries(usuariosCargados.roles).map(([codigo, r]) => `
    <label class="opcion-tipo">
      <input type="radio" name="rol" value="${esc(codigo)}" ${elegido === codigo ? 'checked' : ''}>
      <span><strong>${esc(r.nombre)}</strong><small>${esc(r.detalle)}</small></span>
    </label>`).join('');
}

function abrirUsuario(id = null) {
  const u = id ? usuariosCargados.usuarios.find((x) => x.id === id) : null;
  const deps = estado.catalogos.depositos;
  const soyYo = u && u.id === estado.usuario.id;

  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>${u ? 'Editar usuario' : 'Nuevo usuario'}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-usuario" class="modal__cuerpo" autocomplete="off">
        <div id="form-error"></div>
        <div class="campos">
          <div class="campo campo--ancho">
            <label>Nombre de la persona <span class="obligatorio">*</span></label>
            <input type="text" name="nombre" value="${u ? esc(u.nombre) : ''}" required
                   placeholder="Así va a figurar en ventas y movimientos">
          </div>
          ${u ? `<div class="campo campo--ancho"><label>Usuario</label><div class="solo-lectura sku">${esc(u.usuario)}</div></div>` : `
          <div class="campo">
            <label>Usuario para ingresar <span class="obligatorio">*</span></label>
            <input type="text" name="usuario" autocapitalize="none" spellcheck="false" autocomplete="off"
                   placeholder="minúsculas, sin espacios" required>
          </div>
          <div class="campo">
            <label>Clave provisoria <span class="obligatorio">*</span></label>
            <input type="text" name="clave" autocomplete="off" minlength="8" required>
            <span class="ayuda">Mínimo 8 caracteres. La persona la cambia la primera vez que entra.</span>
          </div>`}
          <div class="campo campo--ancho">
            <label>Local donde trabaja</label>
            <select name="deposito_id">
              <option value="0">Cualquiera de los locales</option>
              ${deps.map((d) => `<option value="${d.id}" ${u && u.deposito_id === d.id ? 'selected' : ''}>${esc(d.nombre)}</option>`).join('')}
            </select>
            <span class="ayuda">El sistema le arranca en ese local. Igual puede cambiarlo arriba.</span>
          </div>
        </div>
        <div class="grupo-titulo" style="margin-top:20px">Qué puede hacer</div>
        <div class="selector-rol">${opcionesDeRol(u ? u.rol : 'mostrador')}</div>
        ${u && !soyYo ? `
        <label class="interruptor">
          <input type="checkbox" name="activo" ${u.activo ? 'checked' : ''}>
          <span>Puede entrar al sistema</span>
        </label>` : ''}
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarUsuario(${u ? u.id : 'null'})">${u ? 'Guardar cambios' : 'Crear usuario'}</button>
      </div>
    </div>
  `);
}

async function guardarUsuario(id) {
  const form = $('#form-usuario');
  const d = datosFormulario('#form-usuario');
  if (!d.nombre?.trim()) return errorEnModal('Falta el nombre de la persona');
  if (!d.rol) return errorEnModal('Elegí qué puede hacer');
  const cuerpo = { nombre: d.nombre, rol: d.rol, deposito_id: Number(d.deposito_id) || 0 };
  try {
    if (id) {
      const activo = form.querySelector('[name=activo]');
      if (activo) cuerpo.activo = activo.checked ? 1 : 0;
      const u = await api('/usuarios/' + id, { method: 'PUT', body: JSON.stringify(cuerpo) });
      // Si se cambió el nombre propio, también cambia en el menú
      if (id === estado.usuario?.id) { Object.assign(estado.usuario, { nombre: u.nombre, deposito_id: u.deposito_id }); mostrarUsuario(); }
      toast('Usuario actualizado');
    } else {
      await api('/usuarios', { method: 'POST', body: JSON.stringify({ ...cuerpo, usuario: d.usuario, clave: d.clave }) });
      toast(`Usuario creado. Pasale a ${d.nombre.trim().split(' ')[0]} su usuario y la clave provisoria.`);
    }
    cerrarModal();
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}

function abrirClaveProvisoria(id) {
  const u = usuariosCargados.usuarios.find((x) => x.id === id);
  if (!u) return;
  montarModal(`
    <div class="modal modal--angosto" onclick="event.stopPropagation()">
      <div class="modal__cab">
        <h2>Nueva clave para ${esc(u.nombre)}</h2>
        <button class="cerrar" onclick="cerrarModal()">&times;</button>
      </div>
      <form id="form-provisoria" class="modal__cuerpo" autocomplete="off">
        <div id="form-error"></div>
        <div class="aviso aviso--info"><span>Se le cierran las sesiones abiertas. Con esta clave entra una sola vez:
          el sistema le pide que elija una propia.</span></div>
        <div class="campo">
          <label>Clave provisoria</label>
          <input type="text" name="clave" autocomplete="off" minlength="8" required autofocus>
          <span class="ayuda">Mínimo 8 caracteres.</span>
        </div>
      </form>
      <div class="modal__pie">
        <button class="btn btn--fantasma" onclick="cerrarModal()">Cancelar</button>
        <button class="btn btn--primario" onclick="guardarClaveProvisoria(${u.id})">Guardar</button>
      </div>
    </div>
  `);
}

async function guardarClaveProvisoria(id) {
  const d = datosFormulario('#form-provisoria');
  try {
    await api(`/usuarios/${id}/clave`, { method: 'POST', body: JSON.stringify({ clave: d.clave }) });
    cerrarModal();
    toast('Clave provisoria guardada');
    await render();
  } catch (e) {
    errorEnModal(e.message);
  }
}
