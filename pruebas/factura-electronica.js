// Pruebas de factura electronica contra un ARCA simulado (no sale a internet).
//   node pruebas/factura-electronica.js     (o npm test, que corre todas)
const { levantar } = require('./base');
const simulado = require('./arca-simulado');
const { certificarPedido } = require('../src/arca/certificado-prueba');

let ok = 0, mal = 0;
function chequear(titulo, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${titulo}`); }
  else { mal++; console.log(`  FALLA ${titulo}  ${detalle}`); }
}
const cuerpo = (o) => ({ method: 'POST', body: JSON.stringify(o) });
const PUT = (o) => ({ method: 'PUT', body: JSON.stringify(o) });
const ver = (r) => JSON.stringify(r.cuerpo).slice(0, 300);

(async () => {
  const arca = simulado.crear();
  const puertoArca = await arca.escuchar();
  const s = await levantar({
    env: {
      MANANTIAL_ARCA_WSAA: `http://127.0.0.1:${puertoArca}/wsaa`,
      MANANTIAL_ARCA_WSFE: `http://127.0.0.1:${puertoArca}/wsfe`,
    },
  });
  const { pedir } = s;
  console.log('\nPRUEBAS DE FACTURA ELECTRÓNICA (ARCA simulado)\n');

  try {
    const cat = (await pedir('/catalogos')).cuerpo.data;
    const L1 = cat.depositos[0];
    chequear('Al principio la facturación no está habilitada', cat.facturacion.habilitada === false);

    // ---------- configuracion ----------
    let r = await pedir('/facturacion', PUT({ cuit: '20-11111111-3', punto_venta: 3 }));
    chequear('Rechaza un CUIT con el dígito verificador mal', r.estado === 400);
    r = await pedir('/facturacion/pedido', cuerpo({ ambiente: 'homologacion' }));
    chequear('Sin CUIT no deja generar el pedido de certificado', r.estado === 400);
    r = await pedir('/facturacion', PUT({ cuit: '20-11111111-2', punto_venta: 3, razon_social: 'Prueba S.A.' }));
    chequear('Guarda los datos fiscales', r.estado === 200 && r.cuerpo.data.datos.cuit === '20111111112', ver(r));
    chequear('Avisa que falta el certificado', r.cuerpo.data.faltantes.includes('certificado de ARCA'));
    r = await pedir('/facturacion', PUT({ ambiente: 'produccion' }));
    chequear('No deja pasar a producción con datos incompletos', r.estado === 400 && /domicilio/.test(r.cuerpo.error), ver(r));

    const venta1 = (await pedir('/ventas', cuerpo({ deposito_id: L1.id, items: [{ descripcion: 'Flete', cantidad: 1, precio_unitario: 1210 }] }))).cuerpo.data;
    r = await pedir(`/ventas/${venta1.id}/facturar`, cuerpo({}));
    chequear('Sin certificado no factura y explica qué falta', r.estado === 400 && /certificado/.test(r.cuerpo.error), ver(r));

    r = await pedir('/facturacion/pedido', cuerpo({ ambiente: 'homologacion' }));
    chequear('Genera el pedido de certificado', r.estado === 200 && /BEGIN CERTIFICATE REQUEST/.test(r.cuerpo.data.pedido));
    const pedido = r.cuerpo.data.pedido;
    chequear('La clave privada no sale del sistema', !/PRIVATE KEY/.test(JSON.stringify(r.cuerpo)));

    r = await pedir('/facturacion/certificado', cuerpo({ ambiente: 'homologacion', certificado: 'hola' }));
    chequear('Rechaza algo que no es un certificado', r.estado === 400);
    const certAjeno = certificarPedido(require('../src/arca/firma').generarPedido({ cuit: '20111111112' }).csrPem);
    r = await pedir('/facturacion/certificado', cuerpo({ ambiente: 'homologacion', certificado: certAjeno }));
    chequear('Rechaza un certificado que no es de este pedido', r.estado === 400 && /no corresponde/.test(r.cuerpo.error), ver(r));
    r = await pedir('/facturacion/certificado', cuerpo({ ambiente: 'homologacion', certificado: certificarPedido(pedido) }));
    chequear('Instala el certificado de ARCA', r.estado === 200 && r.cuerpo.data.certificados.homologacion.instalado, ver(r));
    chequear('Queda lista para facturar', r.cuerpo.data.lista_para_facturar === true, ver(r));

    r = await pedir('/facturacion/probar', cuerpo({}));
    chequear('La prueba de conexión entra a ARCA', r.cuerpo.data.acceso === 'OK' && r.cuerpo.data.ultimos['Factura B'] === 0, ver(r));

    // ---------- factura B a consumidor final ----------
    r = await pedir(`/ventas/${venta1.id}/facturar`, cuerpo({}));
    const fb = r.cuerpo.data;
    chequear('Factura B a consumidor final', r.estado === 200 && fb.nombre === 'Factura B' && fb.estado === 'autorizada', ver(r));
    chequear('Tiene CAE y número 00003-00000001', /^\d{14}$/.test(fb.cae) && fb.numero_texto === '00003-00000001', ver(r));
    chequear('Desarma el IVA del precio: 1.210 = 1.000 + 210', fb.neto === 1000 && fb.iva === 210 && fb.total === 1210, ver(r));
    chequear('Trae el QR de ARCA', /^https:\/\/www\.afip\.gob\.ar\/fe\/qr\/\?p=/.test(fb.qr));
    const qr = JSON.parse(Buffer.from(fb.qr.split('p=')[1], 'base64').toString());
    chequear('El QR lleva CUIT, tipo, número, importe y CAE', qr.cuit === 20111111112 && qr.tipoCmp === 6 &&
      qr.nroCmp === 1 && qr.importe === 1210 && String(qr.codAut) === fb.cae && !('nroDocRec' in qr), JSON.stringify(qr));
    chequear('Al ser consumidor final va con documento 99', /<ar:DocTipo>99<\/ar:DocTipo>/.test(arca.estado.pedidos[0]) &&
      /<ar:CondicionIVAReceptorId>5</.test(arca.estado.pedidos[0]));
    r = await pedir(`/ventas/${venta1.id}/facturar`, cuerpo({}));
    chequear('No deja facturar dos veces la misma venta', r.estado === 400 && /ya tiene/.test(r.cuerpo.error));

    // ---------- factura A con IVA mixto ----------
    r = await pedir('/productos', cuerpo({
      nombre: 'PRUEBA Varilla 8 mm', unidad: 'barra', deposito_id: L1.id, precio_venta: 1105, alicuota_iva: 10.5, stock_inicial: 50,
    }));
    const varilla = r.cuerpo.data.id;
    r = await pedir('/productos', cuerpo({
      nombre: 'PRUEBA Cemento 25 kg', unidad: 'bolsa', deposito_id: L1.id, precio_venta: 9999.99, stock_inicial: 50,
    }));
    const cemento = r.cuerpo.data.id;
    r = await pedir('/productos', cuerpo({ nombre: 'PRUEBA Rara', unidad: 'un', deposito_id: L1.id, alicuota_iva: 19 }));
    chequear('Rechaza una alícuota de IVA que no existe', r.estado === 400);

    r = await pedir('/clientes', cuerpo({ nombre: 'Constructora Prueba', cuit: '30-11111111-9', condicion_iva: 1, deposito_id: L1.id }));
    const cliente = r.cuerpo.data;
    const venta2 = (await pedir('/ventas', cuerpo({
      deposito_id: L1.id, cliente_id: cliente.id, cliente_nombre: cliente.nombre,
      items: [{ producto_id: varilla, cantidad: 3 }, { producto_id: cemento, cantidad: 7 }],
    }))).cuerpo.data;
    r = await pedir(`/ventas/${venta2.id}/facturar`, cuerpo({}));
    chequear('CUIT del cliente inválido: lo frena antes de mandar', r.estado === 400 && /no es válido/.test(r.cuerpo.error), ver(r));
    await pedir('/clientes/' + cliente.id, PUT({ nombre: cliente.nombre, cuit: '30-22222222-9', condicion_iva: 1 }));
    r = await pedir(`/ventas/${venta2.id}/facturar`, cuerpo({}));
    const fa = r.cuerpo.data;
    chequear('A un Responsable Inscripto le hace factura A', r.estado === 200 && fa.nombre === 'Factura A' && fa.estado === 'autorizada', ver(r));
    chequear('Separa el IVA 10,5 % del 21 %', fa.alicuotas.length === 2 &&
      fa.alicuotas.find((a) => a.alicuota === 10.5).base === 3000 && fa.alicuotas.find((a) => a.alicuota === 10.5).iva === 315, JSON.stringify(fa.alicuotas));
    chequear('Neto + IVA da el total exacto al centavo', Math.round((fa.neto + fa.iva) * 100) === Math.round(fa.total * 100) &&
      Math.round(fa.total * 100) === 7331493, `${fa.neto} + ${fa.iva} = ${fa.total}`);
    chequear('La factura A empieza su propia numeración', fa.numero_texto === '00003-00000001');

    // ---------- monotributista sin CUIT ----------
    const venta3 = (await pedir('/ventas', cuerpo({ deposito_id: L1.id, cliente_nombre: 'Juan Monotributo', items: [{ producto_id: cemento, cantidad: 1 }] }))).cuerpo.data;
    r = await pedir(`/ventas/${venta3.id}/facturar`, cuerpo({ condicion_iva: 6 }));
    chequear('Monotributista sin CUIT: pide el CUIT para la A', r.estado === 400 && /hace falta su CUIT/.test(r.cuerpo.error), ver(r));
    r = await pedir(`/ventas/${venta3.id}/facturar`, cuerpo({ condicion_iva: 6, documento: '20-11111111-2' }));
    chequear('Monotributista con CUIT: factura A', r.estado === 200 && r.cuerpo.data.letra === 'A', ver(r));

    // ---------- consumidor final con DNI ----------
    const venta4 = (await pedir('/ventas', cuerpo({ deposito_id: L1.id, cliente_nombre: 'Ana Pérez', items: [{ producto_id: cemento, cantidad: 2 }] }))).cuerpo.data;
    r = await pedir(`/ventas/${venta4.id}/facturar`, cuerpo({ documento: '28.123.456' }));
    chequear('Consumidor final con DNI: factura B a su nombre', r.estado === 200 && r.cuerpo.data.doc_tipo === 96 &&
      r.cuerpo.data.receptor_nombre === 'Ana Pérez' && r.cuerpo.data.numero_texto === '00003-00000002', ver(r));

    // ---------- se corta internet justo despues de que ARCA autoriza ----------
    const venta5 = (await pedir('/ventas', cuerpo({ deposito_id: L1.id, items: [{ producto_id: cemento, cantidad: 1 }] }))).cuerpo.data;
    arca.estado.cortarProxima = true;
    r = await pedir(`/ventas/${venta5.id}/facturar`, cuerpo({}));
    chequear('Si no llega la respuesta, la factura queda pendiente', r.estado === 502 && r.cuerpo.pendiente === true, ver(r));
    const pendienteId = r.cuerpo.factura_id;
    r = await pedir('/facturas?estado=pendiente');
    chequear('Aparece en la lista de pendientes', r.cuerpo.data.length === 1 && r.cuerpo.data[0].id === pendienteId);
    const pedidosAntes = arca.estado.pedidos.length;
    r = await pedir(`/facturas/${pendienteId}/reintentar`, cuerpo({}));
    chequear('Al reintentar recupera el CAE que ARCA ya había dado', r.estado === 200 && r.cuerpo.data.estado === 'autorizada' &&
      r.cuerpo.data.numero_texto === '00003-00000003', ver(r));
    chequear('...sin volver a mandarla (no sale duplicada)', arca.estado.pedidos.length === pedidosAntes);

    // ---------- ARCA caido antes de recibir ----------
    const venta6 = (await pedir('/ventas', cuerpo({ deposito_id: L1.id, items: [{ producto_id: cemento, cantidad: 1 }] }))).cuerpo.data;
    arca.estado.caido = true;
    r = await pedir(`/ventas/${venta6.id}/facturar`, cuerpo({}));
    chequear('Con ARCA caído, la venta igual queda y la factura pendiente', r.estado === 502 && r.cuerpo.pendiente === true, ver(r));
    arca.estado.caido = false;
    r = await pedir(`/ventas/${venta6.id}/facturar`, cuerpo({}));
    chequear('Al volver ARCA, se factura con el número siguiente', r.estado === 200 && r.cuerpo.data.numero_texto === '00003-00000004', ver(r));

    // ---------- rechazo ----------
    const venta7 = (await pedir('/ventas', cuerpo({ deposito_id: L1.id, items: [{ producto_id: cemento, cantidad: 1 }] }))).cuerpo.data;
    arca.estado.rechazarProxima = true;
    r = await pedir(`/ventas/${venta7.id}/facturar`, cuerpo({}));
    chequear('Un rechazo de ARCA se muestra con su motivo', r.estado === 400 && /Rechazo pedido por la prueba/.test(r.cuerpo.error), ver(r));
    r = await pedir(`/ventas/${venta7.id}/facturar`, cuerpo({}));
    chequear('Después de un rechazo se puede volver a intentar sin saltear números', r.estado === 200 && r.cuerpo.data.numero_texto === '00003-00000005', ver(r));

    // ---------- factura hecha por error: se anula sin tocar la venta ----------
    let doc6 = (await pedir('/documentos/' + venta6.id)).cuerpo.data;
    const malHecha = doc6.facturacion.comprobantes.find((f) => f.clase === 'factura' && f.estado === 'autorizada');
    const stockAntes = (await pedir('/productos/' + cemento)).cuerpo.data.stock_total;
    r = await pedir(`/facturas/${malHecha.id}/anular`, cuerpo({}));
    chequear('“Anular factura” emite la nota de crédito de esa factura', r.estado === 200 && r.cuerpo.data.nombre === 'Nota de crédito B' &&
      r.cuerpo.data.asociada.id === malHecha.id && r.cuerpo.data.total === malHecha.total, ver(r));
    doc6 = (await pedir('/documentos/' + venta6.id)).cuerpo.data;
    chequear('La venta sigue en pie y el stock no se mueve', doc6.estado === 'emitida' &&
      (await pedir('/productos/' + cemento)).cuerpo.data.stock_total === stockAntes);
    r = await pedir(`/facturas/${malHecha.id}/anular`, cuerpo({}));
    chequear('No deja anular dos veces la misma factura', r.estado === 400 && /ya está anulada/.test(r.cuerpo.error), ver(r));
    r = await pedir(`/ventas/${venta6.id}/facturar`, cuerpo({ condicion_iva: 1, documento: '30-22222222-9', nombre: 'El cliente correcto' }));
    chequear('Después se vuelve a facturar bien (ahora A)', r.estado === 200 && r.cuerpo.data.letra === 'A' &&
      r.cuerpo.data.receptor_nombre === 'El cliente correcto', ver(r));
    const bienHecha = r.cuerpo.data;
    r = await pedir('/facturas?limite=100');
    chequear('En la lista figura como anulada con nota de crédito', !!r.cuerpo.data.find((f) => f.id === malHecha.id).nota_id);
    r = await pedir(`/documentos/${venta6.id}/anular`, cuerpo({ motivo: 'Devolución' }));
    const ncFinal = (await pedir('/facturas/' + r.cuerpo.data.nota_credito.id)).cuerpo.data;
    chequear('Al anular la venta, la nota de crédito es de la factura que valía', ncFinal.asociada.id === bienHecha.id && ncFinal.letra === 'A', ver({ cuerpo: ncFinal }));

    // ---------- anulacion => nota de credito ----------
    r = await pedir(`/documentos/${venta2.id}/anular`, cuerpo({ motivo: 'Devolvió todo' }));
    chequear('Anular una venta facturada emite la nota de crédito', r.estado === 200 && r.cuerpo.data.nota_credito?.estado === 'autorizada', ver(r));
    const nc = (await pedir('/facturas/' + r.cuerpo.data.nota_credito.id)).cuerpo.data;
    chequear('Nota de crédito A, asociada a la factura A', nc.nombre === 'Nota de crédito A' && nc.asociada.numero_texto === fa.numero_texto &&
      nc.total === fa.total, ver({ cuerpo: nc }));
    chequear('ARCA recibió el comprobante asociado', /<ar:CbteAsoc><ar:Tipo>1<\/ar:Tipo><ar:PtoVta>3<\/ar:PtoVta><ar:Nro>1</.test(arca.estado.pedidos.at(-1)));
    r = await pedir(`/ventas/${venta2.id}/facturar`, cuerpo({}));
    chequear('Una venta anulada no se factura', r.estado === 400);

    arca.estado.caido = true;
    r = await pedir(`/documentos/${venta4.id}/anular`, cuerpo({ motivo: 'Error' }));
    chequear('Si ARCA no responde, la venta se anula igual y la nota queda pendiente',
      r.estado === 200 && r.cuerpo.data.estado === 'anulada' && r.cuerpo.data.nota_credito?.estado === 'pendiente', ver(r));
    arca.estado.caido = false;
    r = await pedir(`/ventas/${venta4.id}/nota-credito`, cuerpo({}));
    chequear('La nota pendiente se emite después', r.estado === 200 && r.cuerpo.data.nombre === 'Nota de crédito B', ver(r));

    // ---------- permisos ----------
    await pedir('/usuarios', cuerpo({ usuario: 'mostra', nombre: 'Marta', rol: 'mostrador', clave: 'provisoria-123' }));
    let mostra = await s.ingresar('mostra', 'provisoria-123');
    await mostra('/sesion/clave', cuerpo({ clave_actual: 'provisoria-123', clave_nueva: 'definitiva-456' }));
    mostra = await s.ingresar('mostra', 'definitiva-456');
    r = await mostra('/facturacion');
    chequear('El mostrador no ve la configuración fiscal', r.estado === 403);
    const venta8 = (await mostra('/ventas', cuerpo({ deposito_id: L1.id, items: [{ producto_id: cemento, cantidad: 1 }] }))).cuerpo.data;
    r = await mostra(`/ventas/${venta8.id}/facturar`, cuerpo({}));
    chequear('El mostrador sí puede facturar', r.estado === 200 && r.cuerpo.data.responsable === 'Marta', ver(r));
    r = await mostra(`/facturas/${r.cuerpo.data.id}/anular`, cuerpo({}));
    chequear('Anular una factura queda para el dueño', r.estado === 403);

    r = await pedir('/documentos/' + venta8.id);
    chequear('La venta muestra su factura', r.cuerpo.data.facturacion.comprobantes[0].estado === 'autorizada');
    chequear('Pidió un solo permiso de acceso para todo (lo reutiliza)', arca.estado.logins === 1, String(arca.estado.logins));

    // ---------- una pendiente no traba a las demas ----------
    const vender = async (total) => (await pedir('/ventas', cuerpo({
      deposito_id: L1.id, items: [{ descripcion: 'Flete', cantidad: 1, precio_unitario: total }] }))).cuerpo.data;
    const facturar = (v, d = {}) => pedir(`/ventas/${v.id}/facturar`, cuerpo(d));
    const facturaDe = async (v) => (await pedir('/documentos/' + v.id)).cuerpo.data.facturacion.comprobantes;
    const anular = (v) => pedir(`/documentos/${v.id}/anular`, cuerpo({ motivo: 'prueba' }));
    const autorizadas = () => Object.keys(arca.estado.emitidos).length;

    const vA = await vender(1000), vB = await vender(2000);
    arca.estado.perderProxima = true;
    r = await facturar(vA);
    chequear('Si el pedido no llega a ARCA, queda pendiente', r.cuerpo.pendiente === true, ver(r));
    r = await facturar(vB);
    const numeroB = r.cuerpo.data && r.cuerpo.data.numero;
    chequear('Una factura pendiente no traba a la de otra venta', r.estado === 200 && r.cuerpo.data.estado === 'autorizada', ver(r));
    r = await facturar(vA);
    chequear('Y la pendiente sale después, con el número que sigue', r.estado === 200 && r.cuerpo.data.numero === numeroB + 1, ver(r));

    // La que si llego se recupera aunque la pida otra venta
    const vC = await vender(3000), vD = await vender(3500);
    arca.estado.cortarProxima = true;
    await facturar(vC);
    let antes = autorizadas();
    r = await facturar(vD);
    const comC = (await facturaDe(vC))[0];
    chequear('Al facturar otra venta se recupera la que ARCA ya tenía', r.estado === 200 && comC.estado === 'autorizada' && comC.numero === r.cuerpo.data.numero - 1, JSON.stringify(comC));
    chequear('Sin duplicarla en ARCA', autorizadas() === antes + 1);

    // ---------- anular una venta con la factura pendiente ----------
    const vE = await vender(4000);
    arca.estado.cortarProxima = true;
    await facturar(vE);
    r = await anular(vE);
    let com = await facturaDe(vE);
    chequear('Venta anulada que ARCA sí había facturado: sale la nota de crédito', r.cuerpo.data.nota_credito?.estado === 'autorizada' &&
      com.length === 2 && com.every((f) => f.estado === 'autorizada'), JSON.stringify(com.map((f) => f.clase + ':' + f.estado)));

    const vF = await vender(4500);
    arca.estado.perderProxima = true;
    await facturar(vF);
    antes = autorizadas();
    r = await anular(vF);
    com = await facturaDe(vF);
    chequear('Venta anulada que ARCA nunca recibió: la factura se descarta', !r.cuerpo.data.nota_credito && com.length === 1 &&
      com[0].estado === 'rechazada' && /se anuló/.test(com[0].error) && autorizadas() === antes, JSON.stringify(com));

    const vG = await vender(4700);
    arca.estado.cortarProxima = true;
    await facturar(vG);
    arca.estado.caido = true;
    r = await anular(vG);
    chequear('Sin internet la venta se anula igual y la factura queda por resolver', r.estado === 200 && r.cuerpo.data.nota_credito?.estado === 'pendiente', ver(r));
    arca.estado.caido = false;
    const idG = (await facturaDe(vG))[0].id;
    r = await pedir(`/facturas/${idG}/reintentar`, cuerpo({}));
    com = await facturaDe(vG);
    chequear('Al reintentar, no queda facturada una venta anulada', r.estado === 200 && r.cuerpo.data.clase === 'nota_credito' &&
      com.length === 2 && com.every((f) => f.estado === 'autorizada'), ver(r));

    const vH = await vender(4800);
    arca.estado.perderProxima = true;
    await facturar(vH);
    arca.estado.caido = true;
    await anular(vH);
    arca.estado.caido = false;
    antes = autorizadas();
    r = await pedir(`/facturas/${(await facturaDe(vH))[0].id}/reintentar`, cuerpo({}));
    chequear('Reintentar una venta anulada que ARCA no tiene no la emite', r.estado === 200 && r.cuerpo.data.estado === 'rechazada' && autorizadas() === antes, ver(r));

    // ---------- corregir los datos de una pendiente ----------
    const vI = await vender(5000);
    arca.estado.perderProxima = true;
    await facturar(vI);
    r = await facturar(vI, { condicion_iva: 1, documento: '30-44444444-0', nombre: 'Obra SA' });
    chequear('Una pendiente que no salió se puede corregir (B a A con CUIT)', r.estado === 200 && r.cuerpo.data.nombre === 'Factura A' &&
      r.cuerpo.data.receptor_nombre === 'Obra SA' && (await facturaDe(vI)).length === 1, ver(r));
    chequear('No quedó nada pendiente', (await pedir('/facturas?estado=pendiente')).cuerpo.data.length === 0);
  } catch (e) {
    mal++;
    console.log('  FALLA inesperada:', e.stack);
  } finally {
    await s.cerrar();
    await arca.cerrar();
  }

  console.log(`\n${ok} bien, ${mal} mal\n`);
  process.exit(mal ? 1 : 0);
})();
