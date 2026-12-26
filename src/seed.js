'use strict';

/**
 * Carga productos de ejemplo para probar el sistema, repartidos en los dos locales.
 * NO usar en la base real del corralon: corre solo sobre una base vacia.
 */

const { db, asegurarFilasDeStock, depositosActivos } = require('./db');
const { registrarMovimiento, registrarTransferencia } = require('./stock');

const yaHay = db.prepare('SELECT COUNT(*) AS n FROM productos').get().n;
if (yaHay > 0) {
  console.log(`La base ya tiene ${yaHay} productos. No se carga nada.`);
  process.exit(0);
}

const [L1, L2] = depositosActivos();

// sku, nombre, marca, categoria, unidad, presentacion, x_bulto, prov, costo, venta
const PRODUCTOS = [
  ['CEM-0001','Cemento Loma Negra CPC40 50 kg','Loma Negra','Cemento y cales','bolsa','Bolsa 50 kg',50,'Distribuidora del Norte',9800,12500],
  ['CEM-0002','Cemento Holcim Fuerte 50 kg','Holcim','Cemento y cales','bolsa','Bolsa 50 kg',50,'Holcim Tucumán',9450,12200],
  ['CEM-0003','Cal hidratada Milagro 25 kg','Milagro','Cemento y cales','bolsa','Bolsa 25 kg',40,'Distribuidora del Norte',4300,5900],
  ['ARI-0001','Arena fina lavada','—','Áridos','m3','A granel',1,'Áridos San Pablo',18000,26000],
  ['ARI-0002','Ripio granza 1-3','—','Áridos','m3','A granel',1,'Áridos San Pablo',21000,30000],
  ['LAD-0001','Ladrillo hueco 12x18x33','Cerámica Norte','Ladrillos y bloques','un','Pallet x 180',180,'Cerámica Norte',680,980],
  ['LAD-0002','Ladrillo común de campo','—','Ladrillos y bloques','un','Pallet x 500',500,'Ladrillera El Bajo',195,290],
  ['HIE-0001','Hierro aletado 8 mm x 12 m','Acindar','Hierros y mallas','barra','Atado x 10',10,'Acindar Distribuidor',12800,17500],
  ['HIE-0002','Hierro aletado 10 mm x 12 m','Acindar','Hierros y mallas','barra','Atado x 10',10,'Acindar Distribuidor',19900,26500],
  ['HIE-0003','Malla Sima Q188 2x6 m','Acindar','Hierros y mallas','un','Unidad',1,'Acindar Distribuidor',54000,72000],
  ['CHA-0001','Chapa acanalada C25 x 3 m','Cincalum','Chapas y perfiles','chapa','Unidad',1,'Chapas del Sur',28500,38000],
  ['CAN-0001','Caño PVC 110 mm x 4 m','Tigre','Caños y PVC','un','Unidad',1,'Tigre Argentina',14200,19500],
  ['CAN-0002','Caño termofusión 20 mm x 4 m','Aquasystem','Plomería','un','Unidad',1,'Aquasystem',3900,5600],
  ['PIN-0001','Látex interior Alba 20 L','Alba','Pinturas','un','Balde 20 L',1,'Pinturerías del Centro',52000,71000],
  ['PIN-0002','Membrana asfáltica 4 mm x 10 m','Ormiflex','Impermeabilizantes','rollo','Rollo 10 m2',1,'Ormiflex',41000,55000],
  ['ADH-0001','Pegamento Klaukol Impermeable 30 kg','Klaukol','Adhesivos y pastinas','bolsa','Bolsa 30 kg',48,'Klaukol',8900,12300],
  ['CER-0001','Porcelanato símil madera 20x120','Ilva','Cerámicos y porcelanatos','m2','Caja 1,44 m2',1.44,'Cerámica Ilva',18500,25900],
  ['TOR-0001','Tornillo T1 punta mecha 6x1 (x100)','Tarugo','Tornillería','caja','Caja x 100',100,'Ferretería Mayorista',6800,9900],
  ['HER-0001','Carretilla reforzada 90 L','Trapp','Herramientas','un','Unidad',1,'Trapp',68000,92000],
  ['DUR-0001','Placa Durlock 12,5 mm 1,20x2,40','Durlock','Durlock','un','Unidad',1,'Durlock SA',15900,21500],
];

