'use strict';

const path = require('path');
const os = require('os');
const { crearServidor } = require('./http');
const router = require('./api');
const { DB_PATH } = require('./db');
const auth = require('./auth');
const { copiasPeriodicas } = require('./backup');
const { certificado } = require('./red');
const { lugarDe } = require('./memoria');

const PUERTO = Number(process.env.PORT) || 4321;
const PUERTO_CIFRADO = PUERTO + 1;
const RAIZ_PUBLICA = path.join(__dirname, '..', 'public');

// Si alguna ruta quedo sin permiso anotado, queda cerrada (solo dueño). Avisamos
// en la ventana para que no pase desapercibido.
const sinAnotar = auth.rutasSinAnotar(router);
if (sinAnotar.length) {
  console.warn('  ! Rutas sin permiso anotado en auth.js (quedan solo para el dueño):');
  for (const r of sinAnotar) console.warn('      ' + r);
}

const opciones = { router, raizPublica: RAIZ_PUBLICA, antes: auth.controlDeAcceso, recordar: lugarDe };

// Dos entradas: la comun, que solo atiende a esta PC (y al tunel, que corre aca y
// ya viene cifrado), y la cifrada para las otras PCs del local. Si la cifrada no
// arranca, el sistema igual abre: se sigue vendiendo en esta PC.
const servidor = crearServidor({ ...opciones, puertoCifrado: PUERTO_CIFRADO });

function abrirCifrado() {
  const avisar = (e) => {
    console.error(`  ! Las otras PCs no van a poder entrar: ${e.code === 'EADDRINUSE' ? `el puerto ${PUERTO_CIFRADO} está ocupado` : e.message}`);
  };
  try {
    const cifrado = crearServidor({ ...opciones, tls: certificado() });
    cifrado.on('error', avisar);
    cifrado.listen(PUERTO_CIFRADO, '0.0.0.0');
  } catch (e) { avisar(e); }
}

function ipsDeRed() {
  const salida = [];
  for (const nombre of Object.keys(os.networkInterfaces())) {
    for (const i of os.networkInterfaces()[nombre] || []) {
      if (i.family === 'IPv4' && !i.internal) salida.push(i.address);
    }
  }
  return salida;
}

servidor.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error('');
    console.error(`  ERROR: el puerto ${PUERTO} ya está ocupado.`);
    console.error('  Puede ser que el sistema ya esté abierto en otra ventana.');
    console.error(`  Probá entrar a http://localhost:${PUERTO}`);
    console.error('');
  } else {
    console.error('  ERROR al arrancar el servidor:', e.message);
  }
  process.exit(1);
});

// 0.0.0.0 para poder decirle al que entra por la direccion vieja cual es la nueva
servidor.listen(PUERTO, '0.0.0.0', () => {
  copiasPeriodicas();
  abrirCifrado();
  console.log('');
  console.log('  EL MANANTIAL - Control de Stock');
  console.log('  ' + '-'.repeat(44));
  console.log(`  En esta PC:          http://localhost:${PUERTO}`);
  for (const ip of ipsDeRed()) {
    console.log(`  En la red del local: https://${ip}:${PUERTO_CIFRADO}`);
  }
  console.log(`  Base de datos:       ${DB_PATH}`);
  if (!auth.hayUsuarios()) {
    console.log('');
    console.log('  PRIMERA VEZ: entrá desde ESTA PC a http://localhost:' + PUERTO);
    console.log('  y creá el usuario del dueño.');
  }
  console.log('');
  console.log('  Para cerrar el sistema: Ctrl + C');
  console.log('');
});
