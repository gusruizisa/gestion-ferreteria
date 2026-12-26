// Base comun de las pruebas.
//
// Cada corrida levanta SU PROPIO servidor, en otro puerto y con una base de
// datos vacia en una carpeta temporal que se borra al terminar. Asi las
// pruebas nunca tocan la base real del corralon ni necesitan una clave real.

const RAIZ = require('path').join(__dirname, '..');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DUENO = { usuario: 'prueba', nombre: 'Dueño de Prueba' };

async function levantar({ sembrar = false, env = {} } = {}) {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-pruebas-'));
  const puerto = 4400 + Math.floor(Math.random() * 500);
  const base = `http://localhost:${puerto}/api`;
  // Clave descartable, distinta en cada corrida: vive lo que dura la prueba
  const clave = crypto.randomBytes(12).toString('hex');

  // Algunas pruebas necesitan los 20 productos de ejemplo
  if (sembrar) {
    spawnSync(process.execPath, ['src/seed.js'], {
      cwd: RAIZ, env: { ...process.env, MANANTIAL_DATA_DIR: carpeta }, stdio: 'ignore',
    });
  }

  const servidor = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ,
    env: { ...process.env, MANANTIAL_DATA_DIR: carpeta, PORT: String(puerto), ...env },
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  let listo = false;
  for (let i = 0; i < 60 && !listo; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try { listo = (await fetch(base + '/sesion')).ok; } catch (e) { /* todavia no arranco */ }
  }
  if (!listo) { servidor.kill(); throw new Error('El servidor de pruebas no arrancó'); }

  /** Arma una funcion pedir() que manda (o no) una cookie de sesion. */
  const con = (cookie) => async (ruta, opciones = {}) => {
    const r = await fetch(base + ruta, {
      ...opciones,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(opciones.headers || {}) },
    });
    return { estado: r.status, cuerpo: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };

  const anonimo = con(null);
  const alta = await anonimo('/primer-usuario', {
    method: 'POST', body: JSON.stringify({ ...DUENO, clave }),
  });
  if (alta.estado !== 200) { servidor.kill(); throw new Error('No se pudo crear el dueño de prueba: ' + JSON.stringify(alta.cuerpo)); }

  return {
    base,
    clave,
    dueno: DUENO,
    anonimo,
    con,
    pedir: con(alta.cookie),
    /** Inicia sesion y devuelve un pedir() de ese usuario (o null si no pudo). */
    async ingresar(usuario, claveUsuario) {
      const r = await anonimo('/sesion', { method: 'POST', body: JSON.stringify({ usuario, clave: claveUsuario }) });
      return r.estado === 200 ? con(r.cookie) : null;
    },
    async cerrar() {
      servidor.kill();
      await new Promise((r) => setTimeout(r, 300));
      try { fs.rmSync(carpeta, { recursive: true, force: true }); } catch (e) { /* Windows a veces tarda en soltar el archivo */ }
    },
  };
}

module.exports = { levantar };
