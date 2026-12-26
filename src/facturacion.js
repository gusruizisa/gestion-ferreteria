'use strict';

/**
 * Factura electronica con ARCA (Responsable Inscripto: facturas A y B).
 *
 * Como se usa:
 *   1. El dueno carga los datos fiscales y genera el pedido de certificado.
 *   2. Sube el pedido a ARCA, descarga el certificado y lo instala aca.
 *   3. Desde una venta: "Facturar". El sistema pide el CAE y queda la factura.
 *
 * Lo importante:
 *   - Los precios de venta ya incluyen IVA: la factura los desarma en neto + IVA.
 *   - Una factura con CAE no se borra nunca. Si se anula la venta, se emite
 *     la nota de credito.
 *   - Si se corta internet a mitad de camino, la factura queda "pendiente".
 *     Al reintentar, primero se le pregunta a ARCA si ese numero ya quedo
 *     autorizado: asi nunca se duplica ni se saltea un numero.
 */

const fs = require('fs');
const path = require('path');
const { db, DATA_DIR } = require('./db');
const { hoy, ahora } = require('./fechas');
const firma = require('./arca/firma');
const ws = require('./arca/servicios');

const AMBIENTES = ['homologacion', 'produccion'];

const CONDICIONES_IVA = {
  1: 'IVA Responsable Inscripto',
  4: 'IVA Sujeto Exento',
  5: 'Consumidor Final',
  6: 'Responsable Monotributo',
  7: 'Sujeto No Categorizado',
  8: 'Proveedor del Exterior',
  9: 'Cliente del Exterior',
  10: 'IVA Liberado – Ley N° 19.640',
  13: 'Monotributista Social',
  15: 'IVA No Alcanzado',
  16: 'Monotributo Trabajador Independiente Promovido',
};
/** A quien se le hace factura A (el resto recibe B). */
const RECIBEN_A = [1, 6, 13, 16];

const TIPOS = { A: { factura: 1, nota_credito: 3 }, B: { factura: 6, nota_credito: 8 } };
const NOMBRE_TIPO = { 1: 'Factura A', 3: 'Nota de crédito A', 6: 'Factura B', 8: 'Nota de crédito B' };
const DOC = { CUIT: 80, CUIL: 86, DNI: 96, NINGUNO: 99 };
const NOMBRE_DOC = { 80: 'CUIT', 86: 'CUIL', 96: 'DNI', 99: '' };
/** Alicuota de IVA -> codigo de ARCA */
const ALICUOTAS = { 0: 3, 2.5: 9, 5: 8, 10.5: 4, 21: 5, 27: 6 };

function limpiar(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}
const soloDigitos = (v) => String(v || '').replace(/\D/g, '');
const centavos = (n) => Math.round(Number(n) * 100);
const pesos = (c) => (c / 100).toFixed(2);

function cuitValido(texto) {
  const c = soloDigitos(texto);
  if (c.length !== 11) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((a, p, i) => a + p * Number(c[i]), 0);
  let dv = 11 - (suma % 11);
  if (dv === 11) dv = 0;
  if (dv === 10) return false;
  return dv === Number(c[10]);
}

// ---------------- configuracion ----------------

function config() {
  const c = db.prepare('SELECT * FROM arca_config WHERE id = 1').get() || { ambiente: 'homologacion' };
  delete c.id;
  return c;
}

