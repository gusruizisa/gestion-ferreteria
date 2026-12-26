// ARCA simulado, para las pruebas. Atiende el servicio de acceso (WSAA) y el
// de factura electronica (WSFEv1) con las mismas preguntas y respuestas que
// el real, y controla lo mismo que controla ARCA en lo que usa el sistema:
// la firma del certificado, el orden de los numeros y que los importes cierren.
//
// Se le puede pedir que "corte" la proxima respuesta, para probar que pasa
// cuando ARCA autoriza una factura pero la respuesta se pierde en el camino, o
// que "pierda" la proxima, para el caso contrario: el pedido que nunca llego.
// Con demorarProxima (en ms) la procesa tarde, aunque el sistema ya haya colgado.

const http = require('http');
const firma = require('../src/arca/firma');
const ws = require('../src/arca/servicios');

function sobre(cuerpo) {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${cuerpo}</soap:Body></soap:Envelope>`;
}
function falla(texto) {
  return sobre(`<soap:Fault><faultcode>soap:Server</faultcode><faultstring>${texto}</faultstring></soap:Fault>`);
}

function crear() {
  const estado = {
    ultimos: {},            // "pto-tipo" -> ultimo numero
    emitidos: {},           // "pto-tipo-nro" -> datos
    tokens: new Set(),
    pedidos: [],            // cada FECAESolicitar recibido, para mirar en las pruebas
    cortarProxima: false,
    perderProxima: false,
    demorarProxima: 0,
    caido: false,
    logins: 0,
  };
  const n = Number;

  function wsaa(cuerpo) {
    const cms = ws.etiqueta(cuerpo, 'in0');
    let v;
    try { v = firma.verificarCMS(cms); } catch (e) { return falla('El CMS no es valido'); }
    if (!v.ok) return falla('Firma invalida o algoritmo no soportado');
    if (!/<service>wsfe<\/service>/.test(v.contenido)) return falla('Servicio no autorizado');
    estado.logins++;
    const token = 'tok-' + Math.random().toString(36).slice(2);
    estado.tokens.add(token);
    const vence = new Date(Date.now() + 12 * 3600000).toISOString();
    const ta = `<?xml version="1.0"?><loginTicketResponse><header><expirationTime>${vence}</expirationTime></header>` +
      `<credentials><token>${token}</token><sign>firma-${token}</sign></credentials></loginTicketResponse>`;
    return sobre(`<loginCmsResponse xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov"><loginCmsReturn>${ws.escapar(ta)}</loginCmsReturn></loginCmsResponse>`);
  }

  function errores(lista) {
    return `<Errors>${lista.map(([c, m]) => `<Err><Code>${c}</Code><Msg>${m}</Msg></Err>`).join('')}</Errors>`;
  }

  function wsfe(op, cuerpo) {
    if (op === 'FEDummy') {
      return sobre('<FEDummyResponse><FEDummyResult><AppServer>OK</AppServer><DbServer>OK</DbServer><AuthServer>OK</AuthServer></FEDummyResult></FEDummyResponse>');
    }
    const token = ws.etiqueta(cuerpo, 'Token');
    const r = (contenido) => sobre(`<${op}Response xmlns="http://ar.gov.afip.dif.FEV1/"><${op}Result>${contenido}</${op}Result></${op}Response>`);
    if (!estado.tokens.has(token)) return r(errores([[600, 'ValidacionDeToken: No validaron las credenciales']]));

    if (op === 'FECompUltimoAutorizado') {
      const k = `${n(ws.etiqueta(cuerpo, 'PtoVta'))}-${n(ws.etiqueta(cuerpo, 'CbteTipo'))}`;
      return r(`<PtoVta>${ws.etiqueta(cuerpo, 'PtoVta')}</PtoVta><CbteTipo>${ws.etiqueta(cuerpo, 'CbteTipo')}</CbteTipo><CbteNro>${estado.ultimos[k] || 0}</CbteNro>`);
    }
    if (op === 'FECompConsultar') {
      const k = `${n(ws.etiqueta(cuerpo, 'PtoVta'))}-${n(ws.etiqueta(cuerpo, 'CbteTipo'))}-${n(ws.etiqueta(cuerpo, 'CbteNro'))}`;
      const e = estado.emitidos[k];
      if (!e) return r(errores([[602, 'No existen datos en nuestros registros para los parametros ingresados.']]));
      return r(`<ResultGet><DocNro>${e.doc_nro}</DocNro><CbteFch>${e.fecha}</CbteFch><ImpTotal>${e.total}</ImpTotal>` +
        `<Resultado>A</Resultado><CodAutorizacion>${e.cae}</CodAutorizacion><FchVto>${e.vto}</FchVto></ResultGet>`);
    }
    if (op === 'FECAESolicitar') {
      estado.pedidos.push(cuerpo);
      const pto = n(ws.etiqueta(cuerpo, 'PtoVta'));
      const tipo = n(ws.etiqueta(cuerpo, 'CbteTipo'));
      const desde = n(ws.etiqueta(cuerpo, 'CbteDesde'));
      const k = `${pto}-${tipo}`;
      const cab = `<FeCabResp><PtoVta>${pto}</PtoVta><CbteTipo>${tipo}</CbteTipo></FeCabResp>`;
      const rechazo = (c, m) => r(`${cab}<FeDetResp><FECAEDetResponse><Resultado>R</Resultado><CAE></CAE>` +
        `<Observaciones><Obs><Code>${c}</Code><Msg>${m}</Msg></Obs></Observaciones></FECAEDetResponse></FeDetResp>`);

      if (desde !== (estado.ultimos[k] || 0) + 1) return r(errores([[10016, 'El numero o fecha del comprobante no se corresponde con el proximo a autorizar.']]));
      const total = Number(ws.etiqueta(cuerpo, 'ImpTotal'));
      const neto = Number(ws.etiqueta(cuerpo, 'ImpNeto'));
      const iva = Number(ws.etiqueta(cuerpo, 'ImpIVA'));
      if (Math.round((neto + iva) * 100) !== Math.round(total * 100)) return rechazo(10048, 'ImpTotal debe ser igual a la suma de los importes.');
      const alics = ws.etiquetas(cuerpo, 'AlicIva');
      const sumaIva = alics.reduce((s, a) => s + Number(ws.etiqueta(a, 'Importe')), 0);
      const sumaBase = alics.reduce((s, a) => s + Number(ws.etiqueta(a, 'BaseImp')), 0);
      if (Math.round(sumaIva * 100) !== Math.round(iva * 100) || Math.round(sumaBase * 100) !== Math.round(neto * 100)) {
        return rechazo(10051, 'La suma de las alicuotas no coincide con ImpIVA / ImpNeto.');
      }
      const tasa = { 3: 0, 4: 0.105, 5: 0.21, 6: 0.27, 8: 0.05, 9: 0.025 };
      for (const a of alics) {
        const esperado = Number(ws.etiqueta(a, 'BaseImp')) * tasa[n(ws.etiqueta(a, 'Id'))];
        if (Math.abs(esperado - Number(ws.etiqueta(a, 'Importe'))) > 0.01) return rechazo(10051, 'Importe de IVA mal calculado.');
      }
      const docTipo = n(ws.etiqueta(cuerpo, 'DocTipo'));
      const cond = ws.etiqueta(cuerpo, 'CondicionIVAReceptorId');
      if (!cond) return rechazo(10242, 'El campo Condicion Frente al IVA del receptor es obligatorio.');
      if ([1, 3].includes(tipo) && docTipo !== 80) return rechazo(10013, 'Para comprobantes clase A el receptor debe identificarse con CUIT.');
      if ([3, 8].includes(tipo)) {
        const asoc = ws.etiquetas(cuerpo, 'CbteAsoc')[0];
        if (!asoc) return rechazo(10197, 'Las notas de credito deben informar el comprobante asociado.');
        const ka = `${n(ws.etiqueta(asoc, 'PtoVta'))}-${n(ws.etiqueta(asoc, 'Tipo'))}-${n(ws.etiqueta(asoc, 'Nro'))}`;
        if (!estado.emitidos[ka]) return rechazo(10040, 'El comprobante asociado no existe.');
      }
      if (estado.rechazarProxima) {
        estado.rechazarProxima = false;
        return rechazo(10015, 'Rechazo pedido por la prueba.');
      }

      const cae = String(70000000000000 + Math.floor(Math.random() * 9999999999999)).slice(0, 14);
      const vto = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
      estado.ultimos[k] = desde;
      estado.emitidos[`${k}-${desde}`] = {
        cae, vto, total: ws.etiqueta(cuerpo, 'ImpTotal'), doc_nro: ws.etiqueta(cuerpo, 'DocNro'), fecha: ws.etiqueta(cuerpo, 'CbteFch'),
      };
      return r(`${cab.replace('</FeCabResp>', '<Resultado>A</Resultado></FeCabResp>')}<FeDetResp><FECAEDetResponse>` +
        `<CbteDesde>${desde}</CbteDesde><Resultado>A</Resultado><CAE>${cae}</CAE><CAEFchVto>${vto}</CAEFchVto>` +
        `</FECAEDetResponse></FeDetResp>`);
    }
    return falla('Operacion desconocida');
  }

  const servidor = http.createServer((req, res) => {
    const trozos = [];
    req.on('data', (c) => trozos.push(c));
    req.on('end', async () => {
      const cuerpo = Buffer.concat(trozos).toString('utf8');
      if (estado.demorarProxima && /FECAESolicitar/.test(req.headers.soapaction || '')) {
        const ms = estado.demorarProxima;
        estado.demorarProxima = 0;
        await new Promise((sigue) => setTimeout(sigue, ms));
      }
      if (estado.caido) { res.destroy(); return; }
      if (estado.perderProxima && /FECAESolicitar/.test(req.headers.soapaction || '')) {
        estado.perderProxima = false;
        res.destroy();
        return;
      }
      let salida;
      if (req.url.startsWith('/wsaa')) salida = wsaa(cuerpo);
      else {
        const op = String(req.headers.soapaction || '').replace(/"/g, '').split('/').pop();
        salida = wsfe(op, cuerpo);
        // Corta DESPUES de procesar: ARCA autorizo pero la respuesta no llega
        if (op === 'FECAESolicitar' && estado.cortarProxima) {
          estado.cortarProxima = false;
          res.destroy();
          return;
        }
      }
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      res.end(salida);
    });
  });

  return {
    estado,
    escuchar: () => new Promise((ok) => servidor.listen(0, '127.0.0.1', () => ok(servidor.address().port))),
    cerrar: () => new Promise((ok) => servidor.close(ok)),
  };
}

module.exports = { crear };
