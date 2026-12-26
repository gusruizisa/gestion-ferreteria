'use strict';

/**
 * Servidor HTTP minimo con lo justo que usa este sistema.
 *
 * Por que existe: antes usabamos Express. Sacarlo significa que el sistema
 * no tiene NINGUNA dependencia externa: no hace falta npm install, ni
 * internet, ni compilador en la PC del corralon. Se copia la carpeta y anda.
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { URL } = require('url');

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.ico':  'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

// Cabeceras que van en todas las respuestas. Desde que el sistema se puede
// abrir por internet (tunel), conviene que el navegador no lo deje embeber
// en otra pagina ni adivine tipos de archivo.
const CABECERAS_SEGURAS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  // La pagina solo puede cargar y mandar cosas a este mismo sistema. Si alguna
  // vez se colara codigo ajeno en un dato, no podria sacar informacion afuera.
  // 'unsafe-inline' hace falta: las pantallas usan onclick="..." y style="...".
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

/** Lo mas grande que manda una pantalla son unos pocos KB. */
const MAXIMO_CUERPO = 1024 * 1024;
const MAXIMO_ESPERADO = 16 * MAXIMO_CUERPO;

/** Error con el codigo HTTP y el mensaje que se le pueden mostrar a quien pide. */
function errorDePedido(codigo, mensaje) {
  const e = new Error(mensaje);
  e.http = codigo;
  return e;
}

/** Router: registra rutas con parametros tipo /productos/:id */
function crearRouter() {
  const rutas = [];

  function agregar(metodo, patron, manejador) {
    const nombres = [];
    const regex = new RegExp('^' + patron
      .replace(/\/:([A-Za-z_]+)/g, (_, n) => { nombres.push(n); return '/([^/]+)'; })
      + '$');
    rutas.push({ metodo, patron, regex, nombres, manejador });
  }

  return {
    get:    (p, h) => agregar('GET', p, h),
    post:   (p, h) => agregar('POST', p, h),
    put:    (p, h) => agregar('PUT', p, h),
    delete: (p, h) => agregar('DELETE', p, h),
    /** Todas las rutas registradas, como "POST /ventas". Sirve para auditar permisos. */
    listar: () => rutas.map((r) => `${r.metodo} ${r.patron}`),
    buscar(metodo, ruta) {
      for (const r of rutas) {
        if (r.metodo !== metodo) continue;
        const m = ruta.match(r.regex);
        if (!m) continue;
        const params = {};
        r.nombres.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
        return { manejador: r.manejador, params, clave: `${r.metodo} ${r.patron}` };
      }
      return null;
    },
  };
}

function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    const demasiado = () => errorDePedido(413, 'El pedido es demasiado grande');
    if (Number(req.headers['content-length']) > MAXIMO_ESPERADO) return reject(demasiado());
    let trozos = [];
    let tamano = 0;
    req.on('data', (c) => {
      tamano += c.length;
      if (tamano > MAXIMO_ESPERADO) {
        reject(demasiado());
        req.destroy();
      } else if (tamano > MAXIMO_CUERPO) {
        // No se guarda, pero se espera a que termine: si se contesta en el medio,
        // el navegador ve un corte y no llega a mostrar el motivo
        trozos = [];
      } else {
        trozos.push(c);
      }
    });
    req.on('end', () => {
      if (tamano > MAXIMO_CUERPO) return reject(demasiado());
      const texto = Buffer.concat(trozos).toString('utf8');
      if (!texto) return resolve({});
      try {
        const j = JSON.parse(texto);
        resolve(j && typeof j === 'object' && !Array.isArray(j) ? j : {});
      } catch (e) { reject(errorDePedido(400, 'El pedido no trae JSON válido')); }
    });
    req.on('error', reject);
  });
}

const aceptaGzip = (req) => /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
const SE_COMPRIME = /\.(html|js|css|json|webmanifest|svg)$/i;

/** Archivos ya leidos: { datos, gzip, etag }. Si el archivo cambia, se lee de nuevo. */
const leidos = new Map();

async function leerPublico(archivo) {
  const { mtimeMs, size } = await fs.promises.stat(archivo);
  const guardado = leidos.get(archivo);
  if (guardado && guardado.mtimeMs === mtimeMs && guardado.size === size) return guardado;
  const datos = await fs.promises.readFile(archivo);
  const nuevo = {
    mtimeMs, size, datos,
    gzip: SE_COMPRIME.test(archivo) ? zlib.gzipSync(datos) : null,
    etag: `"${crypto.createHash('sha1').update(datos).digest('base64url')}"`,
  };
  leidos.set(archivo, nuevo);
  return nuevo;
}