function carpeta(ambiente) {
  const dir = path.join(DATA_DIR, 'arca', ambiente);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const archivo = (ambiente, nombre) => path.join(carpeta(ambiente), nombre);
function leerSiHay(ruta) { return fs.existsSync(ruta) ? fs.readFileSync(ruta, 'utf8') : null; }

function estadoCertificado(ambiente) {
  const cert = leerSiHay(archivo(ambiente, 'certificado.crt'));
  const pedido = leerSiHay(archivo(ambiente, 'pedido.csr'));
  let datos = null;
  let error = null;
  if (cert) {
    try { datos = firma.leerCertificado(cert); } catch (e) { error = e.message; }
  }
  return {
    instalado: !!(cert && datos),
    pedido_pendiente: !!pedido,
    pedido: pedido || null,
    ...(datos ? { sujeto: datos.sujeto, vence: datos.hasta, cuit: datos.cuit } : {}),
    error,
  };
}

/** Todo lo que necesita la pantalla de configuracion. */
function resumenConfig() {
  const c = config();
  const certs = {};
  for (const a of AMBIENTES) certs[a] = estadoCertificado(a);
  return {
    datos: c,
    certificados: certs,
    lista_para_facturar: faltantes(c).length === 0,
    faltantes: faltantes(c),
    condiciones_iva: CONDICIONES_IVA,
  };
}

function faltantes(c = config()) {
  const f = [];
  if (!cuitValido(c.cuit)) f.push('CUIT del comercio');
  if (!(Number(c.punto_venta) > 0)) f.push('punto de venta');
  if (c.ambiente === 'produccion') {
    if (!limpiar(c.razon_social)) f.push('razón social');
    if (!limpiar(c.domicilio)) f.push('domicilio comercial');
    if (!limpiar(c.inicio_actividades)) f.push('inicio de actividades');
  }
  if (!fs.existsSync(archivo(c.ambiente || 'homologacion', 'certificado.crt'))) f.push('certificado de ARCA');
  return f;
}

function guardarConfig(datos) {
  const actual = config();
  const nuevo = {
    cuit: soloDigitos(datos.cuit ?? actual.cuit) || null,
    razon_social: limpiar(datos.razon_social ?? actual.razon_social),
    nombre_fantasia: limpiar(datos.nombre_fantasia ?? actual.nombre_fantasia),
    domicilio: limpiar(datos.domicilio ?? actual.domicilio),
    iibb: limpiar(datos.iibb ?? actual.iibb),
    inicio_actividades: limpiar(datos.inicio_actividades ?? actual.inicio_actividades),
    punto_venta: datos.punto_venta !== undefined && datos.punto_venta !== '' && datos.punto_venta !== null
      ? Number(datos.punto_venta) : (actual.punto_venta ?? null),
    ambiente: datos.ambiente ?? actual.ambiente ?? 'homologacion',
  };
  if (nuevo.cuit && !cuitValido(nuevo.cuit)) throw new Error('El CUIT no es válido: revisá los números');
  if (nuevo.punto_venta !== null && !(Number.isInteger(nuevo.punto_venta) && nuevo.punto_venta >= 1 && nuevo.punto_venta <= 99998)) {
    throw new Error('El punto de venta tiene que ser un número entre 1 y 99998');
  }
  if (!AMBIENTES.includes(nuevo.ambiente)) throw new Error('Ambiente desconocido');
  if (nuevo.ambiente === 'produccion' && actual.ambiente !== 'produccion') {
    const falta = faltantes({ ...nuevo });
    if (falta.length) throw new Error('Para facturar de verdad falta: ' + falta.join(', '));
  }
  db.prepare(`
    INSERT INTO arca_config (id, cuit, razon_social, nombre_fantasia, domicilio, iibb, inicio_actividades, punto_venta, ambiente, actualizado_en)
    VALUES (1, @cuit, @razon_social, @nombre_fantasia, @domicilio, @iibb, @inicio_actividades, @punto_venta, @ambiente, @ahora)
    ON CONFLICT(id) DO UPDATE SET cuit = @cuit, razon_social = @razon_social, nombre_fantasia = @nombre_fantasia,
      domicilio = @domicilio, iibb = @iibb, inicio_actividades = @inicio_actividades,
      punto_venta = @punto_venta, ambiente = @ambiente, actualizado_en = @ahora
  `).run({ ...nuevo, ahora: ahora() });
  return resumenConfig();
}

/**
 * Clave nueva + pedido de certificado para el ambiente elegido. La clave
 * anterior queda en uso hasta que se instale el certificado nuevo.
 */
function generarPedido(ambiente) {
  if (!AMBIENTES.includes(ambiente)) throw new Error('Ambiente desconocido');
  const c = config();
  if (!cuitValido(c.cuit)) throw new Error('Primero cargá y guardá el CUIT del comercio');
  const { clavePem, csrPem } = firma.generarPedido({
    cuit: c.cuit,
    organizacion: c.nombre_fantasia || c.razon_social || 'Comercio',
    alias: ambiente === 'produccion' ? 'sistema-manantial' : 'sistema-manantial-prueba',
  });
  fs.writeFileSync(archivo(ambiente, 'clave-nueva.pem'), clavePem, { mode: 0o600 });
  fs.writeFileSync(archivo(ambiente, 'pedido.csr'), csrPem);
  return { pedido: csrPem };
}

/** Instala el .crt que devolvio ARCA. Tiene que ser de la clave de este sistema. */
function instalarCertificado(ambiente, certPem) {
  if (!AMBIENTES.includes(ambiente)) throw new Error('Ambiente desconocido');
  const texto = String(certPem || '').trim();
  if (!/BEGIN CERTIFICATE/.test(texto)) {
    throw new Error('Eso no parece un certificado. Tiene que ser el archivo .crt que descargaste de ARCA.');
  }
  const nueva = archivo(ambiente, 'clave-nueva.pem');
  const actual = archivo(ambiente, 'clave.pem');
  const c = config();

  let usarNueva = false;
  let datos = null;
  if (fs.existsSync(nueva)) {
    try { datos = firma.leerCertificado(texto, fs.readFileSync(nueva, 'utf8')); usarNueva = true; } catch (_) { /* probar la actual */ }
  }
  if (!datos) {
    if (!fs.existsSync(actual) && !fs.existsSync(nueva)) {
      throw new Error('Primero hay que generar el pedido de certificado desde este sistema');
    }
    datos = firma.leerCertificado(texto, fs.existsSync(actual) ? fs.readFileSync(actual, 'utf8') : fs.readFileSync(nueva, 'utf8'));
  }
  if (datos.cuit && c.cuit && datos.cuit !== c.cuit) {
    throw new Error(`Ese certificado es del CUIT ${datos.cuit}, no del ${c.cuit} cargado en el sistema`);
  }
  if (new Date(datos.hasta) < new Date()) throw new Error('Ese certificado ya está vencido');

  if (usarNueva) {
    fs.renameSync(nueva, actual);
    const pedido = archivo(ambiente, 'pedido.csr');
    if (fs.existsSync(pedido)) fs.unlinkSync(pedido);
  }
  fs.writeFileSync(archivo(ambiente, 'certificado.crt'), texto + '\n');
  // El permiso de acceso viejo era del certificado anterior
  db.prepare('DELETE FROM arca_tickets WHERE ambiente = ?').run(ambiente);
  return resumenConfig();
}

// ---------------- acceso ----------------

async function credencial(ambiente) {
  const c = config();
  const t = db.prepare('SELECT * FROM arca_tickets WHERE ambiente = ?').get(ambiente);
  if (t && new Date(t.vence).getTime() - Date.now() > 10 * 60000) {
    return { Token: t.token, Sign: t.sign, Cuit: c.cuit };
  }
  const cert = leerSiHay(archivo(ambiente, 'certificado.crt'));
  const clave = leerSiHay(archivo(ambiente, 'clave.pem'));
  if (!cert || !clave) throw new Error('Falta instalar el certificado de ARCA (Facturación → Certificado)');
  const cms = firma.firmarCMS(ws.pedidoDeAcceso('wsfe'), cert, clave);
  const nuevo = await ws.pedirTicket(ambiente, cms);
  db.prepare(`INSERT INTO arca_tickets (ambiente, token, sign, vence) VALUES (?,?,?,?)
              ON CONFLICT(ambiente) DO UPDATE SET token = excluded.token, sign = excluded.sign, vence = excluded.vence`)
    .run(ambiente, nuevo.token, nuevo.sign, nuevo.vence);
  return { Token: nuevo.token, Sign: nuevo.sign, Cuit: c.cuit };
}

/** Prueba de punta a punta: servidores, certificado y ultimo numero usado. */
async function probarConexion() {
  const c = config();
  const r = { ambiente: c.ambiente, servidores: null, acceso: null, ultimos: null, error: null };
  try {
    r.servidores = await ws.estadoServidores(c.ambiente);
    const auth = await credencial(c.ambiente);
    r.acceso = 'OK';
    if (Number(c.punto_venta) > 0) {
      r.ultimos = {};
      for (const tipo of [1, 6]) {
        r.ultimos[NOMBRE_TIPO[tipo]] = await ws.ultimoAutorizado(c.ambiente, auth, c.punto_venta, tipo);
      }
    }
  } catch (e) {
    r.error = e.message;
  }
  return r;
}

// ---------------- armado del comprobante ----------------

/** Quien recibe la factura: condicion de IVA, documento y letra. */
function armarReceptor(doc, datos = {}) {
  const cliente = doc.cliente_id ? db.prepare('SELECT * FROM clientes WHERE id = ?').get(doc.cliente_id) : null;
  const condicion = Number(datos.condicion_iva ?? cliente?.condicion_iva ?? 5);
  if (!CONDICIONES_IVA[condicion]) throw new Error('Condición frente al IVA desconocida');

  const numero = soloDigitos(datos.documento ?? cliente?.cuit ?? '');
  let tipo = DOC.NINGUNO;
  if (numero.length === 11) {
    if (!cuitValido(numero)) throw new Error(`El CUIT ${numero} no es válido: revisá los números`);
    tipo = DOC.CUIT;
  } else if (numero.length >= 7 && numero.length <= 8) {
    tipo = DOC.DNI;
  } else if (numero.length) {
    throw new Error('El documento del cliente tiene que ser un CUIT (11 números) o un DNI (7 u 8)');
  }

  const letra = RECIBEN_A.includes(condicion) ? 'A' : 'B';
  if (letra === 'A' && tipo !== DOC.CUIT) {
    throw new Error(`Para hacerle factura A a un ${CONDICIONES_IVA[condicion]} hace falta su CUIT`);
  }
  if (condicion !== 5 && tipo === DOC.NINGUNO) {
    throw new Error('Para esa condición de IVA hace falta el CUIT o DNI del cliente');
  }

  const sinNombre = /^consumidor final$/i.test(doc.cliente_nombre || '');
  return {
    letra,
    condicion,
    doc_tipo: tipo,
    doc_nro: tipo === DOC.NINGUNO ? '0' : numero,
    nombre: limpiar(datos.nombre) || (sinNombre && tipo === DOC.NINGUNO ? 'Consumidor final' : doc.cliente_nombre),
    domicilio: limpiar(datos.domicilio) ?? cliente?.direccion ?? null,
    cliente,
  };
}

/** Desarma los precios (con IVA) en neto + IVA por alicuota, en centavos exactos. */
function desarmarIva(documentoId) {
  const items = db.prepare(`
    SELECT i.subtotal, COALESCE(p.alicuota_iva, 21) AS alicuota
      FROM documento_items i LEFT JOIN productos p ON p.id = i.producto_id
     WHERE i.documento_id = ?
  `).all(documentoId);
  const grupos = {};
  for (const it of items) {
    const a = Number(it.alicuota);
    if (ALICUOTAS[a] === undefined) throw new Error(`Alícuota de IVA no admitida: ${a}%`);
    grupos[a] = (grupos[a] || 0) + Number(it.subtotal);
  }
  const alicuotas = Object.entries(grupos).map(([a, total]) => {
    const t = centavos(total);
    const base = Math.round(t / (1 + Number(a) / 100));
    return { alicuota: Number(a), total: t, base, iva: t - base };
  }).filter((g) => g.total > 0);
  const total = alicuotas.reduce((s, g) => s + g.total, 0);
  return {
    alicuotas,
    total,
    neto: alicuotas.reduce((s, g) => s + g.base, 0),
    iva: alicuotas.reduce((s, g) => s + g.iva, 0),
  };
}

/** Facturas y notas de credito vigentes de una venta, en el ambiente actual. */
function comprobantesDe(documentoId, ambiente = config().ambiente) {
  return db.prepare(`SELECT * FROM facturas WHERE documento_id = ? AND ambiente = ? AND estado <> 'rechazada' ORDER BY id`)
    .all(documentoId, ambiente);
}

// ---------------- emision ----------------

// ARCA numera en orden: dos pedidos a la vez se pisarian el numero.
let cola = Promise.resolve();
function enFila(fn) {
  const p = cola.then(fn, fn);
  cola = p.catch(() => {});
  return p;
}

const aFechaArca = (iso) => iso.replace(/-/g, '');
const deFechaArca = (t) => (t && /^\d{8}$/.test(t) ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : t);

function detalleParaArca(f, numero, asociada) {
  const alic = JSON.parse(f.alicuotas);
  const c = config();
  return {
    Concepto: 1, // productos
    DocTipo: f.doc_tipo,
    DocNro: f.doc_nro,
    CbteDesde: numero,
    CbteHasta: numero,
    CbteFch: aFechaArca(f.fecha),
    ImpTotal: pesos(centavos(f.total)),
    ImpTotConc: '0.00',
    ImpNeto: pesos(centavos(f.neto)),
    ImpOpEx: '0.00',
    ImpTrib: '0.00',
    ImpIVA: pesos(centavos(f.iva)),
    MonId: 'PES',
    MonCotiz: 1,
    CondicionIVAReceptorId: f.condicion_iva_receptor,
    CbtesAsoc: asociada ? {
      CbteAsoc: {
        Tipo: asociada.cbte_tipo, PtoVta: asociada.punto_venta, Nro: asociada.numero,
        Cuit: c.cuit, CbteFch: aFechaArca(asociada.fecha),
      },
    } : undefined,
    Iva: { AlicIva: alic.map((g) => ({ Id: ALICUOTAS[g.alicuota], BaseImp: pesos(g.base), Importe: pesos(g.iva) })) },
  };
}

function marcarAutorizada(id, numero, cae, vto, obs) {
  db.prepare(`UPDATE facturas SET estado = 'autorizada', numero = ?, cae = ?, cae_vto = ?, observaciones = ?,
                 error = NULL, autorizada_en = ? WHERE id = ?`)
    .run(numero, cae, deFechaArca(vto), obs || null, ahora(), id);
}

const textoMensajes = (lista) => lista.map((m) => `${m.mensaje} (${m.codigo})`).join(' · ');

const filaFactura = (id) => db.prepare('SELECT * FROM facturas WHERE id = ?').get(id);

/**
 * Un intento que quedo a medias: puede que ARCA lo haya autorizado y la
 * respuesta se perdio en el camino. Si lo tiene, lo recupera (true). Si no,
 * suelta el numero que tenia anotado (false).
 */
async function recuperar(f, auth) {
  if (!f.numero) return false;
  const ya = await ws.consultar(f.ambiente, auth, f.punto_venta, f.cbte_tipo, f.numero);
  if (ya && ya.cae && centavos(ya.total) === centavos(f.total) && Number(ya.doc_nro) === Number(f.doc_nro)) {
    marcarAutorizada(f.id, f.numero, ya.cae, ya.cae_vto, 'Recuperada de ARCA después de un corte');
    return true;
  }
  db.prepare('UPDATE facturas SET numero = NULL WHERE id = ?').run(f.id);
  return false;
}

/**
 * El numero que sigue en ARCA para este tipo de comprobante. Otra factura
 * pendiente puede tener anotado ese mismo numero de un intento que no llego:
 * si no se lo saca, traba a todas las que vienen atras.
 */
async function proximoNumero(f, auth) {
  const numero = (await ws.ultimoAutorizado(f.ambiente, auth, f.punto_venta, f.cbte_tipo)) + 1;
  const otras = db.prepare(`SELECT * FROM facturas WHERE estado = 'pendiente' AND id <> ? AND ambiente = ?
      AND cbte_tipo = ? AND punto_venta = ? AND numero <= ?`).all(f.id, f.ambiente, f.cbte_tipo, f.punto_venta, numero);
  for (const o of otras) {
    if (o.numero === numero) {
      // ARCA va por el anterior: ese intento nunca llego
      db.prepare('UPDATE facturas SET numero = NULL WHERE id = ?').run(o.id);
    } else if (await recuperar(o, auth) && ventaAnulada(o) && o.clase === 'factura') {
      const nota = crearNota(filaFactura(o.id), o.responsable);
      enFila(() => emitir(nota)).catch(() => { /* queda pendiente, a la vista en Facturación */ });
    }
  }
  return numero;
}

/** Corre un pedido a ARCA y, si no se pudo terminar, deja dicho que quedo pendiente. */
async function conArca(id, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e.rechazo) throw e;
    const conexion = e instanceof ws.ErrorDeConexion;
    db.prepare('UPDATE facturas SET error = ? WHERE id = ?').run(e.message, id);
    const err = new Error(conexion
      ? 'No hubo respuesta de ARCA. La factura quedó pendiente: reintentá en un rato desde la venta o desde Facturación. ' +
        'El sistema controla que no salga repetida.'
      : e.message);
    err.pendiente = true;
    err.factura_id = id;
    throw err;
  }
}

