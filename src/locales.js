'use strict';

/**
 * Renombra los locales. Sin argumentos, muestra como estan.
 *
 *   npm run locales
 *   npm run locales -- "Casa Central" "Sucursal Lules"
 */

const { db } = require('./db');

const nombres = process.argv.slice(2);
const depositos = db.prepare('SELECT * FROM depositos ORDER BY orden, id').all();

if (!nombres.length) {
  console.log('\nLocales configurados:\n');
  for (const d of depositos) {
    console.log(`  ${d.id}. ${d.nombre}  (código ${d.codigo})${d.es_principal ? '  — principal' : ''}`);
  }
  console.log('\nPara renombrarlos:');
  console.log('  npm run locales -- "Casa Central" "Sucursal Lules"\n');
  process.exit(0);
}

if (nombres.length !== depositos.length) {
  console.error(`\nHay ${depositos.length} locales y pasaste ${nombres.length} nombres.`);
  console.error('Tenés que pasar un nombre por cada local, en orden.\n');
  process.exit(1);
}

const upd = db.prepare('UPDATE depositos SET nombre = ? WHERE id = ?');
db.transaction(() => {
  depositos.forEach((d, i) => upd.run(nombres[i].trim(), d.id));
})();

console.log('\nListo:\n');
for (const d of db.prepare('SELECT * FROM depositos ORDER BY orden, id').all()) {
  console.log(`  ${d.id}. ${d.nombre}`);
}
console.log('');
