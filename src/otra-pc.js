'use strict';

/**
 * Prepara la carpeta para usar el sistema en otra PC del mismo local.
 *
 *   node src/otra-pc.js
 *
 * Deja en "para-otra-pc\El Manantial" el programa y el archivo direccion.txt con
 * la direccion de esta PC y la huella de su certificado. Se copia a la otra PC y listo.
 */

const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { certificado } = require('./red');

const PUERTO = (Number(process.env.PORT) || 4321) + 1;
const ORIGEN = process.env.MANANTIAL_VENTANA || path.join(__dirname, '..', 'ventana');
const DESTINO = process.env.MANANTIAL_OTRA_PC || path.join(__dirname, '..', 'para-otra-pc', 'El Manantial');
const ARCHIVOS = ['ElManantial.exe', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll'];

/** La direccion de esta PC en la red: la de la placa por la que sale a internet. No manda nada. */
function miDireccion() {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.on('error', reject);
    s.connect(53, '192.0.2.1', () => { const { address } = s.address(); s.close(); resolve(address); });
  });
}

(async () => {
  try {
    const faltan = ARCHIVOS.filter((a) => !fs.existsSync(path.join(ORIGEN, a)));
    if (faltan.length) throw new Error(`primero hay que compilar la ventana (ver ventana/LEEME.md). Falta: ${faltan.join(', ')}`);
    const ip = await miDireccion();
    fs.mkdirSync(DESTINO, { recursive: true });
    for (const a of ARCHIVOS) fs.copyFileSync(path.join(ORIGEN, a), path.join(DESTINO, a));
    fs.writeFileSync(path.join(DESTINO, 'direccion.txt'), `https://${ip}:${PUERTO}\r\n${certificado().huella}\r\n`);
    console.log(`\n  Listo: ${DESTINO}`);
    console.log('\n  1. Copiá la carpeta "El Manantial" a la otra PC con un pendrive.');
    console.log('  2. Ahí, abrí ElManantial.exe (se le puede hacer un acceso directo).');
    console.log(`\n  Se conecta a ${ip}. Si esa dirección cambia, hay que volver a hacer esto:`);
    console.log('  conviene pedir que a esta PC le dejen una IP fija.\n');
  } catch (e) {
    console.error(`\n  No se pudo preparar: ${e.message}\n`);
    process.exitCode = 1;
  }
})();