/** Pide el CAE de una fila pendiente. Si ya se habia mandado, lo recupera. */
async function emitir(id) {
  const f = filaFactura(id);
  if (f.estado !== 'pendiente') return f;
  const asociada = f.factura_asociada_id ? filaFactura(f.factura_asociada_id) : null;

  return conArca(id, async () => {
    const auth = await credencial(f.ambiente);
    if (await recuperar(f, auth)) return filaFactura(id);

    const numero = await proximoNumero(f, auth);
    // Se anota el numero ANTES de mandar: si se corta, el reintento sabe que buscar
    db.prepare('UPDATE facturas SET numero = ?, fecha = ? WHERE id = ?').run(numero, hoy(), id);
    const fila = { ...f, fecha: hoy() };

    const r = await ws.solicitarCAE(f.ambiente, auth, { PtoVta: f.punto_venta, CbteTipo: f.cbte_tipo },
      detalleParaArca(fila, numero, asociada));

    if (r.resultado === 'A' && r.cae) {
      marcarAutorizada(id, numero, r.cae, r.cae_vto, r.observaciones.length ? textoMensajes(r.observaciones) : null);
      return filaFactura(id);
    }
    const motivo = textoMensajes([...r.errores, ...r.observaciones]) || 'ARCA rechazó el comprobante sin dar el motivo';
    db.prepare("UPDATE facturas SET estado = 'rechazada', numero = NULL, error = ? WHERE id = ?").run(motivo, id);
    const e = new Error('ARCA rechazó el comprobante: ' + motivo);
    e.rechazo = true;
    throw e;
  });
}

