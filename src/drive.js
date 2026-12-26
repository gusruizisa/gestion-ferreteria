'use strict';

/** Donde esta Google Drive en esta PC. Lo usan copia-drive.js y cheques-facturas-drive.js. */

const fs = require('fs');

const esperar = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** "G:\Mi unidad" (o "My Drive"). Al prender la PC, Drive tarda un rato en aparecer. */
function miUnidad(intentos = 1) {
  for (let intento = 0; intento < intentos; intento++) {
    if (intento) esperar(15000);
    for (const letra of 'GHIJKLMNOPQRSTUVWXYZDEF') {
      for (const nombre of ['Mi unidad', 'My Drive']) {
        const c = `${letra}:\\${nombre}`;
        if (fs.existsSync(c)) return c;
      }
    }
  }
  throw new Error('No aparece el disco de Google Drive. Abrí la app de Google Drive y probá de nuevo.');
}

module.exports = { miUnidad };
