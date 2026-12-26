'use strict';

/**
 * Capa finita sobre node:sqlite (el SQLite que ya viene adentro de Node).
 *
 * Por que existe: antes usabamos better-sqlite3, que es un modulo NATIVO.
 * En una PC con Windows sin Visual Studio instalado, npm intenta compilarlo
 * y falla. node:sqlite no se compila ni se descarga: ya esta adentro de Node.
 *
 * Esta capa le da a node:sqlite la misma cara que tenia better-sqlite3
 * (prepare / run / get / all / transaction / pragma / backup) para que el
 * resto del sistema no se entere del cambio.
 *
 * Requiere Node 22.13 o mas nuevo (antes, node:sqlite pedia una opcion especial).
 */

// Node avisa que su SQLite es "experimental". Funciona bien y es el mismo
// SQLite de siempre; el aviso solo asusta al que mira la ventana negra.
const avisoOriginal = process.emitWarning;
process.emitWarning = function (aviso, ...resto) {
  const texto = typeof aviso === 'string' ? aviso : (aviso && aviso.message) || '';
  if (/SQLite is an experimental feature/i.test(texto)) return;
  return avisoOriginal.call(process, aviso, ...resto);
};

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  console.error('\n  ERROR: esta version de Node.js no trae SQLite incorporado.');
  console.error('  Hace falta Node.js 22 o mas nuevo. Descargalo de https://nodejs.org\n');
  process.exit(1);
}

function abrir(ruta) {
  const cruda = new DatabaseSync(ruta);

  // La base la usan a la vez el sistema, la tarea de cada hora, las copias y el
  // facturador. Si otro esta escribiendo, se lo espera un rato: sin esto, el que
  // llega segundo falla en el acto con "database is locked".
  cruda.exec('PRAGMA busy_timeout = 5000');

  // Profundidad de transacciones anidadas. La primera abre BEGIN, las de
  // adentro usan SAVEPOINT, asi una funcion transaccional puede llamar a otra.
  let profundidad = 0;

  // Consultas ya preparadas. El sistema repite siempre las mismas, y prepararla
  // costaba mas que correrla. El tope es por las que se arman con filtros.
  const preparadas = new Map();
  const MAX_PREPARADAS = 500;

  const api = {
    /** Acceso al objeto de node:sqlite por si hace falta algo puntual. */
    cruda,

    exec(sql) {
      cruda.exec(sql);
      return api;
    },

    pragma(texto) {
      cruda.exec(`PRAGMA ${texto}`);
      return api;
    },

    prepare(sql) {
      const lista = preparadas.get(sql);
      if (lista) return lista;
      const st = cruda.prepare(sql);
      // Permite pasar { nombre: valor } sin el prefijo @, como better-sqlite3
      if (typeof st.setAllowBareNamedParameters === 'function') {
        st.setAllowBareNamedParameters(true);
      }
      // Que nombres de parametro usa realmente esta consulta. Sirve para
      // descartar las claves de mas: varias consultas se arman con filtros
      // opcionales y a veces sobra alguna clave en el objeto de parametros.
      const usados = new Set(
        (sql.match(/[@:$][A-Za-z_][A-Za-z0-9_]*/g) || []).map((s) => s.slice(1))
      );
      const preparar = (args) => normalizar(args, usados);

      const consulta = {
        run: (...args) => {
          const r = st.run(...preparar(args));
          return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
        },
        get: (...args) => st.get(...preparar(args)),
        all: (...args) => st.all(...preparar(args)),
      };
      if (preparadas.size >= MAX_PREPARADAS) preparadas.clear();
      preparadas.set(sql, consulta);
      return consulta;
    },

    /**
     * Envuelve una funcion para que corra entera dentro de una transaccion.
     * O pasan todos los cambios, o no pasa ninguno.
     */
    transaction(fn) {
      return (...args) => {
        const propia = profundidad === 0;
        const punto = `sp_${profundidad}`;
        // IMMEDIATE: pide el turno para escribir al empezar. Si lo pidiera recien
        // en la primera escritura, dos procesos podrian haber leido el mismo stock.
        cruda.exec(propia ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${punto}`);
        profundidad++;
        try {
          const resultado = fn(...args);
          cruda.exec(propia ? 'COMMIT' : `RELEASE ${punto}`);
          return resultado;
        } catch (e) {
          try {
            cruda.exec(propia ? 'ROLLBACK' : `ROLLBACK TO ${punto}; RELEASE ${punto}`);
          } catch (_) { /* si ya se deshizo sola, no importa */ }
          throw e;
        } finally {
          // Se descuenta una sola vez, salga bien o mal (tambien si falla el
          // COMMIT): si no, las operaciones siguientes quedaban todas trabadas.
          profundidad--;
        }
      };
    },

    /**
     * Copia de seguridad en caliente. VACUUM INTO deja un archivo consistente
     * aunque el sistema este funcionando.
     */
    backup(destino) {
      cruda.exec(`VACUUM INTO '${String(destino).replace(/'/g, "''")}'`);
    },

    close() { cruda.close(); },
  };

  return api;
}

/**
 * node:sqlite no acepta undefined ni booleanos: los pasa a null / 0-1.
 * Tambien recorre los objetos de parametros con nombre.
 */
function normalizar(args, usados) {
  const salida = [];
  for (const a of args) {
    if (a === undefined) { salida.push(null); continue; }
    if (typeof a === 'boolean') { salida.push(a ? 1 : 0); continue; }

    if (a && typeof a === 'object' && !Buffer.isBuffer(a)) {
      const o = {};
      for (const [k, v] of Object.entries(a)) {
        // Varias consultas se arman con filtros opcionales, asi que el objeto
        // de parametros puede traer claves que esta consulta no usa. node:sqlite
        // se queja de las que sobran, asi que las sacamos.
        if (usados && !usados.has(k)) continue;
        o[k] = v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v);
      }
      // Si no quedo ninguna clave, la consulta no lleva parametros con nombre
      if (Object.keys(o).length === 0 && usados) continue;
      salida.push(o);
      continue;
    }
    salida.push(a);
  }
  return salida;
}

module.exports = { abrir };