function ventaAnulada(f) {
  return db.prepare('SELECT estado FROM documentos WHERE id = ?').get(f.documento_id).estado !== 'emitida';
}

/**
 * La factura de una venta que se anulo quedo pendiente: no se la manda. Se
 * averigua si ARCA llego a autorizarla (true: despues le toca la nota de
 * credito) y, si no la tiene, se la descarta (false).
 */
function cerrarDeVentaAnulada(f) {
  return conArca(f.id, async () => {
    if (f.numero && await recuperar(f, await credencial(f.ambiente))) return true;
    db.prepare("UPDATE facturas SET estado = 'rechazada', numero = NULL, error = ? WHERE id = ?")
      .run('No se emitió: la venta se anuló antes de que ARCA la autorizara', f.id);
    return false;
  });
}

const insFactura = db.prepare(`
  INSERT INTO facturas (documento_id, ambiente, clase, letra, cbte_tipo, punto_venta, fecha, doc_tipo, doc_nro,
     receptor_nombre, receptor_domicilio, condicion_iva_receptor, neto, iva, total, alicuotas, estado,
     factura_asociada_id, responsable)
  VALUES (@documento_id, @ambiente, @clase, @letra, @cbte_tipo, @punto_venta, @fecha, @doc_tipo, @doc_nro,
     @receptor_nombre, @receptor_domicilio, @condicion_iva_receptor, @neto, @iva, @total, @alicuotas, 'pendiente',
     @factura_asociada_id, @responsable)
`);

