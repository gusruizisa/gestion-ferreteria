// Pruebas de usuarios, permisos, cuenta corriente y balance.
//   node pruebas/ventas-y-usuarios.js     (o npm test, que corre todas)
const { levantar } = require('./base');
const crypto = require('crypto');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const cuerpo = (o) => ({ method: 'POST', body: JSON.stringify(o) });
const claveNueva = () => crypto.randomBytes(9).toString('hex');

(async () => {
  const s = await levantar();
  const { pedir, anonimo } = s;
  console.log('\nPRUEBAS DE USUARIOS, CUENTA CORRIENTE Y BALANCE\n');

  // ---------- acceso ----------
  let r = await anonimo('/productos');
  chequear('Sin sesión no se ve nada', r.estado === 401 && r.cuerpo.codigo === 'sin_sesion');
  r = await anonimo('/ventas', cuerpo({}));
  chequear('Sin sesión no se puede vender', r.estado === 401);
  r = await anonimo('/primer-usuario', cuerpo({ usuario: 'intruso', nombre: 'X', clave: claveNueva() }));
  chequear('El alta inicial se cierra cuando ya hay un dueño', r.estado === 409);
  r = await anonimo('/sesion', cuerpo({ usuario: s.dueno.usuario, clave: 'no-es-la-clave' }));
  chequear('Rechaza una clave incorrecta', r.estado === 401);
  r = await anonimo('/sesion', cuerpo({ usuario: 'no-existe', clave: 'no-es-la-clave' }));
  chequear('El mensaje no delata si el usuario existe', r.estado === 401 && r.cuerpo.error === 'Usuario o clave incorrectos');
  r = await pedir('/usuarios', { ...cuerpo({}), headers: { Origin: 'http://otra-pagina.example' } });
  chequear('Rechaza un pedido que viene de otra página', r.estado === 403);
  r = await pedir('/sesion');
  chequear('La sesión no devuelve la huella de la clave',
    r.cuerpo.data.usuario.rol === 'dueno' && !JSON.stringify(r.cuerpo).includes('clave_hash'));

  // ---------- usuarios y roles ----------
  r = await pedir('/usuarios', cuerpo({ usuario: 'corta', nombre: 'Clave Corta', rol: 'mostrador', clave: '123' }));
  chequear('No acepta una clave de menos de 8 caracteres', r.estado === 400);
  r = await pedir('/usuarios', cuerpo({ usuario: 'Con Espacios', nombre: 'X', rol: 'mostrador', clave: claveNueva() }));
  chequear('No acepta un usuario con espacios', r.estado === 400);

  const provMostrador = claveNueva();
  r = await pedir('/usuarios', cuerpo({ usuario: 'mostra', nombre: 'Marta Mostrador', rol: 'mostrador', clave: provMostrador }));
  chequear('El dueño crea un usuario de mostrador', r.estado === 200 && r.cuerpo.data.debe_cambiar_clave === 1);
  const idMostrador = r.cuerpo.data.id;
  r = await pedir('/usuarios', cuerpo({ usuario: 'MOSTRA', nombre: 'Otra', rol: 'deposito', clave: claveNueva() }));
  chequear('No deja repetir un usuario (aunque cambien las mayúsculas)', r.estado === 400);

  let mostra = await s.ingresar('mostra', provMostrador);
  chequear('El usuario nuevo entra con la clave provisoria', !!mostra);
  r = await mostra('/productos');
  chequear('Con la clave provisoria no puede hacer nada todavía', r.estado === 403 && r.cuerpo.codigo === 'cambiar_clave');
  const claveMostrador = claveNueva();
  r = await mostra('/sesion/clave', cuerpo({ clave_actual: provMostrador, clave_nueva: claveMostrador }));
  chequear('Elige su propia clave', r.estado === 200);
  r = await mostra('/productos');
  chequear('Al cambiar la clave, la sesión vieja deja de servir', r.estado === 401);
  chequear('La clave provisoria ya no sirve', (await s.ingresar('mostra', provMostrador)) === null);
  mostra = await s.ingresar('mostra', claveMostrador);
  chequear('Entra con su clave nueva', !!mostra && (await mostra('/productos')).estado === 200);

  const provDeposito = claveNueva();
  const claveDeposito = claveNueva();
  await pedir('/usuarios', cuerpo({ usuario: 'depo', nombre: 'Dario Depósito', rol: 'deposito', clave: provDeposito }));
  let depo = await s.ingresar('depo', provDeposito);
  await depo('/sesion/clave', cuerpo({ clave_actual: provDeposito, clave_nueva: claveDeposito }));
  depo = await s.ingresar('depo', claveDeposito);

  chequear('Mostrador no ve el balance', (await mostra('/balance')).estado === 403);
  chequear('Mostrador no administra usuarios', (await mostra('/usuarios')).estado === 403);
  chequear('Depósito no ve las ventas', (await depo('/documentos')).estado === 403);
  chequear('Depósito no ve las cuentas corrientes', (await depo('/cuentas')).estado === 403);
  chequear('Depósito no ve los cheques', (await depo('/cheques')).estado === 403);

  const cat = (await pedir('/catalogos')).cuerpo.data;
  const [L1] = cat.depositos;

  r = await mostra('/productos', cuerpo({ nombre: 'PRUEBA no deberia', unidad: 'un', deposito_id: L1.id }));
  chequear('Mostrador no puede crear productos', r.estado === 403);
  r = await depo('/productos', cuerpo({
    nombre: 'PRUEBA Cemento 50 kg', unidad: 'bolsa', deposito_id: L1.id,
    precio_venta: 10000, ultimo_costo: 7000, stock_inicial: 100, responsable: 'Nombre Inventado',
  }));
  chequear('Depósito sí puede crear productos', r.estado === 200, JSON.stringify(r.cuerpo));
  const prod = r.cuerpo.data.id;

  r = await pedir('/movimientos?deposito=' + L1.id);
  chequear('El movimiento queda a nombre de quien inició sesión, no de lo que se escribió',
    r.cuerpo.data[0].responsable === 'Dario Depósito', r.cuerpo.data[0].responsable);

  r = await mostra('/movimientos', cuerpo({ producto_id: prod, deposito_id: L1.id, tipo: 'ajuste', motivo: 'inventario', cantidad: 5 }));
  chequear('Mostrador no puede hacer ajustes de inventario', r.estado === 403);
  r = await mostra('/movimientos', cuerpo({ producto_id: prod, deposito_id: L1.id, tipo: 'entrada', motivo: 'compra', cantidad: 10, costo_unitario: 7000 }));
  chequear('Mostrador sí puede registrar una entrada', r.estado === 200);

  r = await pedir('/usuarios/1', { method: 'PUT', body: JSON.stringify({ rol: 'mostrador' }) });
  chequear('No se puede quedar el sistema sin ningún dueño', r.estado === 400);
  r = await pedir('/usuarios/1', { method: 'PUT', body: JSON.stringify({ activo: 0 }) });
  chequear('El dueño no puede desactivarse a sí mismo', r.estado === 400);

  // ---------- cuenta corriente ----------
  const item = { producto_id: prod, cantidad: 10 };

  r = await mostra('/ventas', cuerpo({ deposito_id: L1.id, forma_pago: 'Cuenta corriente', items: [item] }));
  chequear('No se puede fiar a "Consumidor final"', r.estado === 400);
  r = await pedir('/productos/' + prod);
  chequear('La venta rechazada no descontó stock', r.cuerpo.data.stock_total === 110);

  r = await mostra('/ventas', cuerpo({
    deposito_id: L1.id, cliente_nombre: 'Obra Pérez', forma_pago: 'Cuenta corriente', items: [item],
    entrega: 150000,
  }));
  chequear('La entrega no puede superar el total', r.estado === 400);

  r = await mostra('/ventas', cuerpo({
    deposito_id: L1.id, cliente_nombre: 'Obra Pérez', forma_pago: 'Cuenta corriente', items: [item],
    entrega: 30000, entrega_forma: 'Efectivo',
  }));
  chequear('Venta en cuenta corriente con entrega', r.estado === 200, JSON.stringify(r.cuerpo));
  const venta1 = r.cuerpo.data;
  const cliente = venta1.cliente_id;
  chequear('Le abre la ficha al cliente nuevo', !!cliente);
  chequear('El comprobante informa la entrega y el saldo',
    venta1.cuenta && venta1.cuenta.entrega === 30000 && venta1.cuenta.saldo === 70000, JSON.stringify(venta1.cuenta));

  r = await mostra('/ventas', cuerpo({ deposito_id: L1.id, cliente_nombre: 'obra pérez', forma_pago: 'Cuenta corriente', items: [{ producto_id: prod, cantidad: 5 }] }));
  const venta2 = r.cuerpo.data;
  chequear('Una segunda venta va a la misma cuenta', venta2.cliente_id === cliente && venta2.cuenta.saldo === 120000);

  r = await mostra('/ventas', cuerpo({ deposito_id: L1.id, forma_pago: 'Efectivo', items: [{ producto_id: prod, cantidad: 2 }] }));
  chequear('Una venta al contado no toca ninguna cuenta', r.estado === 200 && !r.cuerpo.data.cuenta);

  r = await mostra(`/clientes/${cliente}/pagos`, cuerpo({ importe: 0 }));
  chequear('Rechaza un pago en cero', r.estado === 400);
  r = await mostra(`/clientes/${cliente}/pagos`, cuerpo({ importe: 1000, fecha: '2999-01-01' }));
  chequear('Rechaza un pago con fecha futura', r.estado === 400);
  r = await mostra(`/clientes/${cliente}/pagos`, cuerpo({ importe: 20000, forma_pago: 'Transferencia' }));
  chequear('Registra un pago y devuelve el saldo', r.estado === 200 && r.cuerpo.data.saldo === 100000);
  const pagoTransferencia = r.cuerpo.data.movimiento.id;
  chequear('El pago queda a nombre de quien lo cobró', r.cuerpo.data.movimiento.responsable === 'Marta Mostrador');

  r = await mostra(`/clientes/${cliente}/pagos`, cuerpo({ importe: 50000, forma_pago: 'Cheque' }));
  chequear('Un pago con cheque pide los datos del cheque', r.estado === 400);
  r = await mostra(`/clientes/${cliente}/pagos`, cuerpo({
    importe: 50000, forma_pago: 'Cheque', cheque: { numero: '777001', banco: 'Macro', fecha_cobro: '2030-01-15' },
  }));
  chequear('Pago con cheque', r.estado === 200 && r.cuerpo.data.saldo === 50000);
  const pagoCheque = r.cuerpo.data.movimiento;
  r = await mostra('/cheques?q=777001');
  const cheque = r.cuerpo.data[0];
  chequear('El cheque quedó cargado también en Cheques', cheque && cheque.importe === 50000 && cheque.cliente_id === cliente && cheque.id === pagoCheque.cheque_id);

  r = await pedir('/cheques/' + cheque.id, { method: 'DELETE' });
  chequear('No deja borrar un cheque que respalda un pago', r.estado === 400);

  r = await mostra(`/cheques/${cheque.id}/estado`, cuerpo({ estado: 'rechazado' }));
  chequear('Si el cheque vuelve rechazado, la deuda se vuelve a cargar',
    r.estado === 200 && r.cuerpo.data.cuenta_recargada && r.cuerpo.data.cuenta_recargada.saldo === 100000, JSON.stringify(r.cuerpo));

  r = await mostra(`/clientes/${cliente}/cargos`, cuerpo({ concepto: 'Saldo anterior (cuaderno)', importe: 15000, fecha: '2026-01-10' }));
  chequear('Carga a mano el saldo que venía del cuaderno', r.estado === 200 && r.cuerpo.data.saldo === 115000);
  const cargoManual = r.cuerpo.data.movimiento.id;

  r = await mostra(`/clientes/${cliente}/cuenta`);
  const cta = r.cuerpo.data;
  const vigentes = cta.movimientos.filter((m) => !m.anulado);
  chequear('La cuenta lista todos los renglones en orden', cta.movimientos.length === 7 && cta.movimientos[0].concepto.includes('cuaderno'));
  chequear('Lo que debe renglón por renglón suma el saldo de la cuenta',
    Math.round(cta.pendientes.reduce((a, p) => a + p.importe_hoy, 0) - cta.credito) === cta.saldo && cta.saldo === 115000, vigentes.length);
  // Los pagos ya cancelaron la mercaderia de antes: lo del cuaderno se cargo despues y sigue debiendose
  chequear('Sabe desde cuándo debe (lo más viejo sin pagar)', cta.debe_desde === '2026-01-10', cta.debe_desde);

  r = await mostra(`/clientes/${cliente}/cuenta?desde=2026-06-01`);
  chequear('Por tramo muestra solo esa parte de la historia', r.cuerpo.data.movimientos.length === 6 && r.cuerpo.data.saldo === 115000);

  r = await mostra(`/cuentas/movimientos/${pagoTransferencia}/anular`, cuerpo({ motivo: 'prueba' }));
  chequear('Mostrador no puede anular un pago', r.estado === 403);
  r = await pedir(`/cuentas/movimientos/${pagoTransferencia}/anular`, cuerpo({}));
  chequear('Para anular hay que anotar el motivo', r.estado === 400);
  r = await pedir(`/cuentas/movimientos/${pagoTransferencia}/anular`, cuerpo({ motivo: 'Se cargó dos veces' }));
  chequear('El dueño anula un pago y la deuda vuelve', r.estado === 200 && r.cuerpo.data.saldo === 135000 && r.cuerpo.data.movimiento.anulado_por === s.dueno.nombre);
  r = await pedir(`/cuentas/movimientos/${pagoTransferencia}/anular`, cuerpo({ motivo: 'otra vez' }));
  chequear('No se anula dos veces', r.estado === 400);

  r = await pedir(`/clientes/${cliente}/cuenta`);
  const cargoVenta = r.cuerpo.data.movimientos.find((m) => m.documento_id === venta2.id && m.tipo === 'cargo');
  r = await pedir(`/cuentas/movimientos/${cargoVenta.id}/anular`, cuerpo({ motivo: 'prueba' }));
  chequear('El cargo de una venta no se anula suelto: hay que anular la venta', r.estado === 400);

  r = await mostra(`/documentos/${venta2.id}/anular`, cuerpo({ motivo: 'prueba' }));
  chequear('Mostrador no puede anular ventas', r.estado === 403);
  r = await pedir(`/documentos/${venta2.id}/anular`, cuerpo({ motivo: 'Devolvió todo' }));
  chequear('El dueño anula la venta fiada', r.estado === 200);
  r = await pedir(`/clientes/${cliente}/cuenta`);
  chequear('Al anular la venta, su cargo sale de la cuenta', r.cuerpo.data.saldo === 85000, String(r.cuerpo.data.saldo));
  r = await pedir('/productos/' + prod);
  chequear('Y la mercadería vuelve al stock', r.cuerpo.data.stock_total === 98, String(r.cuerpo.data.stock_total));

  r = await pedir(`/cuentas/movimientos/${cargoManual}/anular`, cuerpo({ motivo: 'Estaba mal anotado' }));
  chequear('Un cargo manual sí se puede anular', r.estado === 200 && r.cuerpo.data.saldo === 70000);

  r = await mostra('/cuentas?solo_deuda=1');
  chequear('El listado muestra quién debe y el total a cobrar',
    r.cuerpo.data.cuentas.length === 1 && r.cuerpo.data.totales.a_cobrar === 70000 && r.cuerpo.data.totales.clientes_con_deuda === 1);

  r = await mostra(`/clientes/${cliente}/pagos`, cuerpo({ importe: 80000 }));
  chequear('Si paga de más, queda saldo a favor', r.estado === 200 && r.cuerpo.data.saldo === -10000);
  r = await mostra('/cuentas?solo_deuda=1');
  chequear('Quien tiene saldo a favor no figura como deudor',
    r.cuerpo.data.cuentas.length === 0 && r.cuerpo.data.totales.a_favor === 10000);

  r = await mostra('/clientes/' + cliente, { method: 'PUT', body: JSON.stringify({ nombre: 'Obra Pérez', telefono: '381-555-0100' }) });
  chequear('Se pueden editar los datos del cliente', r.estado === 200 && r.cuerpo.data.telefono === '381-555-0100');

  // ---------- balance ----------
  r = await pedir('/balance?dias=7');
  const b = r.cuerpo.data;
  chequear('Balance: lo vendido separa contado y fiado',
    b.pasado.vendido === 120000 && b.pasado.contado === 20000 && b.pasado.fiado === 100000, JSON.stringify(b.pasado));
  // 50.000 de esos 160.000 fueron con un cheque a 2030: entran el dia que se cobre
  chequear('Balance: lo cobrado de cuentas cuenta como plata que entró, salvo el cheque sin cobrar',
    b.pasado.cobrado_cuentas === 160000 && b.pasado.entro === 130000, `${b.pasado.cobrado_cuentas} ${b.pasado.entro}`);
  chequear('Balance: trae una fila por día', b.pasado.por_dia.length === 7 && b.futuro.por_dia.length === 8);
  // 12 x 10.000 con IVA = 99.173,55 sin IVA, menos 12 x 7.000 de costo
  chequear('Balance: estima la ganancia con el último costo, sin el IVA', b.pasado.ganancia_bruta === 15173.55, String(b.pasado.ganancia_bruta));

  const enDiez = new Date(); enDiez.setDate(enDiez.getDate() + 10);
  const dos = (n) => String(n).padStart(2, '0');
  const fecha10 = `${enDiez.getFullYear()}-${dos(enDiez.getMonth() + 1)}-${dos(enDiez.getDate())}`;
  await pedir('/cheques', cuerpo({ tipo: 'emitido', numero: '900001', banco: 'Nación', importe: 250000, fecha_cobro: fecha10, contraparte: 'Proveedor' }));
  await pedir('/cheques', cuerpo({ tipo: 'recibido', numero: '900002', banco: 'Macro', importe: 90000, fecha_cobro: fecha10, contraparte: 'Cliente' }));
  r = await pedir('/balance?dias=30');
  chequear('Balance: proyecta los cheques que vienen',
    r.cuerpo.data.futuro.a_pagar === 250000 && r.cuerpo.data.futuro.a_cobrar === 90000 && r.cuerpo.data.futuro.neto === -160000);
  chequear('Balance: avisa el día en que no alcanza',
    r.cuerpo.data.futuro.peor_dia && r.cuerpo.data.futuro.peor_dia.fecha === fecha10 && r.cuerpo.data.futuro.peor_dia.acumulado === -160000);
  r = await pedir('/balance?dias=7');
  chequear('Balance: a 7 días ese cheque todavía no entra', r.cuerpo.data.futuro.a_pagar === 0);

  // ---------- códigos de barras ----------
  r = await pedir('/productos/' + prod, { method: 'PUT', body: JSON.stringify({ codigo_barras: '7790001000017', deposito_id: 0 }) });
  chequear('Se le carga el código de barras a un producto', r.estado === 200);
  r = await pedir('/productos?deposito=' + L1.id + '&q=7790001000017');
  chequear('El producto se encuentra por su código', r.cuerpo.data.length === 1 && r.cuerpo.data[0].producto_id === prod);
  r = await pedir('/productos', cuerpo({ nombre: 'PRUEBA Otro producto', unidad: 'un', deposito_id: L1.id, codigo_barras: '7790001000017' }));
  chequear('Dos productos no pueden tener el mismo código de barras', r.estado === 400, JSON.stringify(r.cuerpo));
  r = await pedir('/productos/' + prod, { method: 'PUT', body: JSON.stringify({ codigo_barras: '7790001000017', nombre: 'PRUEBA Cemento 50 kg', deposito_id: 0 }) });
  chequear('Guardar el producto con su propio código no da error', r.estado === 200);

  // ---------- baja de un usuario ----------
  r = await pedir('/usuarios/' + idMostrador, { method: 'PUT', body: JSON.stringify({ activo: 0 }) });
  chequear('El dueño desactiva un usuario', r.estado === 200);
  chequear('Su sesión abierta se corta en el acto', (await mostra('/productos')).estado === 401);
  chequear('Y ya no puede volver a entrar', (await s.ingresar('mostra', claveMostrador)) === null);

  // ---------- freno a los intentos ----------
  let ultimo;
  for (let i = 0; i < 6; i++) ultimo = await anonimo('/sesion', cuerpo({ usuario: 'depo', clave: 'adivinando' }));
  chequear('Después de varios intentos fallidos, frena', ultimo.estado === 429);
  chequear('Frenado, ni la clave correcta entra (hay que esperar)', (await s.ingresar('depo', claveDeposito)) === null);

  await s.cerrar();
  console.log(`\n${ok} pruebas OK, ${mal} fallas\n`);
  process.exit(mal ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