async function servirArchivo(req, res, raizPublica, rutaPedida) {
  let pedida;
  try {
    pedida = decodeURIComponent(rutaPedida);
  } catch (e) {
    return responder(res, 400, { ok: false, error: 'Pedido inválido' });
  }
  // Un caracter de control (como %00) hace fallar a fs.readFile de una forma que
  // tumbaba el sistema entero. Los dos puntos no van en ningun archivo nuestro.
  if (/[\x00-\x1f:]/.test(pedida)) return responder(res, 400, { ok: false, error: 'Pedido inválido' });

  // Nunca dejar salir de la carpeta public
  const limpia = path.normalize(pedida).replace(/^(\.\.[/\\])+/, '');
  let destino = path.join(raizPublica, limpia);
  if (destino !== raizPublica && !destino.startsWith(raizPublica + path.sep)) {
    return responder(res, 403, { ok: false, error: 'Prohibido' });
  }

  // Solo se sirven los tipos de archivo que usan las pantallas
  if (!TIPOS[path.extname(destino).toLowerCase()]) destino = path.join(raizPublica, 'index.html');

  let archivo;
  try {
    archivo = await leerPublico(destino);
  } catch (e) {
    // Cualquier ruta desconocida cae en la pagina principal
    destino = path.join(raizPublica, 'index.html');
    try { archivo = await leerPublico(destino); } catch (e2) {
      return responder(res, 404, { ok: false, error: 'No encontrado' });
    }
  }

  const cabeceras = {
    ...CABECERAS_SEGURAS, ...res.cabecerasHttps,
    'Content-Type': TIPOS[path.extname(destino).toLowerCase()],
    // Las fuentes no cambian nunca: que el navegador las guarde. El resto lo
    // guarda pero pregunta cada vez, y si no cambio no se vuelve a mandar.
    'Cache-Control': /\.(woff2?|svg|png|ico)$/i.test(destino) ? 'public, max-age=604800' : 'no-cache',
    ETag: archivo.etag,
    Vary: 'Accept-Encoding',
  };
  // El tunel puede devolver la marca como "debil" (W/"...")
  const tiene = String(req.headers['if-none-match'] || '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (tiene.includes(archivo.etag)) {
    res.writeHead(304, cabeceras);
    return res.end();
  }
  const comprimido = archivo.gzip && aceptaGzip(req);
  if (comprimido) cabeceras['Content-Encoding'] = 'gzip';
  res.writeHead(200, cabeceras);
  res.end(comprimido ? archivo.gzip : archivo.datos);
}

/** El cuerpo listo para mandar. Las listas largas viajan comprimidas: por el tunel o el WiFi se nota. */
function armar(cuerpo, gzip) {
  const texto = JSON.stringify(cuerpo);
  const comprimido = gzip && texto.length > 2048;
  return { datos: comprimido ? zlib.gzipSync(texto, { level: 1 }) : Buffer.from(texto), comprimido };
}

function responder(res, codigo, cuerpo, extra) { mandar(res, codigo, armar(cuerpo, res.gzip), extra); }

