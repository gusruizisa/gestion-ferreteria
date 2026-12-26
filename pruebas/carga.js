// Pruebas del relevamiento: las dos pasadas y lo que NO debe dejar hacer.
const { levantar } = require('./base');
let ok = 0, mal = 0;
const chequear = (t, c, d = '') => c ? (ok++, console.log('  OK    ' + t))
                                      : (mal++, console.log('  FALLA ' + t + '  ' + d));
let pedir;
let servidorDePrueba;

(async () => {
  servidorDePrueba = await levantar();
  pedir = servidorDePrueba.pedir;
  console.log('\nPRUEBAS DE CARGA RÁPIDA\n');

  const cat = (await pedir('/catalogos')).cuerpo.data;
  const L1 = cat.depositos[0], L2 = cat.depositos[1];

  let r = await pedir('/sugeridos');
  chequear('La lista sugerida se sembró', r.cuerpo.data.conteo.total === 126);
  chequear('Arrancan todos pendientes', r.cuerpo.data.conteo.pendientes === 126);
  chequear('Vienen agrupados por rubro', r.cuerpo.data.rubros.length === 9);
  chequear('Trae la categoría del maestro sugerida',
    r.cuerpo.data.items[0].categoria_sugerida === 'Cemento y cales');

  const cemento = r.cuerpo.data.items.find((i) => i.nombre.includes('Cemento de albañilería'));
  const yeso = r.cuerpo.data.items.find((i) => i.nombre === 'Yeso');
  const arena = r.cuerpo.data.items.find((i) => i.nombre.includes('Arena fina'));

  // --- Pasada 1 ---
  r = await pedir(`/sugeridos/${cemento.id}/decision`, {
    method: 'POST', body: JSON.stringify({ decision: 'si' }) });
  chequear('Se puede decidir que sí', r.estado === 200 && r.cuerpo.data.conteo.si === 1);

  r = await pedir(`/sugeridos/${yeso.id}/decision`, {
    method: 'POST', body: JSON.stringify({ decision: 'no' }) });
  chequear('Se puede decidir que no', r.cuerpo.data.conteo.no === 1);

  r = await pedir(`/sugeridos/${arena.id}/decision`, {
    method: 'POST', body: JSON.stringify({ decision: 'a_pedido' }) });
  chequear('Se puede marcar a pedido', r.cuerpo.data.conteo.a_pedido === 1);

  r = await pedir(`/sugeridos/${yeso.id}/decision`, {
    method: 'POST', body: JSON.stringify({ decision: 'pendiente' }) });
  chequear('Se puede deshacer una decisión', r.cuerpo.data.conteo.no === 0);

  r = await pedir(`/sugeridos/${cemento.id}/decision`, {
    method: 'POST', body: JSON.stringify({ decision: 'cualquiera' }) });
  chequear('Rechaza una decisión inventada', r.estado === 400);

  r = await pedir('/sugeridos?estado=por_cargar');
  chequear('La cola del paso 2 trae solo los elegidos', r.cuerpo.data.items.length === 2);

  // --- Pasada 2 ---
  r = await pedir(`/sugeridos/${cemento.id}/producto`, {
    method: 'POST',
    body: JSON.stringify({
      deposito_id: L1.id, nombre: 'Cemento de albañilería Loma Negra Bolsa 50 kg',
      marca: 'Loma Negra', presentacion: 'Bolsa 50 kg', unidad: 'bolsa',
      unidades_por_bulto: 50, sector: 'Galpón 1', pasillo: 'A', estante: '1',
      stock_inicial: 62, precio_venta: 12500, ultimo_costo: 9800,
      codigo_barras: '7790001234567', responsable: 'Depósito',
    }),
  });
  chequear('Se carga el producto desde el sugerido', r.estado === 200, JSON.stringify(r.cuerpo).slice(0, 180));
  const prod = r.cuerpo.data.producto;
  chequear('Hereda la categoría del rubro', prod.categoria === 'Cemento y cales', prod.categoria);
  chequear('Queda con el stock contado', Number(prod.stock_actual) === 62, String(prod.stock_actual));
  chequear('Guardó la ubicación', prod.sector === 'Galpón 1' && prod.estante === '1');
  chequear('El SKU se generó solo', /^CEM-\d{4}$/.test(prod.sku), prod.sku);
  chequear('El conteo de cargados subió', r.cuerpo.data.conteo.cargados === 1);

  const movs = (await pedir('/movimientos?limite=5&deposito=' + L1.id)).cuerpo.data;
  chequear('El conteo de apertura quedó en el kardex',
    movs.some((m) => m.motivo === 'inventario' && m.cantidad === 62));

  r = await pedir(`/sugeridos/${cemento.id}/producto`, {
    method: 'POST', body: JSON.stringify({ deposito_id: L1.id, unidad: 'bolsa' }) });
  chequear('No deja cargar dos veces el mismo sugerido', r.estado === 409);

  r = await pedir(`/sugeridos/${cemento.id}/decision`, {
    method: 'POST', body: JSON.stringify({ decision: 'no' }) });
  chequear('No deja marcar "no" algo ya cargado', r.estado === 400);

  r = await pedir(`/sugeridos/${arena.id}/producto`, {
    method: 'POST', body: JSON.stringify({ deposito_id: 0, unidad: 'm3' }) });
  chequear('Exige elegir el local', r.estado === 400);

  const sinUnidad = (await pedir('/sugeridos')).cuerpo.data.items.find((i) => !i.unidad);
  r = await pedir(`/sugeridos/${sinUnidad.id}/producto`, {
    method: 'POST', body: JSON.stringify({ deposito_id: L1.id }) });
  chequear('Exige la unidad cuando no se pudo deducir', r.estado === 400);

  // --- Agregar algo que no estaba ---
  r = await pedir('/sugeridos', {
    method: 'POST',
    body: JSON.stringify({ nombre: 'Membrana líquida', rubro: 'Varios', unidad_texto: 'Balde 20 L' }) });
  chequear('Se puede agregar uno que no estaba', r.estado === 200);
  r = await pedir('/sugeridos', {
    method: 'POST', body: JSON.stringify({ nombre: 'Membrana líquida', rubro: 'Varios' }) });
  chequear('No deja repetirlo', r.estado === 409);

  // El producto cargado existe de verdad en los dos locales
  const ficha = (await pedir('/productos/' + prod.producto_id)).cuerpo.data;
  chequear('El producto nace en los tres locales', ficha.stock.length === 3);
  chequear('Solo tiene stock en el local donde se cargó',
    ficha.stock.find((s) => s.deposito_id === L2.id).stock_actual === 0);

  await servidorDePrueba.cerrar();
  console.log(`\n${ok} pruebas OK, ${mal} fallas\n`);
  process.exit(mal ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
