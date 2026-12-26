'use strict';

/**
 * Balance a N dias.
 *
 * Mira para los dos lados desde hoy:
 *   - los ULTIMOS N dias: cuanto se vendio, cuanto de eso entro en plata,
 *     cuanto se fio, cuanto se cobro de las cuentas corrientes y cuanto salio.
 *   - los PROXIMOS N dias: que cheques se acreditan y cuales hay que cubrir.
 *
 * Un cheque es plata recien cuando se cobra: hasta ese dia figura en lo que
 * viene. Recibirlo (en una venta o en un pago de cuenta) no cuenta como que
 * entro; si se lo contara ahi, estaria dos veces, y un rechazado quedaria
 * sumando para siempre.
 *
 * Solo usa lo que el sistema tiene registrado. No conoce sueldos, alquiler
 * ni impuestos: es el balance de la mercaderia y de los cheques, no la
 * contabilidad completa del negocio.
 */

const { db } = require('./db');
const { hoy, sumarDias } = require('./fechas');
const { CUENTA_CORRIENTE } = require('./documentos');

const CHEQUE = 'Cheque';

function redondear(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function balance(dias, depositoId = 0) {
  const n = Math.min(365, Math.max(1, Math.round(Number(dias) || 30)));
  const dep = Number(depositoId) || 0;
  const dia = hoy();
  const desde = sumarDias(dia, -(n - 1));   // los ultimos N dias incluyen hoy
  const hasta = sumarDias(dia, n);          // los proximos N dias arrancan manana... e incluyen hoy lo pendiente

  const filtroDoc = dep ? 'AND d.deposito_id = @dep' : '';
  const filtroCc = dep ? 'AND (m.deposito_id = @dep OR m.deposito_id IS NULL)' : '';
  const filtroMov = dep ? 'AND m.deposito_id = @dep' : '';
  const filtroCh = dep ? 'AND (ch.deposito_id = @dep OR ch.deposito_id IS NULL)' : '';
  // Las fechas se guardan con hora: "hasta hoy" es "antes de mañana". Comparar la
  // columna tal cual, sin recortarla, deja usar el indice.
  const p = { dep, desde, dia, hasta, manana: sumarDias(dia, 1), cc: CUENTA_CORRIENTE };

  // ---------- ultimos N dias ----------

  const ventas = db.prepare(`
    SELECT substr(d.fecha, 1, 10) AS dia,
           COALESCE(d.forma_pago, 'Sin indicar') AS forma_pago,
           COUNT(*) AS cantidad, SUM(d.total) AS total
      FROM documentos d
     WHERE d.tipo = 'venta' AND d.estado = 'emitida'
       AND d.fecha >= @desde AND d.fecha < @manana ${filtroDoc}
     GROUP BY 1, 2
  `).all(p);

  const cobros = db.prepare(`
    SELECT substr(m.fecha, 1, 10) AS dia, COALESCE(m.forma_pago, 'Efectivo') AS forma_pago,
           COUNT(*) AS cantidad, SUM(m.importe) AS total
      FROM cc_movimientos m
     WHERE m.tipo = 'pago' AND m.anulado = 0
       AND m.fecha >= @desde AND m.fecha < @manana ${filtroCc}
     GROUP BY 1, 2
  `).all(p);

  // Compras: entradas por compra que tengan el costo cargado
  const compras = db.prepare(`
    SELECT substr(m.fecha, 1, 10) AS dia, COUNT(*) AS cantidad,
           SUM(m.cantidad * m.costo_unitario) AS total,
           SUM(CASE WHEN m.costo_unitario IS NULL THEN 1 ELSE 0 END) AS sin_costo
      FROM movimientos m
     WHERE m.tipo = 'entrada' AND m.motivo = 'compra'
       AND m.fecha >= @desde AND m.fecha < @manana ${filtroMov}
     GROUP BY 1
  `).all(p);

  // Cheques que ya pasaron por el banco: los propios debitados y los de clientes cobrados
  const chequesCerrados = (estado) => db.prepare(`
    SELECT ch.fecha_estado AS dia, COUNT(*) AS cantidad, SUM(ch.importe) AS total
      FROM cheques ch
     WHERE ch.estado = @estado
       AND ch.fecha_estado BETWEEN @desde AND @dia ${filtroCh}
     GROUP BY 1
  `).all({ ...p, estado });
  const chequesPagados = chequesCerrados('debitado');
  const chequesEntrados = chequesCerrados('cobrado');

  // Costo de lo vendido, para estimar la ganancia bruta. El costo se carga sin
  // IVA y el precio de venta lo incluye: para compararlos hay que sacarselo.
  const costoVendido = db.prepare(`
    SELECT COALESCE(SUM(i.cantidad
             * CASE WHEN i.ingresada_en = 'bulto' THEN pr.unidades_por_bulto ELSE 1 END
             * COALESCE(pr.ultimo_costo, 0)), 0) AS costo,
           SUM(CASE WHEN i.producto_id IS NOT NULL AND pr.ultimo_costo IS NULL THEN 1 ELSE 0 END) AS sin_costo,
           COALESCE(SUM(CASE WHEN i.producto_id IS NOT NULL AND pr.ultimo_costo IS NOT NULL
             THEN i.subtotal / (1 + COALESCE(pr.alicuota_iva, 21) / 100.0) END), 0) AS vendido_con_costo
      FROM documento_items i
      JOIN documentos d ON d.id = i.documento_id
      LEFT JOIN productos pr ON pr.id = i.producto_id
     WHERE d.tipo = 'venta' AND d.estado = 'emitida'
       AND d.fecha >= @desde AND d.fecha < @manana ${filtroDoc}
  `).get(p);

  const porDia = new Map();
  const diaDe = (f) => {
    if (!porDia.has(f)) porDia.set(f, { fecha: f, entro: 0, salio: 0, vendido: 0, fiado: 0 });
    return porDia.get(f);
  };
  for (let f = desde; f <= dia; f = sumarDias(f, 1)) diaDe(f);

  const formas = new Map();
  const sumarForma = (forma, total) => formas.set(forma, (formas.get(forma) || 0) + total);
  let vendido = 0; let fiado = 0; let contado = 0; let cantidadVentas = 0;
  let enCheques = 0;     // recibido en cheques en el periodo, se hayan cobrado o no
  let ventasEnMano = 0; let cobrosEnMano = 0;
  for (const v of ventas) {
    vendido += v.total; cantidadVentas += v.cantidad;
    diaDe(v.dia).vendido += v.total;
    if (v.forma_pago === CUENTA_CORRIENTE) {
      fiado += v.total; diaDe(v.dia).fiado += v.total;
    } else {
      contado += v.total;
      if (v.forma_pago === CHEQUE) { enCheques += v.total; continue; }
      ventasEnMano += v.total; diaDe(v.dia).entro += v.total;
      sumarForma(v.forma_pago, v.total);
    }
  }
  let cobrado = 0;
  for (const c of cobros) {
    cobrado += c.total;
    if (c.forma_pago === CHEQUE) { enCheques += c.total; continue; }
    cobrosEnMano += c.total; diaDe(c.dia).entro += c.total;
    sumarForma(c.forma_pago, c.total);
  }
  let chequesCobrados = 0;
  for (const c of chequesEntrados) {
    chequesCobrados += c.total;
    diaDe(c.dia).entro += c.total;
    sumarForma(CHEQUE, c.total);
  }
  let comprado = 0; let comprasSinCosto = 0;
  for (const c of compras) {
    comprado += c.total || 0; comprasSinCosto += c.sin_costo || 0;
  }
  let chequesDebitados = 0;
  for (const c of chequesPagados) {
    chequesDebitados += c.total;
    if (porDia.has(c.dia)) diaDe(c.dia).salio += c.total;
  }

  const entro = ventasEnMano + cobrosEnMano + chequesCobrados;
  // Las compras y los cheques propios pueden ser la misma plata (se compra y
  // se paga con cheque). Para no restarla dos veces, se toma lo que SALIO DE
  // VERDAD: los cheques debitados. Las compras se muestran aparte, como dato.
  const salio = chequesDebitados;

  // ---------- proximos N dias ----------

  const chequesFuturos = db.prepare(`
    SELECT ch.id, ch.tipo, ch.numero, ch.banco, ch.importe, ch.fecha_cobro, ch.estado,
           ch.contraparte, cl.nombre AS cliente_nombre
      FROM cheques ch LEFT JOIN clientes cl ON cl.id = ch.cliente_id
     WHERE ch.estado IN ('en_cartera', 'depositado', 'entregado')
       AND ch.fecha_cobro <= @hasta ${filtroCh}
     ORDER BY ch.fecha_cobro, ch.id
  `).all(p);

  const futuro = new Map();
  const futDe = (f) => {
    if (!futuro.has(f)) futuro.set(f, { fecha: f, entra: 0, sale: 0 });
    return futuro.get(f);
  };
  for (let f = dia; f <= hasta; f = sumarDias(f, 1)) futDe(f);

  let aCobrar = 0; let aPagar = 0; let atrasadoCobrar = 0; let atrasadoPagar = 0;
  for (const ch of chequesFuturos) {
    const atrasado = ch.fecha_cobro < dia;
    ch.atrasado = atrasado;
    // Lo que ya paso la fecha y sigue pendiente se cuenta para hoy
    const f = atrasado ? dia : ch.fecha_cobro;
    if (ch.tipo === 'recibido') {
      aCobrar += ch.importe; futDe(f).entra += ch.importe;
      if (atrasado) atrasadoCobrar += ch.importe;
    } else {
      aPagar += ch.importe; futDe(f).sale += ch.importe;
      if (atrasado) atrasadoPagar += ch.importe;
    }
  }

  let acumulado = 0; let peorDia = null;
  const serieFutura = Array.from(futuro.values()).map((f) => {
    acumulado = redondear(acumulado + f.entra - f.sale);
    if (!peorDia || acumulado < peorDia.acumulado) peorDia = { fecha: f.fecha, acumulado };
    return { fecha: f.fecha, entra: redondear(f.entra), sale: redondear(f.sale), acumulado };
  });

  // ---------- posicion de hoy ----------

  // Lo que deben las cuentas corrientes, a precio de hoy
  const deudas = require('./ctacte').totalesDeCuentas(dep);
  const teDeben = deudas.a_cobrar;

  const inventario = db.prepare(`
    SELECT COALESCE(SUM(COALESCE(pr.ultimo_costo, 0) * s.stock_actual), 0) AS valor
      FROM stock_deposito s JOIN productos pr ON pr.id = s.producto_id
     WHERE pr.activo = 1 AND s.se_maneja = 1 ${dep ? 'AND s.deposito_id = @dep' : ''}
  `).get(p).valor;

  return {
    dias: n,
    hoy: dia,
    pasado: {
      desde,
      hasta: dia,
      ventas: cantidadVentas,
      vendido: redondear(vendido),
      contado: redondear(contado),
      fiado: redondear(fiado),
      cobrado_cuentas: redondear(cobrado),
      // De que se compone lo que entro
      entro_ventas: redondear(ventasEnMano),
      entro_cuentas: redondear(cobrosEnMano),
      entro_cheques: redondear(chequesCobrados),
      recibido_en_cheques: redondear(enCheques),
      entro: redondear(entro),
      salio: redondear(salio),
      resultado: redondear(entro - salio),
      comprado: redondear(comprado),
      compras_sin_costo: comprasSinCosto,
      cheques_debitados: redondear(chequesDebitados),
      costo_vendido: redondear(costoVendido.costo),
      vendido_con_costo: redondear(costoVendido.vendido_con_costo),
      ganancia_bruta: redondear(costoVendido.vendido_con_costo - costoVendido.costo),
      renglones_sin_costo: costoVendido.sin_costo || 0,
      formas_de_pago: Array.from(formas.entries())
        .map(([forma, total]) => ({ forma, total: redondear(total) }))
        .sort((a, b) => b.total - a.total),
      por_dia: Array.from(porDia.values()).map((d) => ({
        fecha: d.fecha, entro: redondear(d.entro), salio: redondear(d.salio),
        vendido: redondear(d.vendido), fiado: redondear(d.fiado),
      })),
    },
    futuro: {
      desde: dia,
      hasta,
      a_cobrar: redondear(aCobrar),
      a_pagar: redondear(aPagar),
      neto: redondear(aCobrar - aPagar),
      atrasado_cobrar: redondear(atrasadoCobrar),
      atrasado_pagar: redondear(atrasadoPagar),
      peor_dia: peorDia && peorDia.acumulado < 0 ? peorDia : null,
      por_dia: serieFutura,
      cheques: chequesFuturos,
    },
    posicion: {
      te_deben: redondear(teDeben),
      clientes_con_deuda: deudas.clientes_con_deuda,
      inventario: redondear(inventario),
    },
  };
}

module.exports = { balance };
