'use strict';

const fs = require('fs');
const path = require('path');
const sqlite = require('./sqlite');

const DATA_DIR = process.env.MANANTIAL_DATA_DIR || path.join(__dirname, '..', 'datos');
const DB_PATH = path.join(DATA_DIR, 'manantial.db');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = sqlite.abrir(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('cache_size = -32000');     // hasta 32 MB de la base en memoria (de fabrica son 2)
db.pragma('temp_store = MEMORY');

// Aplica el esquema (todo es CREATE ... IF NOT EXISTS, se puede correr siempre)
const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);

// Una vista es solo una consulta con nombre: si cambio en schema.sql, se rehace
const sinEspacios = (sql) => sql.replace(/IF NOT EXISTS /, '').replace(/;\s*$/, '').replace(/\s+/g, ' ').trim();
for (const [definicion, vista] of schema.matchAll(/^CREATE VIEW IF NOT EXISTS (\w+) AS$[\s\S]*?;\s*$/gm)) {
  const guardada = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = ?").get(vista);
  if (sinEspacios(guardada.sql) !== sinEspacios(definicion)) {
    db.transaction(() => { db.exec(`DROP VIEW ${vista}`); db.exec(definicion); })();
  }
}

// ---- Columnas que se agregaron despues de la primera version ----
// schema.sql solo crea tablas nuevas; a una tabla que ya existe hay que
// sumarle la columna a mano, una sola vez.
function asegurarColumna(tabla, columna, definicion) {
  const hay = db.prepare(`PRAGMA table_info(${tabla})`).all().some((c) => c.name === columna);
  if (!hay) db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion}`);
}
// El codigo con que el proveedor habitual nombra el producto en sus remitos
asegurarColumna('productos', 'codigo_proveedor', 'TEXT');
// Factura electronica: alicuota de IVA del producto (el precio de venta la incluye)
// y condicion frente al IVA del cliente (codigos de ARCA; 5 = consumidor final).
asegurarColumna('productos', 'alicuota_iva', 'REAL NOT NULL DEFAULT 21');
asegurarColumna('clientes', 'condicion_iva', 'INTEGER');
// Cada cliente de cuenta corriente es de una sucursal
asegurarColumna('clientes', 'deposito_id', 'INTEGER REFERENCES depositos(id)');
// La sesion se abrio por internet (tunel): dura menos
asegurarColumna('sesiones', 'por_internet', 'INTEGER NOT NULL DEFAULT 0');

// ---- Unidades de medida del rubro. Se cargan una sola vez. ----
const UNIDADES = [
  ['un',     'Unidad',          'un',  0],
  ['bolsa',  'Bolsa',           'bol', 0],
  ['caja',   'Caja',            'caj', 0],
  ['paquete','Paquete',         'paq', 0],
  ['pallet', 'Pallet',          'pal', 0],
  ['rollo',  'Rollo',           'rol', 0],
  ['m',      'Metro lineal',    'm',   2],
  ['m2',     'Metro cuadrado',  'm2',  2],
  ['m3',     'Metro cúbico',    'm3',  2],
  ['kg',     'Kilogramo',       'kg',  2],
  ['tn',     'Tonelada',        'tn',  3],
  ['lt',     'Litro',           'lt',  2],
  ['juego',  'Juego',           'jgo', 0],
  ['barra',  'Barra',           'bar', 0],
  ['chapa',  'Chapa',           'cha', 0],
  ['tira',   'Tira',            'tir', 0],
];

const CATEGORIAS = [
  'Cemento y cales', 'Áridos', 'Ladrillos y bloques', 'Hierros y mallas',
  'Chapas y perfiles', 'Caños y PVC', 'Plomería', 'Electricidad',
  'Pinturas', 'Impermeabilizantes', 'Adhesivos y pastinas',
  'Cerámicos y porcelanatos', 'Sanitarios', 'Griferías', 'Herramientas',
  'Tornillería', 'Ferretería general', 'Maderas', 'Durlock', 'Aislantes',
  'Techos', 'Accesorios',
];

// Los locales. Se pueden renombrar cuando haga falta con `npm run locales`:
// lo que importa es el id, no el nombre.
const DEPOSITOS = [
  ['L1', 'Casa central', 1, 10],
  ['L2', 'Sucursal Norte', 0, 20],
  ['L3', 'Sucursal Sur', 0, 30],
];

const insUnidad = db.prepare(
  'INSERT OR IGNORE INTO unidades (codigo, nombre, abrev, decimales) VALUES (?,?,?,?)'
);
const insCat = db.prepare(
  'INSERT OR IGNORE INTO categorias (nombre, orden) VALUES (?,?)'
);
const insDeposito = db.prepare(
  'INSERT OR IGNORE INTO depositos (codigo, nombre, es_principal, orden) VALUES (?,?,?,?)'
);

db.transaction(() => {
  for (const u of UNIDADES) insUnidad.run(...u);
  CATEGORIAS.forEach((c, i) => insCat.run(c, (i + 1) * 10));
  for (const d of DEPOSITOS) insDeposito.run(...d);

})();

// ---- Relevamiento: lista de candidatos para la carga inicial del catalogo ----
// Se siembra una sola vez, cuando la tabla esta vacia. Si despues alguien
// borra una fila, no vuelve a aparecer: la decision del usuario manda.
const RUBRO_A_CATEGORIA = {
  'Áridos y aglomerantes': 'Cemento y cales',
  'Hierros, mallas y chapas': 'Hierros y mallas',
  'Electricidad': 'Electricidad',
  'Pinturería': 'Pinturas',
  'Herramientas': 'Herramientas',
  'Tornillería y fijaciones': 'Tornillería',
  'Plomería y agua': 'Plomería',
  'Sanitarios y grifería': 'Sanitarios',
  'Adhesivos, seguridad y varios': 'Adhesivos y pastinas',
};

function sembrarSugeridos() {
  const yaHay = db.prepare('SELECT COUNT(*) AS n FROM sugeridos').get().n;
  if (yaHay > 0) return 0;

  const archivo = path.join(__dirname, 'sugeridos.json');
  if (!fs.existsSync(archivo)) return 0;

  let lista;
  try {
    lista = JSON.parse(fs.readFileSync(archivo, 'utf8'));
  } catch (e) {
    console.warn('  ! No se pudo leer sugeridos.json:', e.message);
    return 0;
  }

  const ins = db.prepare(`
    INSERT OR IGNORE INTO sugeridos (orden, rubro, nombre, unidad_texto, unidad, nota)
    VALUES (?,?,?,?,?,?)
  `);
  db.transaction(() => {
    lista.forEach((s, i) => {
      ins.run(i + 1, s.rubro || 'Varios', s.nombre, s.unidad_texto || null,
        s.unidad || null, s.nota || null);
    });
  })();
  return lista.length;
}

sembrarSugeridos();

// Un local nuevo arranca con la ficha de stock (en cero) de todos los productos
db.exec(`
  INSERT OR IGNORE INTO stock_deposito (producto_id, deposito_id)
  SELECT p.id, d.id FROM productos p CROSS JOIN depositos d WHERE d.activo = 1
