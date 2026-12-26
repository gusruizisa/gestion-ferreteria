'use strict';

/**
 * Copia semanal a Google Drive: la base, el sistema y la web, en un solo zip.
 * La corre sola el Programador de tareas de Windows (tarea "El Manantial - Copia a Drive").
 *
 *   node src/copia-drive.js                   hacerla ahora
 *   node src/copia-drive.js --aviso   avisa si hace mucho que no se hace
 *
 * No lleva la clave de ARCA, ni su permiso, ni la llave del tunel: esas no salen
 * de esta PC. Con node src/clave-copias.js el zip se sube cifrado.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const afuera = require('./copias-afuera');

const APP = path.join(__dirname, '..');
const WEB = path.join(APP, '..', 'Ferreteria-Web');
const DATOS = process.env.MANANTIAL_DATA_DIR || path.join(APP, 'datos');
const REGISTRO = path.join(DATOS, 'copia-drive.json');
const CUANTAS = 12;                       // unos tres meses
const NOMBRE = /^el-manantial-\d{4}-\d\d-\d\d-\d\d-\d\d\.zip(\.cifrado)?$/;
const NO_VAN = new Set(['datos', 'tunel-token.txt', '_registro_arranque.txt', 'node_modules', 'salida', 'para-otra-pc', '.git']);

const leerRegistro = () => { try { return JSON.parse(fs.readFileSync(REGISTRO, 'utf8')); } catch (e) { return {}; } };
const huellaDe = (archivo) => afuera.huella(fs.readFileSync(archivo));

if (process.argv.includes('--aviso')) {
  const r = leerRegistro();
  const dias = r.ultima_ok ? Math.floor((Date.now() - new Date(r.ultima_ok)) / 864e5) : null;
  if (dias === null || dias > 9) {
    console.log(`\n  ATENCION: ${dias === null ? 'todavia no se hizo la copia a Drive' : `hace ${dias} dias que no se copia a Drive`}.`);
    if (r.error) console.log(`  Motivo: ${r.error}`);
    console.log('  Fijate que Google Drive este abierto y corre node src/copia-drive.js\n');
  }
  if (!fs.existsSync(afuera.ARCHIVO_CODIGO)) {
    console.log('\n  Las copias a Drive y al pendrive van sin cifrar. Para cerrarlas con llave: node src/clave-copias.js\n');
  }
  process.exit(0);
}

const carpetaDeDrive = () =>
  process.env.MANANTIAL_COPIA_EN || path.join(require('./drive').miUnidad(12), 'Copias El Manantial');

const LEEME = `COPIA DE EL MANANTIAL

App\\                 el sistema de stock
App\\datos\\manantial.db   la base: productos, ventas, clientes, cuentas y cheques
Ferreteria-Web\\      la pagina web (si estaba al lado del sistema)

PARA VOLVER A USARLA EN OTRA PC
1. Instalar Node.js (version LTS) desde https://nodejs.org
2. Extraer todo este zip en C:\\ControlStock
3. Abrir App\\INICIAR.bat

La clave de ARCA no viene en la copia, por seguridad. Para volver a facturar hay
que pedir un certificado nuevo desde la pantalla Facturacion.
`;

const temporal = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-copia-'));
try {
  const destino = carpetaDeDrive();
  const armado = path.join(temporal, 'armado');
  const filtro = (origen) => !NO_VAN.has(path.basename(origen)) && !/\.(pem|key)$/i.test(origen);
  fs.cpSync(APP, path.join(armado, 'App'), { recursive: true, filter: filtro });
  const hayWeb = fs.existsSync(WEB);         // la pagina web es otro proyecto: si esta al lado, va
  if (hayWeb) fs.cpSync(WEB, path.join(armado, 'Ferreteria-Web'), { recursive: true, filter: filtro });
  fs.writeFileSync(path.join(armado, 'LEEME-COPIA.txt'), LEEME.replace(/\n/g, '\r\n'));

  const base = path.join(armado, 'App', 'datos', 'manantial.db');
  fs.mkdirSync(path.dirname(base));
  const productos = afuera.copiarBase(base);

  const f = new Date();
  const dos = (n) => String(n).padStart(2, '0');
  const nombre = `el-manantial-${f.getFullYear()}-${dos(f.getMonth() + 1)}-${dos(f.getDate())}-${dos(f.getHours())}-${dos(f.getMinutes())}.zip`;
  const zip = path.join(temporal, nombre);
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(tar, ['-a', '-c', '-f', zip, '-C', armado, 'App', ...(hayWeb ? ['Ferreteria-Web'] : []), 'LEEME-COPIA.txt']);

  // La base que quedo adentro del zip tiene que ser identica a la revisada
  const vuelta = path.join(temporal, 'vuelta');
  fs.mkdirSync(vuelta);
  execFileSync(tar, ['-x', '-f', zip, '-C', vuelta, 'App/datos/manantial.db']);
  if (huellaDe(path.join(vuelta, 'App', 'datos', 'manantial.db')) !== huellaDe(base)) throw new Error('El zip salió dañado');

  fs.mkdirSync(destino, { recursive: true });
  const final = afuera.llevar(zip, path.join(destino, nombre));

  // Quedan las ultimas. Solo se tocan los archivos con nuestro nombre.
  const viejas = fs.readdirSync(destino).filter((n) => NOMBRE.test(n)).sort().reverse().slice(CUANTAS);
  for (const v of viejas) fs.unlinkSync(path.join(destino, v));

  fs.writeFileSync(REGISTRO, JSON.stringify({ ultima_ok: f.toISOString(), archivo: final }, null, 2));
  console.log(`\n  Copia lista y revisada: ${final}`);
  console.log(`  ${(fs.statSync(final).size / 1048576).toFixed(1)} MB, con ${productos} productos${final.endsWith('.cifrado') ? ', cifrada' : ', SIN cifrar (ver node src/clave-copias.js)'}.\n`);
} catch (e) {
  try { fs.writeFileSync(REGISTRO, JSON.stringify({ ...leerRegistro(), error: e.message, fallo: new Date().toISOString() }, null, 2)); } catch (_) { /* sin registro */ }
  console.error(`\n  No se pudo hacer la copia: ${e.message}\n`);
  process.exitCode = 1;
} finally {
  fs.rmSync(temporal, { recursive: true, force: true });
}