/**
 * Factura una venta. `datos` puede traer condicion_iva, documento, nombre y
 * domicilio del cliente; si la venta tiene cliente con ficha, se completan
 * desde ahi (y la ficha se actualiza con lo que se haya cargado).
 */
function facturarVenta(documentoId, datos = {}, quien = null) {
  return enFila(async () => {
    const c = config();
    const falta = faltantes(c);
    if (falta.length) throw new Error('Antes de facturar hay que completar en Facturación: ' + falta.join(', '));

    const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(documentoId);
    if (!doc || doc.tipo !== 'venta') throw new Error('Solo se facturan ventas');
    if (doc.estado !== 'emitida') throw new Error('La venta está anulada: no se puede facturar');

    const lista = comprobantesDe(documentoId, c.ambiente);
    const pendiente = lista.find((x) => x.clase === 'factura' && x.estado === 'pendiente');
    if (pendiente) return retomar(pendiente, doc, datos);
    if (lista.some((x) => x.clase === 'nota_credito' && x.estado === 'pendiente')) {
      throw new Error('Esta venta tiene una nota de crédito pendiente: reintentala antes de volver a facturar');
    }
    if (facturaVigente(lista)) throw new Error('Esta venta ya tiene su factura');

    const receptor = armarReceptor(doc, datos);
    const imp = desarmarIva(documentoId);
    if (!(imp.total > 0)) throw new Error('Una venta con total cero no se factura');

    const id = db.transaction(() => {
      completarFicha(receptor);
      return insFactura.run({
        documento_id: documentoId,
        ambiente: c.ambiente,
        clase: 'factura',
        letra: receptor.letra,
        cbte_tipo: TIPOS[receptor.letra].factura,
        punto_venta: c.punto_venta,
        fecha: hoy(),
        doc_tipo: receptor.doc_tipo,
        doc_nro: receptor.doc_nro,
        receptor_nombre: receptor.nombre,
        receptor_domicilio: receptor.domicilio,
        condicion_iva_receptor: receptor.condicion,
        neto: imp.neto / 100,
        iva: imp.iva / 100,
        total: imp.total / 100,
        alicuotas: JSON.stringify(imp.alicuotas),
        factura_asociada_id: null,
        responsable: quien,
      }).lastInsertRowid;
    })();

    return emitir(id);
  });
}

