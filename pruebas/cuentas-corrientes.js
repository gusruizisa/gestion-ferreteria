// Pruebas de la cuenta corriente en mercaderia (a precio del dia) y por sucursal.
//   node pruebas/cuentas-corrientes.js     (o npm test, que corre todas)
const { levantar } = require('./base');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const cuerpo = (o) => ({ method: 'POST', body: JSON.stringify(o) });
const PUT = (o) => ({ method: 'PUT', body: JSON.stringify(o) });
const ver = (r) => JSON.stringify(r.cuerpo).slice(0, 300);

(async () => {
  const s = await levantar();
  const { pedir } = s;
  console.log('\nPRUEBAS DE CUENTA CORRIENTE EN MERCADERÍA\n');
  try {
    const cat = (await pedir('/catalogos')).cuerpo.data;
    chequear('Hay tres sucursales', cat.depositos.length === 3, cat.depositos.map((d) => d.nombre).join(', '));
    const [L1, L2, L3] = cat.depositos;

    const nuevoProducto = async (nombre, precio) => (await pedir('/productos', cuerpo({
      nombre, unidad: 'bolsa', deposito_id: L1.id, precio_venta: precio, stock_inicial: 100,
    }))).cuerpo.data.id;
    const cemento = await nuevoProducto('PRUEBA Cemento', 1000);
    const cal = await nuevoProducto('PRUEBA Cal', 500);
    const sinPrecio = (await pedir('/productos', cuerpo({ nombre: 'PRUEBA Sin precio', unidad: 'un', deposito_id: L1.id }))).cuerpo.data.id;
    const precio = (id, p) => pedir('/productos/' + id, PUT({ precio_venta: p, deposito_id: L1.id }));

    // ---------- alta con sucursal obligatoria ----------
    let r = await pedir('/clientes', cuerpo({ nombre: 'Obra Gómez' }));
    chequear('No deja crear una cuenta sin elegir la sucursal', r.estado === 400 && /sucursal/.test(r.cuerpo.error), ver(r));
    r = await pedir('/clientes', cuerpo({ nombre: 'Obra Gómez', deposito_id: L2.id }));
    chequear('Crea la cuenta en la sucursal elegida', r.estado === 200 && r.cuerpo.data.deposito_id === L2.id, ver(r));
    const gomez = r.cuerpo.data.id;
    r = await pedir(`/clientes/${gomez}/cuenta`);
    chequear('Una cuenta nueva arranca en cero', r.cuerpo.data.saldo === 0 && r.cuerpo.data.cliente.deposito_nombre === L2.nombre);

    // ---------- la deuda se carga con productos ----------
    r = await pedir(`/clientes/${gomez}/cargos`, cuerpo({ items: [] }));
    chequear('Para cargar deuda hay que poner productos', r.estado === 400);
    r = await pedir(`/clientes/${gomez}/cargos`, cuerpo({ items: [{ producto_id: sinPrecio, cantidad: 1 }] }));
    chequear('Un producto sin precio de venta no se puede fiar', r.estado === 400 && /precio de venta/.test(r.cuerpo.error), ver(r));
    r = await pedir(`/clientes/${gomez}/cargos`, cuerpo({
      fecha: '2026-03-01', items: [{ producto_id: cemento, cantidad: 10 }, { producto_id: cal, cantidad: 4 }],
    }));
    chequear('Carga lo que se llevó: 10 cemento a 1.000 + 4 cal a 500', r.estado === 200 && r.cuerpo.data.saldo === 12000, ver(r));
    r = await pedir('/productos/' + cemento);
    chequear('Cargar deuda del cuaderno no toca el stock', r.cuerpo.data.stock_total === 100);

    // ---------- sube el precio: sube la deuda ----------
    await precio(cemento, 1500);
    r = await pedir(`/clientes/${gomez}/cuenta`);
    chequear('Si sube el cemento a 1.500, la deuda se actualiza sola', r.cuerpo.data.saldo === 17000, String(r.cuerpo.data.saldo));
    const pc = r.cuerpo.data.pendientes.find((p) => p.producto_id === cemento);
    chequear('Muestra cada renglón con el precio de hoy', pc.precio_hoy === 1500 && pc.importe_hoy === 15000 && pc.precio_original === 1000);

    // ---------- un pago cancela mercaderia al precio del dia ----------
    r = await pedir(`/clientes/${gomez}/pagos`, cuerpo({ importe: 6000 }));
    chequear('Paga 6.000: cancela 4 bolsas a 1.500 y debe 11.000', r.cuerpo.data.saldo === 11000, ver(r));
    await precio(cemento, 2000);
    r = await pedir(`/clientes/${gomez}/cuenta`);
    chequear('Lo pagado ya no se actualiza: solo suben las 6 bolsas que faltan', r.cuerpo.data.saldo === 14000, String(r.cuerpo.data.saldo));
    chequear('Debe desde el día que se lo llevó', r.cuerpo.data.debe_desde === '2026-03-01');

    // ---------- lo que no es producto queda fijo ----------
    r = await pedir(`/clientes/${gomez}/cargos`, cuerpo({ items: [{ descripcion: 'Flete a la obra', cantidad: 1, precio_unitario: 3000 }] }));
    chequear('Se puede cargar un flete con importe fijo', r.cuerpo.data.saldo === 17000, ver(r));
    await precio(cal, 1000);
    r = await pedir(`/clientes/${gomez}/cuenta`);
    chequear('El flete no cambia; la cal sí (4 a 1.000)', r.cuerpo.data.saldo === 19000, String(r.cuerpo.data.saldo));

    // ---------- descuento ----------
    r = await pedir('/clientes', cuerpo({ nombre: 'Juan Descuento', deposito_id: L3.id }));
    const juan = r.cuerpo.data.id;
    r = await pedir(`/clientes/${juan}/cargos`, cuerpo({ items: [{ producto_id: cemento, cantidad: 1, precio_unitario: 1800 }] }));
    await precio(cemento, 2500);
    r = await pedir(`/clientes/${juan}/cuenta`);
    chequear('Si se fió con descuento, el descuento se respeta al actualizar (1.800 → 2.250)', r.cuerpo.data.saldo === 2250, String(r.cuerpo.data.saldo));

    // ---------- anular un pago ----------
    r = await pedir(`/clientes/${gomez}/cuenta`);
    const saldoAntes = r.cuerpo.data.saldo;
    const pago = r.cuerpo.data.movimientos.find((m) => m.tipo === 'pago');
    r = await pedir(`/cuentas/movimientos/${pago.id}/anular`, cuerpo({ motivo: 'prueba' }));
    chequear('Al anular el pago, las 4 bolsas vuelven a deberse a precio de hoy (+10.000)', r.cuerpo.data.saldo === saldoAntes + 10000, `${saldoAntes} -> ${r.cuerpo.data.saldo}`);

    // ---------- saldo a favor ----------
    r = await pedir(`/clientes/${juan}/pagos`, cuerpo({ importe: 5000 }));
    chequear('Si paga de más queda a favor', r.cuerpo.data.saldo === -2750, ver(r));
    r = await pedir(`/clientes/${juan}/cargos`, cuerpo({ items: [{ producto_id: cal, cantidad: 1 }] }));
    chequear('Lo que se lleva después se paga con lo que tenía a favor', r.cuerpo.data.saldo === -1750, ver(r));
    await precio(cal, 5000);
    r = await pedir(`/clientes/${juan}/cuenta`);
    chequear('Lo que ya pagó con su saldo a favor no se actualiza', r.cuerpo.data.saldo === -1750, String(r.cuerpo.data.saldo));

    // ---------- por sucursal ----------
    const venta = (await pedir('/ventas', cuerpo({
      deposito_id: L1.id, cliente_nombre: 'Corralón Vecino', forma_pago: 'Cuenta corriente', items: [{ producto_id: cal, cantidad: 2 }],
    }))).cuerpo.data;
    chequear('Una venta fiada queda en la cuenta', venta.cuenta && venta.cuenta.saldo === 10000, ver({ cuerpo: venta }));
    r = await pedir(`/clientes/${venta.cliente_id}/cuenta`);
    chequear('El cliente que se abre al fiar queda en la sucursal de la venta', r.cuerpo.data.cliente.deposito_id === L1.id);
    await precio(cal, 6000);
    r = await pedir(`/clientes/${venta.cliente_id}/cuenta`);
    chequear('La venta fiada también se actualiza con el precio', r.cuerpo.data.saldo === 12000, String(r.cuerpo.data.saldo));

    r = await pedir('/cuentas?deposito=' + L2.id);
    chequear('Con una sucursal elegida, ve solo sus clientes', r.cuerpo.data.cuentas.length === 1 && r.cuerpo.data.cuentas[0].nombre === 'Obra Gómez', ver(r));
    const deGomez = r.cuerpo.data.totales.a_cobrar;
    r = await pedir('/cuentas?deposito=' + L1.id);
    chequear('Cada sucursal tiene su total a cobrar', r.cuerpo.data.totales.a_cobrar === 12000 && r.cuerpo.data.cuentas.length === 1, ver(r));
    r = await pedir('/cuentas');
    const ps = r.cuerpo.data.por_sucursal;
    chequear('Con todos los depósitos: total general y una fila por sucursal',
      r.cuerpo.data.totales.a_cobrar === deGomez + 12000 && ps.length === 3 &&
      ps.find((x) => x.deposito_id === L2.id).a_cobrar === deGomez && ps.find((x) => x.deposito_id === L3.id).a_favor === 1750, ver(r));

    r = await pedir('/clientes/' + juan, PUT({ nombre: 'Juan Descuento', deposito_id: L1.id }));
    chequear('Se puede pasar un cliente a otra sucursal', r.cuerpo.data.deposito_id === L1.id);

    r = await pedir('/balance?dias=7&deposito=' + L1.id);
    chequear('El balance de la sucursal muestra lo que le deben a precio de hoy', r.cuerpo.data.posicion.te_deben === 12000, ver(r));
  } catch (e) {
    mal++;
    console.log('  FALLA inesperada:', e.stack);
  } finally {
    await s.cerrar();
  }
  console.log(`\n${ok} bien, ${mal} mal\n`);
  process.exit(mal ? 1 : 0);
})();
