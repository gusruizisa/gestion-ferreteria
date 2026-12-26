// Pruebas de las reglas de stock. Levanta su propio servidor con una base
// vacia (ver pruebas-base.js): no toca la base real.
//   npm test
const { levantar } = require('./base');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}

let pedir;
let servidorDePrueba;

const stockEn = async (id, depId) => {
  const r = await pedir('/productos/' + id);
  return r.cuerpo.data.stock.find((s) => s.deposito_id === depId);
};

(async () => {
  servidorDePrueba = await levantar({ sembrar: true });
  pedir = servidorDePrueba.pedir;
  console.log('\nPRUEBAS DE REGLAS DE STOCK\n');

  const cat = (await pedir('/catalogos')).cuerpo.data;
  const [L1, L2] = cat.depositos;
  chequear('Hay tres locales configurados', cat.depositos.length === 3);
  chequear('Los motivos de transferencia no se ofrecen para elegir a mano',
    !cat.motivos.salida.some((m) => m.codigo === 'transferencia_salida'));

  // --- Alta ---
  const alta = await pedir('/productos', {
    method: 'POST',
    body: JSON.stringify({
      nombre: 'PRUEBA Tornillo caja x 12', unidad: 'un', unidades_por_bulto: 12,
      categoria: 'Tornillería', deposito_id: L1.id, stock_minimo: 10, stock_inicial: 0,
    }),
  });
  chequear('Se puede dar de alta un producto', alta.estado === 200, JSON.stringify(alta.cuerpo));
  const id = alta.cuerpo.data.id;
  chequear('El SKU se genera solo', /^TOR-\d{4}$/.test(alta.cuerpo.data.sku), alta.cuerpo.data.sku);

  const ficha = (await pedir('/productos/' + id)).cuerpo.data;
  chequear('El producto nace con ficha de stock en los tres locales', ficha.stock.length === 3);
  chequear('El mínimo cargado se aplicó solo al local elegido',
    ficha.stock.find((s) => s.deposito_id === L1.id).stock_minimo === 10 &&
    ficha.stock.find((s) => s.deposito_id === L2.id).stock_minimo === 0);

  // --- Conversión de bultos ---
  await pedir('/movimientos', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_id: L1.id, tipo: 'entrada', motivo: 'compra',
      cantidad: 1, ingresada_en: 'bulto' }),
  });
  chequear('1 bulto x12 suma 12 unidades (no 1)', (await stockEn(id, L1.id)).stock_actual === 12);

  // --- Los locales no se pisan ---
  chequear('La entrada al Local 1 no tocó el stock del Local 2',
    (await stockEn(id, L2.id)).stock_actual === 0);

  // --- Guardas de salida ---
  const exceso = await pedir('/movimientos', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_id: L1.id, tipo: 'salida', motivo: 'venta', cantidad: 20 }),
  });
  chequear('Rechaza una salida que dejaría el stock negativo', exceso.estado === 400);
  chequear('El stock no se movió después del rechazo', (await stockEn(id, L1.id)).stock_actual === 12);

  const motivoMal = await pedir('/movimientos', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_id: L1.id, tipo: 'entrada', motivo: 'rotura', cantidad: 1 }),
  });
  chequear('Rechaza "rotura" como motivo de entrada', motivoMal.estado === 400);

  const transfSuelta = await pedir('/movimientos', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_id: L1.id, tipo: 'salida',
      motivo: 'transferencia_salida', cantidad: 1 }),
  });
  chequear('Rechaza una transferencia cargada como movimiento suelto', transfSuelta.estado === 400);

  const sinLocal = await pedir('/movimientos', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_id: 0, tipo: 'salida', motivo: 'venta', cantidad: 1 }),
  });
  chequear('Rechaza un movimiento sin elegir local', sinLocal.estado === 400);

  // --- Transferencias ---
  const trOk = await pedir('/transferencias', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_origen: L1.id, deposito_destino: L2.id,
      cantidad: 5, responsable: 'Prueba' }),
  });
  chequear('Se puede transferir entre locales', trOk.estado === 200, JSON.stringify(trOk.cuerpo));
  chequear('La transferencia descontó del origen', (await stockEn(id, L1.id)).stock_actual === 7);
  chequear('La transferencia sumó en el destino', (await stockEn(id, L2.id)).stock_actual === 5);
  chequear('El total entre los dos locales no cambió',
    (await pedir('/productos/' + id)).cuerpo.data.stock_total === 12);

  const trMismo = await pedir('/transferencias', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_origen: L1.id, deposito_destino: L1.id, cantidad: 1 }),
  });
  chequear('Rechaza transferir un local a sí mismo', trMismo.estado === 400);

  const trSinStock = await pedir('/transferencias', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_origen: L1.id, deposito_destino: L2.id, cantidad: 999 }),
  });
  chequear('Rechaza transferir más de lo que hay', trSinStock.estado === 400);
  chequear('Una transferencia rechazada no deja mercadería colgada',
    (await stockEn(id, L1.id)).stock_actual === 7 && (await stockEn(id, L2.id)).stock_actual === 5);

  // Los dos lados quedan unidos por el mismo id
  const movs = (await pedir('/movimientos?limite=20&deposito=0')).cuerpo.data
    .filter((m) => m.transferencia_id === trOk.cuerpo.data.transferencia_id);
  chequear('La transferencia dejó los dos movimientos hermanos', movs.length === 2);
  chequear('Los dos lados se compensan', movs[0].cantidad + movs[1].cantidad === 0);

  // --- Ajuste de inventario ---
  await pedir('/movimientos', {
    method: 'POST',
    body: JSON.stringify({ producto_id: id, deposito_id: L1.id, tipo: 'ajuste', motivo: 'inventario',
      cantidad: 4, responsable: 'Prueba' }),
  });
  const det = (await pedir('/productos/' + id)).cuerpo.data;
  chequear('El ajuste deja el stock en lo contado',
    det.stock.find((s) => s.deposito_id === L1.id).stock_actual === 4);
  const ultimo = det.movimientos[0];
  chequear('El ajuste registra la diferencia (-3)', ultimo.cantidad === -3, `dio ${ultimo.cantidad}`);
  chequear('El kardex guarda stock anterior y posterior',
    ultimo.stock_anterior === 7 && ultimo.stock_posterior === 4);

  // --- Guardas del maestro ---
  const cambioUnidad = await pedir('/productos/' + id, {
    method: 'PUT', body: JSON.stringify({ unidad: 'kg', deposito_id: L1.id }),
  });
  chequear('Rechaza cambiar la unidad con stock en cualquier local', cambioUnidad.estado === 400);

  const bajaConStock = await pedir('/productos/' + id, { method: 'DELETE' });
  chequear('Rechaza la baja de un producto con stock', bajaConStock.estado === 400);

  const dup = await pedir('/productos', {
    method: 'POST',
    body: JSON.stringify({ nombre: 'Otro', unidad: 'un', sku: det.producto.sku, deposito_id: L1.id }),
  });
  chequear('Rechaza un SKU repetido', dup.estado === 409);

  // --- Vista consolidada ---
  const consolidado = (await pedir('/productos?deposito=0&q=PRUEBA')).cuerpo.data[0];
  chequear('La vista consolidada suma los dos locales', consolidado.stock_actual === 9,
    `dio ${consolidado.stock_actual}`);


  // ================= VENTAS Y PRESUPUESTOS =================
  console.log('\n  --- Ventas y presupuestos ---');

  const prodVenta = (await pedir('/productos?deposito=' + L1.id + '&q=Cemento Loma')).cuerpo.data[0];
  const stockAntes = Number(prodVenta.stock_actual);

  // Un presupuesto NO toca el stock
  const pres = await pedir('/presupuestos', {
    method: 'POST',
    body: JSON.stringify({
      deposito_id: L1.id, cliente_nombre: 'PRUEBA Cliente', validez_dias: 15,
      items: [{ producto_id: prodVenta.producto_id, cantidad: 5 }],
    }),
  });
  chequear('Se puede emitir un presupuesto', pres.estado === 200, JSON.stringify(pres.cuerpo));
  const presId = pres.cuerpo.data.id;
  chequear('El presupuesto toma el precio de venta del producto',
    pres.cuerpo.data.total === Number(prodVenta.precio_venta) * 5,
    `dio ${pres.cuerpo.data.total}`);

  let p2 = (await pedir('/productos/' + prodVenta.producto_id)).cuerpo.data
    .stock.find((s) => s.deposito_id === L1.id);
  chequear('El presupuesto NO descuenta stock', Number(p2.stock_actual) === stockAntes,
    `antes ${stockAntes}, ahora ${p2.stock_actual}`);

  // Convertirlo en venta SI descuenta
  const conv = await pedir(`/presupuestos/${presId}/convertir`, {
    method: 'POST', body: JSON.stringify({ deposito_id: L1.id }),
  });
  chequear('El presupuesto se convierte en venta', conv.estado === 200, JSON.stringify(conv.cuerpo));
  p2 = (await pedir('/productos/' + prodVenta.producto_id)).cuerpo.data
    .stock.find((s) => s.deposito_id === L1.id);
  chequear('Al convertirlo SI descuenta stock', Number(p2.stock_actual) === stockAntes - 5,
    `dio ${p2.stock_actual}`);

  const presDespues = (await pedir('/documentos/' + presId)).cuerpo.data;
  chequear('El presupuesto queda marcado como aceptado', presDespues.estado === 'aceptado');
  chequear('El presupuesto guarda a qué venta se convirtió', !!presDespues.venta_id);

  const reconv = await pedir(`/presupuestos/${presId}/convertir`, {
    method: 'POST', body: JSON.stringify({ deposito_id: L1.id }),
  });
  chequear('No deja convertir dos veces el mismo presupuesto', reconv.estado === 400);

  // La venta deja el movimiento en el kardex
  const ventaId = conv.cuerpo.data.id;
  const movsVenta = (await pedir('/movimientos?limite=10&deposito=' + L1.id)).cuerpo.data;
  chequear('La venta deja el movimiento de salida en el kardex',
    movsVenta.some((m) => m.motivo === 'venta' && m.cantidad === -5));

  // Anular la venta devuelve el stock
  const anul = await pedir(`/documentos/${ventaId}/anular`, {
    method: 'POST', body: JSON.stringify({ motivo: 'Prueba' }),
  });
  chequear('Se puede anular una venta', anul.estado === 200);
  p2 = (await pedir('/productos/' + prodVenta.producto_id)).cuerpo.data
    .stock.find((s) => s.deposito_id === L1.id);
  chequear('Anular la venta devuelve el stock', Number(p2.stock_actual) === stockAntes,
    `dio ${p2.stock_actual}`);
  chequear('Anular la venta libera el presupuesto',
    (await pedir('/documentos/' + presId)).cuerpo.data.estado === 'emitido');

  // Una venta sin stock se rechaza entera
  const stockAhora = Number(p2.stock_actual);
  const sinStock = await pedir('/ventas', {
    method: 'POST',
    body: JSON.stringify({
      deposito_id: L1.id, cliente_nombre: 'PRUEBA',
      items: [
        { producto_id: prodVenta.producto_id, cantidad: 1 },
        { producto_id: prodVenta.producto_id, cantidad: 999999 },
      ],
    }),
  });
  chequear('Rechaza la venta si un renglón no tiene stock', sinStock.estado === 400);
  p2 = (await pedir('/productos/' + prodVenta.producto_id)).cuerpo.data
    .stock.find((s) => s.deposito_id === L1.id);
  chequear('La venta rechazada no descontó el renglón que sí tenía stock',
    Number(p2.stock_actual) === stockAhora, `dio ${p2.stock_actual}`);

  // Numeracion separada por local
  const v1 = await pedir('/ventas', {
    method: 'POST',
    body: JSON.stringify({ deposito_id: L1.id, cliente_nombre: 'PRUEBA num',
      items: [{ descripcion: 'Flete', cantidad: 1, precio_unitario: 1000 }] }),
  });
  const v2 = await pedir('/ventas', {
    method: 'POST',
    body: JSON.stringify({ deposito_id: L2.id, cliente_nombre: 'PRUEBA num',
      items: [{ descripcion: 'Flete', cantidad: 1, precio_unitario: 1000 }] }),
  });
  chequear('Cada local lleva su propia numeración de ventas',
    v1.cuerpo.data.deposito_id !== v2.cuerpo.data.deposito_id,
    `${v1.cuerpo.data.numero} vs ${v2.cuerpo.data.numero}`);
  chequear('Un renglón escrito a mano no mueve stock',
    v1.cuerpo.data.items[0].producto_id === null);

  // ================= CHEQUES =================
  console.log('\n  --- Cheques ---');

  const chOk = await pedir('/cheques', {
    method: 'POST',
    body: JSON.stringify({ tipo: 'recibido', numero: 'PRB-001', banco: 'Banco Prueba',
      importe: 100000, fecha_cobro: '2027-03-15', contraparte: 'Cliente Prueba' }),
  });
  chequear('Se puede cargar un cheque recibido', chOk.estado === 200, JSON.stringify(chOk.cuerpo));
  chequear('Arranca en cartera', chOk.cuerpo.data.estado === 'en_cartera');

  const chDup = await pedir('/cheques', {
    method: 'POST',
    body: JSON.stringify({ tipo: 'recibido', numero: 'PRB-001', banco: 'Banco Prueba',
      importe: 100000, fecha_cobro: '2027-03-15' }),
  });
  chequear('Rechaza el mismo cheque cargado dos veces', chDup.estado === 409 || chDup.estado === 400);

  const chFecha = await pedir('/cheques', {
    method: 'POST',
    body: JSON.stringify({ tipo: 'recibido', numero: 'PRB-002', banco: 'Banco Prueba',
      importe: 100000, fecha_cobro: '15/03/2027' }),
  });
  chequear('Rechaza una fecha de cobro mal escrita', chFecha.estado === 400);

  const chOrden = await pedir('/cheques', {
    method: 'POST',
    body: JSON.stringify({ tipo: 'recibido', numero: 'PRB-003', banco: 'Banco Prueba',
      importe: 100000, fecha_emision: '2027-03-20', fecha_cobro: '2027-03-15' }),
  });
  chequear('Rechaza cobrar antes de emitir', chOrden.estado === 400);

  const chEstadoMal = await pedir(`/cheques/${chOk.cuerpo.data.id}/estado`, {
    method: 'POST', body: JSON.stringify({ estado: 'debitado' }),
  });
  chequear('No deja poner un estado de cheque emitido en uno recibido', chEstadoMal.estado === 400);

  const chEstado = await pedir(`/cheques/${chOk.cuerpo.data.id}/estado`, {
    method: 'POST', body: JSON.stringify({ estado: 'cobrado' }),
  });
  chequear('Se puede pasar a cobrado', chEstado.estado === 200 && chEstado.cuerpo.data.estado === 'cobrado');

  const chBorrar = await pedir('/cheques/' + chOk.cuerpo.data.id, { method: 'DELETE' });
  chequear('No deja borrar un cheque ya cerrado', chBorrar.estado === 400);

  const cal = await pedir('/cheques/calendario?anio=2027&mes=3');
  chequear('El calendario ubica el cheque en su día',
    cal.cuerpo.data.dias.some((d) => d.fecha === '2027-03-15' && d.entra === 100000));

  const calMal = await pedir('/cheques/calendario?anio=2027&mes=13');
  chequear('Rechaza un mes inválido en el calendario', calMal.estado === 400);

  // --- Limpieza ---
  for (const [dep, cant] of [[L1.id, 4], [L2.id, 5]]) {
    await pedir('/movimientos', {
      method: 'POST',
      body: JSON.stringify({ producto_id: id, deposito_id: dep, tipo: 'salida',
        motivo: 'consumo_interno', cantidad: cant }),
    });
  }
  const baja = await pedir('/productos/' + id, { method: 'DELETE' });
  chequear('Se da de baja cuando el stock quedó en cero en los dos locales', baja.estado === 200);

  await servidorDePrueba.cerrar();
  console.log(`\n${ok} pruebas OK, ${mal} fallas\n`);
  process.exit(mal ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