/** Lo cargado en la factura queda en la ficha del cliente para la proxima. */
function completarFicha(receptor) {
  if (!receptor.cliente) return;
  db.prepare('UPDATE clientes SET condicion_iva = ?, cuit = COALESCE(?, cuit), direccion = COALESCE(direccion, ?) WHERE id = ?')
    .run(receptor.condicion, receptor.doc_tipo === DOC.NINGUNO ? null : receptor.doc_nro, receptor.domicilio, receptor.cliente.id);
}

/**
 * Vuelve a pedir una factura que quedo pendiente. Si ARCA no la tenia, todavia
 * se esta a tiempo de corregir a nombre de quien va.
 */
async function retomar(f, doc, datos) {
  const receptor = Object.keys(datos).length ? armarReceptor(doc, datos) : null;
  const yaEstaba = await conArca(f.id, async () => f.numero && recuperar(f, await credencial(f.ambiente)));
  if (yaEstaba) return filaFactura(f.id);
  if (receptor) {
    db.transaction(() => {
      completarFicha(receptor);
      db.prepare(`UPDATE facturas SET letra = ?, cbte_tipo = ?, doc_tipo = ?, doc_nro = ?, receptor_nombre = ?,
                         receptor_domicilio = ?, condicion_iva_receptor = ? WHERE id = ?`)
        .run(receptor.letra, TIPOS[receptor.letra].factura, receptor.doc_tipo, receptor.doc_nro, receptor.nombre,
          receptor.domicilio, receptor.condicion, f.id);
    })();
  }
  return emitir(f.id);
}

