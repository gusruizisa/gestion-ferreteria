// Pruebas de las copias que salen de la PC (Drive y pendrive): que lleven todo lo
// que hace falta, nada de lo que no, y que cifradas se puedan volver a abrir.
// Usa una base inventada en una carpeta temporal.
//   node pruebas/copias.js     (o npm test, que corre todas)
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manantial-copias-'));
const datos = path.join(tmp, 'datos'), drive = path.join(tmp, 'drive'), pen = path.join(tmp, 'pen'), casa = path.join(tmp, 'casa');
const env = { ...process.env, MANANTIAL_DATA_DIR: datos, MANANTIAL_COPIA_EN: drive, MANANTIAL_RECUPERAR_EN: casa };
Object.assign(process.env, env);
const { db } = require('../src/db');
const { cifrar, descifrar, codigoValido } = require('../src/recuperar/abrir-copia');
const { DatabaseSync } = require('node:sqlite');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const correr = (guion, args = [], input = '') => spawnSync(process.execPath, [guion, ...args], { cwd: RAIZ, encoding: 'utf8', env, input });
const lista = (c) => (fs.existsSync(c) ? fs.readdirSync(c).sort() : []);
const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const PERMISO = 'PERMISO-DE-ARCA-QUE-NO-SALE', SESION = 'HUELLA-DE-SESION-QUE-NO-SALE';
const leer = (archivo) => { const d = new DatabaseSync(archivo, { readOnly: true }); try { return d.prepare('SELECT nombre FROM productos').all().map((x) => x.nombre).join(); } finally { d.close(); } };
const limpio = (buf) => !buf.includes(PERMISO) && !buf.includes(SESION);