// sku -> por local: [stock, minimo, reposicion, maximo, sector, pasillo, estante]
const STOCK = {
  'CEM-0001': { L1: [62, 80, 120, 400, 'Galpón 1', 'A', '1'],  L2: [110, 50, 70, 250, 'Depósito', 'A', '1'] },
  'CEM-0002': { L1: [145, 60, 90, 300, 'Galpón 1', 'A', '1'],  L2: [40, 40, 60, 200, 'Depósito', 'A', '1'] },
  'CEM-0003': { L1: [18, 40, 60, 200, 'Galpón 1', 'A', '2'],   L2: [55, 20, 30, 100, 'Depósito', 'A', '2'] },
  'ARI-0001': { L1: [34, 10, 15, 60, 'Playa', null, null],     L2: [0, 0, null, null, null, null, null] },
  'ARI-0002': { L1: [6, 8, 12, 50, 'Playa', null, null],       L2: [0, 0, null, null, null, null, null] },
  'LAD-0001': { L1: [2340, 900, 1400, 5400, 'Playa', null, null], L2: [720, 360, 540, 1800, 'Fondo', null, null] },
  'LAD-0002': { L1: [0, 2000, 3000, 12000, 'Playa', null, null], L2: [1500, 500, 1000, 3000, 'Fondo', null, null] },
  'HIE-0001': { L1: [88, 60, 100, 400, 'Galpón 2', 'C', '1'],  L2: [24, 20, 30, 120, 'Depósito', 'B', '1'] },
  'HIE-0002': { L1: [42, 50, 80, 300, 'Galpón 2', 'C', '1'],   L2: [31, 15, 25, 100, 'Depósito', 'B', '1'] },
  'HIE-0003': { L1: [11, 15, 25, 80, 'Galpón 2', 'C', '2'],    L2: [8, 6, 10, 40, 'Depósito', 'B', '2'] },
  'CHA-0001': { L1: [63, 25, 40, 150, 'Galpón 2', 'D', '1'],   L2: [12, 10, 18, 60, 'Depósito', 'C', '1'] },
  'CAN-0001': { L1: [27, 20, 35, 120, 'Galpón 3', 'E', '2'],   L2: [44, 15, 25, 90, 'Salón', 'D', '2'] },
  'CAN-0002': { L1: [84, 30, 50, 150, 'Galpón 3', 'E', '3'],   L2: [60, 25, 40, 120, 'Salón', 'D', '3'] },
  'PIN-0001': { L1: [5, 8, 14, 40, 'Salón', 'F', '1'],         L2: [16, 6, 10, 30, 'Salón', 'E', '1'] },
  'PIN-0002': { L1: [22, 10, 18, 60, 'Galpón 3', 'E', '1'],    L2: [7, 6, 10, 30, 'Depósito', 'C', '2'] },
  'ADH-0001': { L1: [31, 25, 40, 150, 'Galpón 1', 'B', '2'],   L2: [48, 20, 30, 120, 'Depósito', 'A', '3'] },
  'CER-0001': { L1: [156.48, 60, 100, 400, 'Salón', 'G', '1'], L2: [92.16, 40, 60, 250, 'Salón', 'F', '1'] },
  'TOR-0001': { L1: [3, 10, 20, 60, 'Salón', 'H', '4'],        L2: [22, 8, 15, 50, 'Salón', 'G', '3'] },
  'HER-0001': { L1: [9, 4, 7, 20, 'Galpón 2', 'D', '3'],       L2: [3, 2, 4, 12, 'Depósito', 'C', '3'] },
  'DUR-0001': { L1: [0, 30, 50, 180, 'Galpón 3', 'E', '4'],    L2: [26, 15, 25, 90, 'Depósito', 'C', '4'] },
};

const cols = ['sku','nombre','marca','categoria','unidad','presentacion','unidades_por_bulto',
  'proveedor_habitual','ultimo_costo','precio_venta'];