/**
 * La factura autorizada de la venta que todavia vale: la que no fue
 * cancelada con una nota de credito.
 */
function facturaVigente(lista) {
  return lista.find((f) => f.clase === 'factura' && f.estado === 'autorizada' &&
    !lista.some((n) => n.clase === 'nota_credito' && n.factura_asociada_id === f.id && n.estado === 'autorizada')) || null;
}

/**
 * Nota de credito por el total de la factura vigente de una venta.
 * Se usa al anular la venta, y tambien sola cuando la factura salio mal
 * (otro cliente, letra equivocada, se facturo sin querer): la venta y el
 * stock quedan como estan y despues se puede volver a facturar.
 */
function notaDeCredito(documentoId, quien = null, { facturaId = null } = {}) {
  return enFila(async () => {
    const c = config();
    let lista = comprobantesDe(documentoId, c.ambiente);
    const sinCerrar = lista.find((x) => x.clase === 'factura' && x.estado === 'pendiente');
    if (sinCerrar && ventaAnulada(sinCerrar)) {
      await cerrarDeVentaAnulada(sinCerrar);
      lista = comprobantesDe(documentoId, c.ambiente);
    }
    const pendiente = lista.find((x) => x.clase === 'nota_credito' && x.estado === 'pendiente' &&
      (!facturaId || x.factura_asociada_id === facturaId));
    if (pendiente) return emitir(pendiente.id);
    const factura = facturaVigente(lista);
    if (!factura || (facturaId && factura.id !== facturaId)) {
      if (facturaId) throw new Error('Esa factura ya está anulada con su nota de crédito');
      return null;
    }
    return emitir(crearNota(factura, quien));
  });
}

/** Anota la nota de credito por el total de una factura, todavia sin pedir el CAE. */
function crearNota(factura, quien) {
  return insFactura.run({
    documento_id: factura.documento_id,
    ambiente: factura.ambiente,
    clase: 'nota_credito',
    letra: factura.letra,
    cbte_tipo: TIPOS[factura.letra].nota_credito,
    punto_venta: factura.punto_venta,
    fecha: hoy(),
    doc_tipo: factura.doc_tipo,
    doc_nro: factura.doc_nro,
    receptor_nombre: factura.receptor_nombre,
    receptor_domicilio: factura.receptor_domicilio,
    condicion_iva_receptor: factura.condicion_iva_receptor,
    neto: factura.neto,
    iva: factura.iva,
    total: factura.total,
    alicuotas: factura.alicuotas,
    factura_asociada_id: factura.id,
    responsable: quien,
  }).lastInsertRowid;
}

/** "Anular factura": nota de credito de una factura puntual, sin tocar la venta. */
function anularFactura(facturaId, quien = null) {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(facturaId);
  if (!f) return Promise.reject(new Error('La factura no existe'));
  if (f.clase !== 'factura') return Promise.reject(new Error('Solo se anulan facturas'));
  if (f.estado !== 'autorizada') return Promise.reject(new Error('Esa factura no tiene CAE: no hace falta anularla'));
  if (f.ambiente !== config().ambiente) return Promise.reject(new Error('Esa factura es de otro ambiente'));
  return notaDeCredito(f.documento_id, quien, { facturaId });
}

/**
 * Reintenta una pendiente (factura o nota de credito). Si es la factura de una
 * venta anulada no la emite: la descarta, o le hace la nota si ARCA ya la tenia.
 */
function reintentar(id) {
  return enFila(async () => {
    const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(id);
    if (!f) throw new Error('El comprobante no existe');
    if (f.estado !== 'pendiente') throw new Error('Ese comprobante no está pendiente');
    if (f.ambiente !== config().ambiente) throw new Error('Ese comprobante es de otro ambiente');
    if (f.clase === 'factura' && ventaAnulada(f)) {
      return await cerrarDeVentaAnulada(f) ? emitir(crearNota(filaFactura(id), f.responsable)) : filaFactura(id);
    }
    return emitir(id);
  });
}

// ---------------- consulta e impresion ----------------

function nombreComprobante(f) { return NOMBRE_TIPO[f.cbte_tipo] || 'Comprobante'; }
function numeroTexto(f) {
  return `${String(f.punto_venta).padStart(5, '0')}-${String(f.numero || 0).padStart(8, '0')}`;
}

