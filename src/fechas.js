'use strict';

/**
 * Fechas en hora LOCAL de la PC del corralon.
 *
 * Antes cada modulo armaba la fecha con toISOString(), que devuelve la hora
 * de Greenwich: una venta hecha a las 22:00 quedaba con fecha del dia siguiente.
 * Todo lo que se guarda en la base pasa por aca.
 */

const dos = (n) => String(n).padStart(2, '0');

/** "2026-11-16" */
function hoy(d = new Date()) {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

/** "2026-11-16 18:30:05" */
function ahora(d = new Date()) {
  return `${hoy(d)} ${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
}

/** Suma (o resta) dias a una fecha AAAA-MM-DD. */
function sumarDias(fecha, dias) {
  const d = new Date(String(fecha).slice(0, 10) + 'T12:00:00');
  d.setDate(d.getDate() + Number(dias || 0));
  return hoy(d);
}

/** El primer dia del mes que viene. */
function mesQueViene(fecha) {
  const [a, m] = String(fecha).split('-').map(Number);
  return hoy(new Date(a, m, 1, 12));
}

/** Valida que sea una fecha AAAA-MM-DD real. */
function fechaValida(texto) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(texto || ''))) return false;
  const [a, m, d] = texto.split('-').map(Number);
  const f = new Date(a, m - 1, d, 12);
  return f.getFullYear() === a && f.getMonth() === m - 1 && f.getDate() === d;
}

module.exports = { hoy, ahora, sumarDias, mesQueViene, fechaValida };