const ins = db.prepare(`INSERT INTO productos (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);

const setNiveles = db.prepare(`
  UPDATE stock_deposito
     SET stock_minimo = ?, punto_reposicion = ?, stock_maximo = ?,
         sector = ?, pasillo = ?, estante = ?, se_maneja = ?
   WHERE producto_id = ? AND deposito_id = ?
`);

const ids = {};

db.transaction(() => {
  for (const p of PRODUCTOS) {
    const info = ins.run(...p);
    const id = info.lastInsertRowid;
    ids[p[0]] = id;
    asegurarFilasDeStock(id);

    const cfg = STOCK[p[0]];
    for (const [clave, dep] of [['L1', L1], ['L2', L2]]) {
      const [, min, rep, max, sec, pas, est] = cfg[clave];
      // Los aridos solo se manejan en el local 1: alla esta la playa
      const seManeja = (min === 0 && cfg[clave][0] === 0) ? 0 : 1;
      setNiveles.run(min, rep, max, sec, pas, est, seManeja, id, dep.id);
    }
  }
})();

// El stock de apertura entra como recuento fisico, para que quede en el kardex
for (const [sku, cfg] of Object.entries(STOCK)) {
  for (const [clave, dep] of [['L1', L1], ['L2', L2]]) {
    const stock = cfg[clave][0];
    if (stock > 0) {
      registrarMovimiento({
        producto_id: ids[sku], deposito_id: dep.id,
        tipo: 'ajuste', motivo: 'inventario', cantidad: stock,
        responsable: 'Carga inicial',
        observaciones: 'Recuento físico de apertura del sistema',
      });
    }
  }
}

// Movimientos de ejemplo para que se vea el kardex trabajando
const EJEMPLOS = [
  { sku: 'CEM-0002', dep: L1, tipo: 'entrada', motivo: 'compra', cantidad: 2, ingresada_en: 'bulto',
    documento: 'R-0003-00018742', proveedor: 'Holcim Tucumán', responsable: 'Ramón', costo_unitario: 9450 },
  { sku: 'CEM-0001', dep: L1, tipo: 'salida', motivo: 'venta', cantidad: 30,
    documento: 'FA-0002-00009911', proveedor: 'Constructora Sur', responsable: 'Mostrador' },
  { sku: 'LAD-0001', dep: L1, tipo: 'salida', motivo: 'pedido', cantidad: 2, ingresada_en: 'bulto',
    documento: 'P-1042', proveedor: 'Obra Yerba Buena', responsable: 'Ramón' },
  { sku: 'CER-0001', dep: L1, tipo: 'salida', motivo: 'rotura', cantidad: 2.88, ingresada_en: 'bulto',
    responsable: 'Depósito', observaciones: 'Dos cajas quebradas al bajar el pallet' },
  { sku: 'PIN-0001', dep: L2, tipo: 'salida', motivo: 'venta', cantidad: 3,
    documento: 'FA-0004-00002210', responsable: 'Mostrador' },
  { sku: 'ARI-0002', dep: L1, tipo: 'salida', motivo: 'venta', cantidad: 4,
    documento: 'FA-0002-00009918', proveedor: 'Obra Lomas', responsable: 'Playa' },
  { sku: 'TOR-0001', dep: L2, tipo: 'salida', motivo: 'venta', cantidad: 2,
    documento: 'FA-0004-00002214', responsable: 'Mostrador' },
  { sku: 'HIE-0001', dep: L1, tipo: 'ajuste', motivo: 'inventario', cantidad: 85,
    responsable: 'Ramón', observaciones: 'Recuento del viernes: faltaban 3 barras' },
];

for (const e of EJEMPLOS) {
  try {
    registrarMovimiento({ ...e, producto_id: ids[e.sku], deposito_id: e.dep.id });
  } catch (err) {
    console.warn(`  ! ${e.sku}: ${err.message}`);
  }
}

// Una transferencia de ejemplo: al local 1 le falta cal, al 2 le sobra
try {
  registrarTransferencia({
    producto_id: ids['CEM-0003'],
    deposito_origen: L2.id, deposito_destino: L1.id,
    cantidad: 20, responsable: 'Ramón',
    observaciones: 'Al Local 1 le faltaba cal para el fin de semana',
  });
} catch (err) {
  console.warn(`  ! transferencia: ${err.message}`);
}

const n = db.prepare('SELECT COUNT(*) AS n FROM productos').get().n;
const m = db.prepare('SELECT COUNT(*) AS n FROM movimientos').get().n;
console.log(`Listo: ${n} productos y ${m} movimientos cargados en ${L1.nombre} y ${L2.nombre}.`);

// ---------- Clientes, presupuesto y cheques de ejemplo ----------

const { crearPresupuesto, crearVenta } = require('./documentos');
const { crearCheque } = require('./cheques');

const insCliente = db.prepare(
  'INSERT OR IGNORE INTO clientes (nombre, cuit, telefono, direccion) VALUES (?,?,?,?)'
);
for (const c of [
  ['Industria Ejemplo SA', '30-11111111-8', '381 555-0101', 'Parque Industrial'],
  ['Constructora Sur', '30-22222222-9', '381 555-0102', 'Yerba Buena'],
  ['Obra Lomas', null, '381 555-0103', null],
  ['Juan Pérez', null, '381 555-0104', null],
]) insCliente.run(...c);

// Fechas relativas a hoy, para que el calendario siempre tenga algo que mostrar
const HOY = new Date();
function enDias(n) {
  const d = new Date(HOY);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

try {
  crearPresupuesto({
    deposito_id: L1.id,
    cliente_nombre: 'Industria Ejemplo SA',
    responsable: 'Mostrador',
    validez_dias: 15,
    items: [
      { descripcion: 'Esmalte sintético negro', detalle: 'Tarro x 1 litro', cantidad: 12, unidad: 'un', precio_unitario: 15000 },
      { descripcion: 'Guantes PU Nitrilo', detalle: 'Unidad', cantidad: 50, unidad: 'un', precio_unitario: 2500 },
      { descripcion: 'Bolsas de residuos 60x90', detalle: 'Paquete x 10 unidades', cantidad: 2, unidad: 'paquete', precio_unitario: 4000 },
      { descripcion: 'Pinceles Número 20', detalle: 'Aprox. 5 cm', cantidad: 20, unidad: 'un', precio_unitario: 2900 },
      { descripcion: 'Rodillos', detalle: 'Aprox. 5 cm', cantidad: 20, unidad: 'un', precio_unitario: 1200 },
      { descripcion: 'Bolsa de viruta metálica', detalle: 'Paquete x 10 bolsas de 250 gr', cantidad: 1, unidad: 'paquete', precio_unitario: 40000 },
      { descripcion: 'Aguarrás', detalle: 'Botella de 1 litro', cantidad: 6, unidad: 'lt', precio_unitario: 4500 },
      { descripcion: 'Bandejas plásticas tipo delivery', detalle: 'Paquete x 100 unidades', cantidad: 1, unidad: 'paquete', precio_unitario: 15000 },
    ],
  });

  crearVenta({
    deposito_id: L1.id,
    cliente_nombre: 'Constructora Sur',
    forma_pago: 'Transferencia',
    responsable: 'Mostrador',
    items: [
      { producto_id: ids['CEM-0001'], cantidad: 10 },
      { producto_id: ids['HIE-0001'], cantidad: 4 },
    ],
  });

  crearVenta({
    deposito_id: L2.id,
    cliente_nombre: 'Juan Pérez',
    forma_pago: 'Efectivo',
    responsable: 'Mostrador',
    items: [{ producto_id: ids['PIN-0001'], cantidad: 2 }],
  });
} catch (err) {
  console.warn(`  ! documentos de ejemplo: ${err.message}`);
}

const CHEQUES = [
  ['recibido', '00012345', 'Banco Macro',        850000,  enDias(-40), enDias(-3),  'Constructora Sur', 'en_cartera'],
  ['recibido', '00087432', 'Banco Nación',       1250000, enDias(-20), enDias(4),   'Industria Ejemplo SA', 'en_cartera'],
  ['recibido', '00044219', 'Banco Galicia',      430000,  enDias(-15), enDias(11),  'Obra Lomas',       'depositado'],
  ['recibido', '00099887', 'Banco del Tucumán',  620000,  enDias(-5),  enDias(22),  'Juan Pérez',       'en_cartera'],
  ['recibido', '00031005', 'Banco Santander',    310000,  enDias(-60), enDias(-25), 'Obra Yerba Buena', 'cobrado'],
  ['emitido',  '00500141', 'Banco Macro',        1800000, enDias(-10), enDias(7),   'Acindar Distribuidor', 'entregado'],
  ['emitido',  '00500142', 'Banco Macro',        940000,  enDias(-10), enDias(18),  'Holcim Tucumán',   'entregado'],
  ['emitido',  '00500138', 'Banco Macro',        560000,  enDias(-45), enDias(-12), 'Cerámica Norte',   'debitado'],
];

for (const [tipo, numero, banco, importe, emision, cobro, contraparte, estadoCheque] of CHEQUES) {
  try {
    crearCheque({
      tipo, numero, banco, importe,
      fecha_emision: emision, fecha_cobro: cobro,
      contraparte, estado: estadoCheque,
      deposito_id: L1.id,
    });
  } catch (err) {
    console.warn(`  ! cheque ${numero}: ${err.message}`);
  }
}

const nDocs = db.prepare('SELECT COUNT(*) AS n FROM documentos').get().n;
const nCheques = db.prepare('SELECT COUNT(*) AS n FROM cheques').get().n;
console.log(`También: ${nDocs} documentos y ${nCheques} cheques de ejemplo.`);