function decorar(f) {
  return {
    ...f,
    nombre: nombreComprobante(f),
    numero_texto: f.numero ? numeroTexto(f) : null,
    condicion_iva_texto: CONDICIONES_IVA[f.condicion_iva_receptor],
    doc_tipo_texto: NOMBRE_DOC[f.doc_tipo],
    alicuotas: JSON.parse(f.alicuotas).map((g) => ({ alicuota: g.alicuota, base: g.base / 100, iva: g.iva / 100, total: g.total / 100 })),
  };
}

/** El QR que exige ARCA en el comprobante impreso (RG 4892). */
function urlQR(f, cuit) {
  const datos = {
    ver: 1,
    fecha: f.fecha,
    cuit: Number(cuit),
    ptoVta: f.punto_venta,
    tipoCmp: f.cbte_tipo,
    nroCmp: f.numero,
    importe: Number(Number(f.total).toFixed(2)),
    moneda: 'PES',
    ctz: 1,
    ...(f.doc_tipo !== DOC.NINGUNO ? { tipoDocRec: f.doc_tipo, nroDocRec: Number(f.doc_nro) } : {}),
    tipoCodAut: 'E',
    codAut: Number(f.cae),
  };
  return 'https://www.afip.gob.ar/fe/qr/?p=' + Buffer.from(JSON.stringify(datos)).toString('base64');
}

/** Comprobante completo para imprimir. */
function obtenerFactura(id) {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(id);
  if (!f) return null;
  const c = config();
  const doc = db.prepare(`
    SELECT d.*, dep.nombre AS deposito_nombre, dep.direccion AS deposito_direccion, dep.telefono AS deposito_telefono
      FROM documentos d JOIN depositos dep ON dep.id = d.deposito_id WHERE d.id = ?`).get(f.documento_id);
  const items = db.prepare(`
    SELECT i.*, COALESCE(p.alicuota_iva, 21) AS alicuota_iva
      FROM documento_items i LEFT JOIN productos p ON p.id = i.producto_id
     WHERE i.documento_id = ? ORDER BY i.orden`).all(f.documento_id);
  const asociada = f.factura_asociada_id ? decorar(db.prepare('SELECT * FROM facturas WHERE id = ?').get(f.factura_asociada_id)) : null;
  return {
    ...decorar(f),
    emisor: {
      cuit: c.cuit, razon_social: c.razon_social, nombre_fantasia: c.nombre_fantasia, domicilio: c.domicilio,
      iibb: c.iibb, inicio_actividades: c.inicio_actividades, condicion_iva: 'IVA Responsable Inscripto',
    },
    venta: { id: doc.id, numero: doc.numero, forma_pago: doc.forma_pago, deposito_nombre: doc.deposito_nombre,
      deposito_direccion: doc.deposito_direccion, deposito_telefono: doc.deposito_telefono },
    items,
    asociada,
    qr: f.estado === 'autorizada' ? urlQR(f, c.cuit) : null,
  };
}

function listarFacturas({ limite = 100, estado = null } = {}) {
  const c = config();
  // El + le dice a SQLite que recorra desde la ultima, en vez de juntar todas las del ambiente y ordenarlas
  const filas = db.prepare(`
    SELECT f.*, d.numero AS venta_numero, d.estado AS venta_estado,
           (SELECT n.id FROM facturas n WHERE n.factura_asociada_id = f.id AND n.estado <> 'rechazada' LIMIT 1) AS nota_id
      FROM facturas f JOIN documentos d ON d.id = f.documento_id
     WHERE +f.ambiente = @ambiente ${estado ? 'AND f.estado = @estado' : ''}
     ORDER BY f.id DESC LIMIT @limite`).all({ ambiente: c.ambiente, estado, limite: Math.min(Number(limite) || 100, 500) });
  return filas.map(decorar);
}

function contarPendientes() {
  return db.prepare("SELECT COUNT(*) AS n FROM facturas WHERE estado = 'pendiente' AND ambiente = ?").get(config().ambiente).n;
}

/** Para mostrar en la venta: sus comprobantes del ambiente actual. */
function resumenDeVenta(documentoId) {
  const c = config();
  return {
    ambiente: c.ambiente,
    habilitada: faltantes(c).length === 0,
    comprobantes: db.prepare('SELECT * FROM facturas WHERE documento_id = ? AND ambiente = ? ORDER BY id')
      .all(documentoId, c.ambiente).map(decorar),
  };
}

module.exports = {
  CONDICIONES_IVA, RECIBEN_A, ALICUOTAS, cuitValido, config, resumenConfig, guardarConfig, generarPedido,
  instalarCertificado, probarConexion, facturarVenta, notaDeCredito, anularFactura, reintentar, obtenerFactura,
  listarFacturas, contarPendientes, resumenDeVenta, desarmarIva, faltantes,
  // Los usa tambien el facturador de Claude (repositorio facturador-arca-mcp)
  credencial, estadoCertificado, urlQR,
};