function mandar(res, codigo, { datos, comprimido }, extra = {}) {
  res.writeHead(codigo, {
    ...CABECERAS_SEGURAS,
    ...res.cabecerasHttps,
    'Content-Type': TIPOS['.json'],
    // Los datos del negocio no se guardan en la cache de ningun navegador
    'Cache-Control': 'no-store',
    ...(comprimido ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
    ...extra,
  });
  res.end(datos);
}

const DE_ESTA_PC = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Alguien de la red entro sin cifrar: a la direccion cifrada. Un pedido de datos se rechaza, no se repite. */
function mandarAlCifrado(req, res, puerto) {
  const sitio = String(req.headers.host || '').replace(/:\d+$/, '');
  const pagina = (req.method === 'GET' || req.method === 'HEAD') && !req.url.startsWith('/api/');
  if (!pagina || !/^[a-z0-9.-]+$/i.test(sitio)) {
    return responder(res, 403, { ok: false, error: `Desde otra PC se entra por la dirección cifrada (https, puerto ${puerto})` }, { Connection: 'close' });
  }
  res.writeHead(302, { ...CABECERAS_SEGURAS, Location: `https://${sitio}:${puerto}/`, 'Cache-Control': 'no-store', Connection: 'close' });
  res.end();
}

/**
 * Arma el servidor: /api/... va al router, todo lo demas son archivos estaticos.
 *
 * `antes(contexto, respuesta, clave)` corre antes de cada ruta de la API, y
 * antes de leer lo que manda el pedido. Si devuelve false, ya respondio (por
 * ejemplo "no iniciaste sesion") y la ruta no se ejecuta. Ahi vive el control
 * de acceso. Lo que haya que hacer con el cuerpo ya leido va en
 * `contexto.alLeerCuerpo`.
 *
 * `recordar(contexto, clave, busqueda, gzip)` da el lugar donde se guarda la
 * respuesta de un pedido que se repite (ver memoria.js), o null.
 *
 * Con `tls` ({ key, cert }) atiende cifrado. Sin `tls`, `puertoCifrado` dice a
 * donde mandar al que no esta en esta misma PC: por la red no se atiende sin cifrar.
 */
function crearServidor({ router, raizPublica, prefijoApi = '/api', antes = null, recordar = null, tls = null, puertoCifrado = null }) {
  const atender = async (req, res) => {
    if (puertoCifrado && !DE_ESTA_PC.has(req.socket.remoteAddress)) return mandarAlCifrado(req, res, puertoCifrado);

    // Por el tunel siempre es HTTPS: que el navegador no vuelva a entrar sin cifrar.
    // En la red del local no se manda: el certificado lo hizo esta PC (ver red.js) y
    // con esa cabecera el navegador ya no dejaria aceptarlo.
    const https = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
    res.gzip = aceptaGzip(req);
    res.cabecerasHttps = https ? { 'Strict-Transport-Security': 'max-age=15552000' } : {};

    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      return responder(res, 400, { ok: false, error: 'Pedido inválido' });
    }

    if (!url.pathname.startsWith(prefijoApi + '/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return responder(res, 405, { ok: false, error: 'Método no permitido' });
      }
      return servirArchivo(req, res, raizPublica, url.pathname);
    }

    const ruta = url.pathname.slice(prefijoApi.length);
    let encontrada;
    try {
      encontrada = router.buscar(req.method, ruta);
    } catch (e) {
      return responder(res, 400, { ok: false, error: 'Pedido inválido' });
    }
    if (!encontrada) return responder(res, 404, { ok: false, error: 'Ruta no encontrada' });

    const contexto = {
      req,
      cabeceras: req.headers,
      params: encontrada.params,
      query: Object.fromEntries(url.searchParams.entries()),
      body: {},
      usuario: null,
    };

    let lugar = null;
    const cabecerasExtra = {};
    const respuesta = {
      json(cuerpo) {
        const armada = armar(cuerpo, res.gzip);
        if (lugar && respuesta._codigo === 200) lugar.guardar(armada);
        mandar(res, respuesta._codigo, armada, cabecerasExtra);
      },
      status(codigo) { respuesta._codigo = codigo; return respuesta; },
      cabecera(nombre, valor) { cabecerasExtra[nombre] = valor; return respuesta; },
      _codigo: 200,
    };

    try {
      if (antes) {
        const seguir = await antes(contexto, respuesta, encontrada.clave);
        if (seguir === false) return;
      }
      // Recien aca: ya se controlo quien es y que puede ver
      if (recordar) lugar = recordar(contexto, encontrada.clave, url.search, res.gzip);
      if (lugar && lugar.lista) return mandar(res, 200, lugar.lista);
      if (req.method !== 'GET' && req.method !== 'DELETE') {
        contexto.body = await leerCuerpo(req);
      }
      if (contexto.alLeerCuerpo) contexto.alLeerCuerpo(contexto.body);
      await encontrada.manejador(contexto, respuesta);
    } catch (e) {
      if (e.http) {
        if (!res.headersSent) responder(res, e.http, { ok: false, error: e.message }, { Connection: 'close' });
        return;
      }
      if (req.destroyed && !req.complete) return;     // se fue antes de terminar de mandar
      // El detalle queda en la ventana del sistema; al navegador va un mensaje comun
      console.error('[error]', e);
      if (!res.headersSent) responder(res, 500, { ok: false, error: 'Error interno del sistema. Probá de nuevo; si sigue, mirá la ventana donde está abierto.' });
    }
  };

  // Ningun pedido, por raro que sea, tiene que poder cerrar el sistema
  const alLlegar = (req, res) => {
    atender(req, res).catch((e) => {
      console.error('[error]', e);
      if (!res.headersSent) responder(res, 500, { ok: false, error: 'Error interno del sistema' });
      else res.destroy();
    });
  };
  const servidor = tls ? https.createServer({ ...tls, minVersion: 'TLSv1.2' }, alLlegar) : http.createServer(alLlegar);
  // El que manda el pedido de a gotas no se queda ocupando una conexion
  servidor.headersTimeout = 15 * 1000;
  servidor.requestTimeout = 60 * 1000;
  return servidor;
}

module.exports = { crearRouter, crearServidor };
