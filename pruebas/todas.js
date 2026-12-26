'use strict';

// Corre todas las suites, una atras de otra, y termina con error si alguna falla.
//   npm test
const { spawnSync } = require('child_process');
const path = require('path');

const SUITES = ['stock', 'carga', 'ventas-y-usuarios', 'factura-electronica', 'cuentas-corrientes', 'seguridad', 'planilla-cheques', 'correcciones', 'registro-y-red', 'copias', 'velocidad'];

const resultado = SUITES.map((suite) => {
  const inicio = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, `${suite}.js`)], { encoding: 'utf8' });
  const ok = (r.stdout.match(/^\s*OK\b/gm) || []).length;
  const mal = (r.stdout.match(/^\s*FALLA\b/gm) || []).length;
  if (r.status !== 0) process.stdout.write(r.stdout + r.stderr);
  return { suite, ok, mal, salida: r.status, segundos: ((Date.now() - inicio) / 1000).toFixed(1) };
});

console.log('');
for (const r of resultado) {
  console.log(`  ${r.salida === 0 ? 'OK   ' : 'FALLA'}  ${r.suite.padEnd(22)} ${String(r.ok).padStart(3)} pruebas  ${r.segundos.padStart(5)} s`);
}
const total = resultado.reduce((n, r) => n + r.ok, 0);
const fallas = resultado.filter((r) => r.salida !== 0).length;
console.log(`\n  ${total} pruebas OK, ${fallas} suites con fallas\n`);
process.exit(fallas ? 1 : 0);
