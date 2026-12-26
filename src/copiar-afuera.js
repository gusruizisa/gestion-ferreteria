'use strict';

/**
 * Hace una copia de seguridad y la lleva a un pendrive (o disco externo).
 *
 *   node src/copiar-afuera.js                          busca solo el pendrive enchufado
 *   node src/copiar-afuera.js E:\copias   a una carpeta puntual
 *
 * Lleva la base, no la clave de ARCA: un pendrive se pierde facil, y el
 * certificado se puede volver a pedir. Con node src/clave-copias.js sale cifrada.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const afuera = require('./copias-afuera');

/** Los discos extraibles enchufados, tipo ["E:"]. */
function pendrives() {
  const salida = execFileSync('powershell', ['-NoProfile', '-Command',
    '(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2" | Where-Object Size).DeviceID'], { encoding: 'utf8' });
  return salida.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function salir(mensaje) {
  console.error(`\n  ${mensaje}\n`);
  process.exit(1);
}

let carpeta = process.argv[2];
if (!carpeta) {
  const discos = pendrives();
  if (!discos.length) salir('No encontré ningún pendrive. Enchufalo, esperá unos segundos y probá de nuevo.');
  if (discos.length > 1) salir(`Hay más de un pendrive (${discos.join(' y ')}). Dejá enchufado uno solo.`);
  carpeta = path.join(discos[0] + path.sep, 'Copias El Manantial');
}

// Se arma en esta PC y recien ahi se lleva: en el pendrive no queda nada sin cifrar, ni borrado
const temporal = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-pendrive-'));
try {
  fs.mkdirSync(carpeta, { recursive: true });
  const sello = require('./fechas').ahora().replace(/[: ]/g, '-');
  const armada = path.join(temporal, 'manantial.db');
  const productos = afuera.copiarBase(armada);
  const destino = afuera.llevar(armada, path.join(carpeta, `manantial-${sello}.db`));

  console.log(`\n  Copia lista y revisada: ${destino}`);
  console.log(`  ${productos} productos. Ya podés sacar el pendrive; guardalo fuera del local.`);
  console.log(destino.endsWith('.cifrado') ? '  Va cifrada.\n' : '  Va SIN cifrar: quien encuentre el pendrive la puede leer. Ver node src/clave-copias.js\n');
} catch (e) {
  console.error(`\n  No se pudo hacer la copia: ${e.message}. Probá de nuevo o con otro pendrive.\n`);
  process.exitCode = 1;
} finally {
  fs.rmSync(temporal, { recursive: true, force: true });
}