`);

/** Categoria del maestro que le corresponde a un rubro del relevamiento. */
function categoriaDeRubro(rubro) {
  return RUBRO_A_CATEGORIA[rubro] || null;
}

/** Ids de los depositos activos, en orden. */
function depositosActivos() {
  return db.prepare('SELECT * FROM depositos WHERE activo = 1 ORDER BY orden, id').all();
}

/**
 * Se asegura de que el producto tenga su fila de stock en todos los depositos
 * activos. Si manana se abre un tercer local, esto lo completa solo.
 */
const faltaFila = db.prepare(`
  SELECT 1 FROM depositos d WHERE d.activo = 1
     AND NOT EXISTS (SELECT 1 FROM stock_deposito s WHERE s.producto_id = ? AND s.deposito_id = d.id)`);
const insFilas = db.prepare(
  'INSERT OR IGNORE INTO stock_deposito (producto_id, deposito_id) SELECT ?, id FROM depositos WHERE activo = 1'
);
function asegurarFilasDeStock(productoId) {
  // Casi siempre estan: se mira antes, para no pedir turno de escritura por nada
  if (faltaFila.get(productoId)) insFilas.run(productoId);
}

module.exports = {
  db, DB_PATH, DATA_DIR, depositosActivos, asegurarFilasDeStock, categoriaDeRubro,
};
