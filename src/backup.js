'use strict';

/**
 * Copia de seguridad de la base. Usa la API de backup de SQLite,
 * asi que se puede correr con el sistema funcionando.
 *
 *   npm run backup
 *
 * Ademas del que se hace al abrir, el sistema abierto hace uno cada tanto si
 * hubo cambios (ver copiasPeriodicas): una PC que queda prendida toda la semana
 * se quedaba con la copia del lunes.
 */

const fs = require('fs');
const path = require('path');
const { db, DATA_DIR, DB_PATH } = require('./db');
const { ahora } = require('./fechas');

const DIR_BACKUP = path.join(DATA_DIR, 'backups');
const AUTOMATICA = /^manantial-(\d{4}-\d\d-\d\d)-\d\d-\d\d-\d\d\.db$/;
const COPIAS = 30;       // las ultimas, sean del dia que sean
const DIAS = 30;         // y ademas la ultima de cada uno de los ultimos dias
const CADA_MS = 3 * 60 * 60 * 1000;

/**
 * Las copias automaticas, la mas nueva primero. Las que se hicieron a mano con
 * otro nombre ("manantial-antes-...") no se cuentan ni se tocan.
 */
function automaticas() {
  if (!fs.existsSync(DIR_BACKUP)) return [];
  return fs.readdirSync(DIR_BACKUP).filter((f) => AUTOMATICA.test(f)).sort().reverse();
}

/** De la lista (nueva primero), las que ya no hacen falta. */
function sobrantes(copias) {
  const dias = new Set();
  return copias.filter((f, i) => {
    const dia = f.match(AUTOMATICA)[1];
    const ultimaDelDia = !dias.has(dia) && dias.size < DIAS;
    dias.add(dia);
    return i >= COPIAS && !ultimaDelDia;
  });
}

function hacerCopia() {
  fs.mkdirSync(DIR_BACKUP, { recursive: true });
  const destino = path.join(DIR_BACKUP, `manantial-${ahora().replace(/[: ]/g, '-')}.db`);
  if (fs.existsSync(destino)) return { destino, borradas: [] };   // dos en el mismo segundo
  db.backup(destino);
  const borradas = sobrantes(automaticas());
  for (const vieja of borradas) fs.unlinkSync(path.join(DIR_BACKUP, vieja));
  return { destino, borradas };
}

const modificado = (archivo) => { try { return fs.statSync(archivo).mtimeMs; } catch (e) { return 0; } };

/** Hace una copia solo si paso el tiempo y la base cambio desde la ultima. */
function copiarSiHaceFalta(cada = CADA_MS) {
  const ultima = Math.max(0, ...automaticas().map((f) => modificado(path.join(DIR_BACKUP, f))));
  const cambio = Math.max(modificado(DB_PATH), modificado(DB_PATH + '-wal'));
  if (Date.now() - ultima < cada || cambio <= ultima) return null;
  return hacerCopia();
}

/** Mientras el sistema esta abierto. Si una copia falla, se avisa y se sigue atendiendo. */
function copiasPeriodicas() {
  setInterval(() => {
    try { copiarSiHaceFalta(); } catch (e) { console.error('  ! No se pudo hacer la copia automática:', e.message); }
  }, 10 * 60 * 1000).unref();
}

if (require.main === module) {
  try {
    const { destino, borradas } = hacerCopia();
    console.log(`Backup listo: ${destino} (${(fs.statSync(destino).size / 1024 / 1024).toFixed(2)} MB)`);
    for (const vieja of borradas) console.log(`  se borró la copia vieja ${vieja}`);
  } catch (e) {
    console.error('No se pudo hacer el backup:', e.message);
    process.exit(1);
  }
}

module.exports = { hacerCopia, copiarSiHaceFalta, copiasPeriodicas, sobrantes };