console.log('\nPRUEBAS DE LAS COPIAS\n');
try {
  db.exec("INSERT INTO productos (sku, nombre, unidad) VALUES ('X-1', 'Producto de prueba', 'un')");
  db.exec("INSERT INTO usuarios (id, usuario, nombre, rol, clave_hash, clave_sal) VALUES (1, 'x', 'X', 'dueno', 'aa', 'bb')");
  db.prepare("INSERT INTO sesiones (token_hash, usuario_id, expira_en) VALUES (?, 1, '2099-01-01')").run(SESION);
  const cols = db.prepare('PRAGMA table_info(arca_tickets)').all();
  db.prepare(`INSERT INTO arca_tickets (${cols.map((c) => c.name).join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((c) => (c.name === 'ambiente' ? 'produccion' : /INT/.test(c.type) ? 1 : PERMISO)));

  // ---------- sin codigo: como hasta ahora, pero avisando ----------
  let r = correr('src/copia-drive.js');
  let zip = lista(drive).find((f) => f.endsWith('.zip'));
  chequear('Sin código sale como siempre, y avisa que va sin cifrar', r.status === 0 && zip && /SIN cifrar/.test(r.stdout), r.stderr + r.stdout);
  const abrirZip = (archivo, a) => { fs.mkdirSync(a); spawnSync(tar, ['-xf', archivo, '-C', a]); return a; };
  const uno = abrirZip(path.join(drive, zip), path.join(tmp, 'uno'));
  const baseUno = path.join(uno, 'App', 'datos', 'manantial.db');
  chequear('Lleva la base, sin el permiso de ARCA ni las sesiones', leer(baseUno) === 'Producto de prueba' && limpio(fs.readFileSync(baseUno)));
  const adentro = fs.readdirSync(uno, { recursive: true }).map(String);
  chequear('Ninguna clave en el zip', !adentro.some((f) => /\.(pem|key)$|tunel-token|clave-copias\.txt/.test(f)), adentro.filter((f) => /pem|key|token/.test(f)).join());
  chequear('Y la base de verdad conserva los suyos', db.prepare('SELECT COUNT(*) n FROM arca_tickets').get().n === 1 && db.prepare('SELECT COUNT(*) n FROM sesiones').get().n === 1);
  r = correr('src/copiar-afuera.js', [pen]);
  chequear('El pendrive también, avisando', r.status === 0 && /SIN cifrar/.test(r.stdout) && limpio(fs.readFileSync(path.join(pen, lista(pen)[0]))), r.stderr);

  // ---------- prender el cifrado ----------
  const archivoCodigo = path.join(datos, 'clave-copias.txt');
  r = correr('src/clave-copias.js', [], '\n');
  chequear('Si se cancela no cambia nada', !fs.existsSync(archivoCodigo) && /No cambié nada/.test(r.stdout), r.stdout);
  r = correr('src/clave-copias.js', [], 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA\nno me acuerdo\nnada\n');
  chequear('Ni si el código que escriben no es el que se mostró', !fs.existsSync(archivoCodigo));
  // Con el codigo bien escrito (en minusculas y sin guiones): hay que leerlo de la pantalla
  const guion = path.join(tmp, 'contestar.js');
  fs.writeFileSync(guion, `const {spawn}=require('child_process');const p=spawn(process.execPath,['src/clave-copias.js'],{cwd:${JSON.stringify(RAIZ)}});let t='',n=0;
    p.stdout.on('data',(d)=>{t+=d;if(!n&&/confirmar/.test(t)){n=1;p.stdin.write(t.match(/([A-Z0-9]{5}-){4}[A-Z0-9]{5}/)[0].toLowerCase().replace(/-/g,'')+'\\n');}if(n===1&&/S\\/N/.test(t)){n=2;p.stdin.write('s\\n');}});
    p.on('close',()=>console.log(t));`);
  r = correr(guion);
  const codigo = fs.existsSync(archivoCodigo) ? fs.readFileSync(archivoCodigo, 'utf8').trim() : '';
  chequear('Al confirmarlo queda prendido', codigoValido(codigo), r.stdout + r.stderr);
  chequear('Y cifra las copias viejas de Drive', lista(drive).includes(zip + '.cifrado') && !lista(drive).includes(zip), lista(drive).join());
  r = correr('src/clave-copias.js', [], '\n');
  chequear('Abrirlo de nuevo muestra el mismo código, no inventa otro', r.stdout.includes(codigo) && fs.readFileSync(archivoCodigo, 'utf8').trim() === codigo);

  // ---------- con codigo ----------
  fs.rmSync(path.join(drive, zip + '.cifrado'));
  r = correr('src/copia-drive.js');
  const cif = lista(drive).find((f) => f.endsWith('.cifrado'));
  const crudo = fs.readFileSync(path.join(drive, cif));
  chequear('La copia sube cifrada y nada más queda abierto', r.status === 0 && !lista(drive).some((f) => f.endsWith('.zip')) && !crudo.includes('manantial.db') && !crudo.includes('Producto'), r.stderr + lista(drive));
  chequear('Al lado va lo necesario para abrirla, sin el código', ['ABRIR-COPIA.bat', 'LEEME-RECUPERAR.txt', 'abrir-copia.js'].every((f) => lista(drive).includes(f) && !fs.readFileSync(path.join(drive, f), 'utf8').includes(codigo)));
  r = spawnSync(process.execPath, [path.join(drive, 'abrir-copia.js')], { encoding: 'utf8', env: { ...env, MANANTIAL_DATA_DIR: '' }, cwd: drive, input: codigo.toLowerCase().replace(/-/g, ' ') + '\n' });
  const vuelta = path.join(casa, 'El Manantial recuperado', cif.replace('.cifrado', ''));
  chequear('Otra PC la abre con esos archivos y el código', r.status === 0 && fs.existsSync(vuelta), r.stdout + r.stderr);
  const dos = abrirZip(vuelta, path.join(tmp, 'dos'));
  chequear('Y adentro está la base entera', leer(path.join(dos, 'App', 'datos', 'manantial.db')) === 'Producto de prueba' && fs.existsSync(path.join(dos, 'App', 'src', 'server.js')));
  chequear('El código no viaja adentro', !fs.readdirSync(dos, { recursive: true }).some((f) => String(f).endsWith('clave-copias.txt')));
  r = spawnSync(process.execPath, [path.join(drive, 'abrir-copia.js')], { encoding: 'utf8', env, cwd: drive, input: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA\n' });
  chequear('Con otro código no abre', r.status === 1 && /no es el de esta copia/.test(r.stdout), r.stdout);
  const tocado = Buffer.from(crudo); tocado[tocado.length >> 1] ^= 1;
  let fallo = false; try { descifrar(tocado, codigo); } catch (e) { fallo = true; }
  chequear('Si alguien toca el archivo, se nota', fallo);
  chequear('Dos copias iguales no se ven iguales', !cifrar(Buffer.from('a'), codigo).equals(cifrar(Buffer.from('a'), codigo)));

  fs.rmSync(pen, { recursive: true });
  r = correr('src/copiar-afuera.js', [pen]);
  const enPen = lista(pen).find((f) => f.endsWith('.db.cifrado'));
  chequear('El pendrive sale cifrado', r.status === 0 && enPen && !lista(pen).some((f) => f.endsWith('.db')), lista(pen).join() + r.stderr);
  const suelta = path.join(tmp, 'suelta.db');
  fs.writeFileSync(suelta, descifrar(fs.readFileSync(path.join(pen, enPen)), codigo));
  chequear('Y se abre', leer(suelta) === 'Producto de prueba');

  // ---------- no perder nunca copias por esto ----------
  for (let i = 10; i < 25; i++) fs.writeFileSync(path.join(drive, `el-manantial-2026-01-${i}-20-30.zip${i % 2 ? '.cifrado' : ''}`), 'x');
  fs.writeFileSync(path.join(drive, 'foto de la familia.zip'), 'x');
  r = correr('src/copia-drive.js');
  const quedan = lista(drive).filter((f) => /^el-manantial-/.test(f));
  chequear('Quedan las últimas 12, cifradas o no, y no toca lo ajeno', quedan.length === 12 && quedan.includes(cif) && lista(drive).includes('foto de la familia.zip'), quedan.join());
  fs.writeFileSync(archivoCodigo, 'roto');
  const cuantas = lista(drive).length;
  r = correr('src/copia-drive.js');
  chequear('Con el archivo del código roto falla y lo dice: no sube sin cifrar', r.status === 1 && /dañado/.test(r.stderr) && lista(drive).length === cuantas, r.stdout + r.stderr);
} catch (e) { mal++; console.log('  SE CORTÓ: ' + e.stack); }
db.close();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows a veces tarda en soltar el archivo */ }
console.log(`\n${ok} pruebas OK, ${mal} fallas\n`);
process.exit(mal ? 1 : 0);
