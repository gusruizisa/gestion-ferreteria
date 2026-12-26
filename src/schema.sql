-- ============================================================
--  El Manantial - Control de Stock
--  Esquema v2: dos locales, un solo maestro de productos,
--              stock separado por deposito y transferencias.
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------- Tablas de apoyo ----------

CREATE TABLE IF NOT EXISTS unidades (
  codigo      TEXT PRIMARY KEY,
  nombre      TEXT NOT NULL,
  abrev       TEXT NOT NULL,
  decimales   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS categorias (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre      TEXT NOT NULL UNIQUE,
  orden       INTEGER NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS proveedores (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre      TEXT NOT NULL UNIQUE,
  cuit        TEXT,
  telefono    TEXT,
  email       TEXT,
  contacto    TEXT,
  observaciones TEXT,
  activo      INTEGER NOT NULL DEFAULT 1
);

-- ---------- Depositos (los locales) ----------

CREATE TABLE IF NOT EXISTS depositos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo        TEXT NOT NULL UNIQUE,
  nombre        TEXT NOT NULL,
  direccion     TEXT,
  telefono      TEXT,
  es_principal  INTEGER NOT NULL DEFAULT 0,
  activo        INTEGER NOT NULL DEFAULT 1,
  orden         INTEGER NOT NULL DEFAULT 100
);

-- ---------- Maestro de productos (COMPARTIDO por los dos locales) ----------
-- Aca va lo que es igual en los dos: que es el producto, como se mide,
-- a quien se le compra y a cuanto se vende.

CREATE TABLE IF NOT EXISTS productos (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  sku                 TEXT    NOT NULL UNIQUE,
  codigo_barras       TEXT,
  nombre              TEXT    NOT NULL,
  descripcion         TEXT,
  marca               TEXT,
  categoria           TEXT,
  subcategoria        TEXT,

  unidad              TEXT    NOT NULL REFERENCES unidades(codigo),
  presentacion        TEXT,
  unidades_por_bulto  REAL    NOT NULL DEFAULT 1 CHECK (unidades_por_bulto > 0),

  proveedor_habitual  TEXT,
  ultimo_costo        REAL,
  precio_venta        REAL,
  fecha_ultima_compra TEXT,

  observaciones       TEXT,
  activo              INTEGER NOT NULL DEFAULT 1,
  creado_en           TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  actualizado_en      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_productos_nombre    ON productos(nombre);
CREATE INDEX IF NOT EXISTS idx_productos_categoria ON productos(categoria);
CREATE INDEX IF NOT EXISTS idx_productos_barras    ON productos(codigo_barras);

-- ---------- Stock POR DEPOSITO ----------
-- Cada local tiene su propia existencia, su propio minimo y su propia ubicacion.
-- El mismo cemento puede estar en Galpon 1 en un local y en el fondo en el otro.

CREATE TABLE IF NOT EXISTS stock_deposito (
  producto_id         INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
  deposito_id         INTEGER NOT NULL REFERENCES depositos(id),

  stock_actual        REAL    NOT NULL DEFAULT 0,
  stock_comprometido  REAL    NOT NULL DEFAULT 0 CHECK (stock_comprometido >= 0),
  stock_minimo        REAL    NOT NULL DEFAULT 0 CHECK (stock_minimo >= 0),
  punto_reposicion    REAL,
  stock_maximo        REAL,

  sector              TEXT,
  pasillo             TEXT,
  estante             TEXT,

  fecha_ultimo_movimiento TEXT,
  se_maneja           INTEGER NOT NULL DEFAULT 1,  -- 0 = este local no trabaja este articulo

  PRIMARY KEY (producto_id, deposito_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_deposito ON stock_deposito(deposito_id);

-- ---------- Kardex ----------
-- Todo movimiento pertenece a UN deposito. Una transferencia son dos
-- movimientos hermanos (salida de uno, entrada al otro) con el mismo
-- transferencia_id, para que se puedan leer juntos.

CREATE TABLE IF NOT EXISTS movimientos (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha           TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  producto_id     INTEGER NOT NULL REFERENCES productos(id),
  deposito_id     INTEGER NOT NULL REFERENCES depositos(id),
  tipo            TEXT NOT NULL,   -- 'entrada' | 'salida' | 'ajuste'
  motivo          TEXT NOT NULL,
  cantidad        REAL NOT NULL,   -- en la unidad del producto, con signo
  unidad          TEXT NOT NULL,
  stock_anterior  REAL NOT NULL,
  stock_posterior REAL NOT NULL,
  documento       TEXT,
  proveedor       TEXT,
  responsable     TEXT,
  costo_unitario  REAL,
  observaciones   TEXT,
  transferencia_id TEXT,           -- une los dos lados de una transferencia
  creado_en       TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_mov_producto ON movimientos(producto_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_mov_deposito ON movimientos(deposito_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_mov_compras  ON movimientos(fecha) WHERE tipo = 'entrada' AND motivo = 'compra';
-- Nadie los usaba, y cada renglon vendido los tenia que actualizar
DROP INDEX IF EXISTS idx_mov_fecha;
DROP INDEX IF EXISTS idx_mov_transf;
CREATE INDEX IF NOT EXISTS idx_mov_documento ON movimientos(documento);

-- ---------- Vistas ----------

-- Una fila por producto y por deposito: como esta el articulo EN ESE LOCAL.
CREATE VIEW IF NOT EXISTS v_stock AS
SELECT
  p.id AS producto_id,
  s.deposito_id,
  d.codigo  AS deposito_codigo,
  d.nombre  AS deposito_nombre,
  p.sku, p.codigo_barras, p.nombre, p.descripcion, p.marca,
  p.categoria, p.subcategoria, p.unidad, p.presentacion, p.unidades_por_bulto,
  p.proveedor_habitual, p.ultimo_costo, p.precio_venta, p.fecha_ultima_compra,
  p.observaciones, p.activo,
  s.stock_actual, s.stock_comprometido, s.stock_minimo,
  s.punto_reposicion, s.stock_maximo,
  s.sector, s.pasillo, s.estante, s.fecha_ultimo_movimiento, s.se_maneja,
  (s.stock_actual - s.stock_comprometido) AS stock_disponible,
  CASE
    WHEN p.activo = 0 OR s.se_maneja = 0                   THEN 'inactivo'
    WHEN s.stock_actual <= 0                               THEN 'sin_stock'
    WHEN s.stock_actual <= s.stock_minimo                  THEN 'critico'
    WHEN s.punto_reposicion IS NOT NULL
         AND s.stock_actual <= s.punto_reposicion          THEN 'reponer'
    ELSE 'ok'
  END AS estado_stock
FROM productos p
JOIN stock_deposito s ON s.producto_id = p.id
JOIN depositos d      ON d.id = s.deposito_id;

-- Una fila por producto sumando los dos locales, para mirar la empresa entera.
CREATE VIEW IF NOT EXISTS v_stock_total AS
SELECT
  p.id AS producto_id,
  0 AS deposito_id,
  'TODOS' AS deposito_codigo,
  'Todos los depósitos' AS deposito_nombre,
  p.sku, p.codigo_barras, p.nombre, p.descripcion, p.marca,
  p.categoria, p.subcategoria, p.unidad, p.presentacion, p.unidades_por_bulto,
  p.proveedor_habitual, p.ultimo_costo, p.precio_venta, p.fecha_ultima_compra,
  p.observaciones, p.activo,
  SUM(s.stock_actual)       AS stock_actual,
  SUM(s.stock_comprometido) AS stock_comprometido,
  SUM(s.stock_minimo)       AS stock_minimo,
  SUM(s.punto_reposicion)   AS punto_reposicion,
  SUM(s.stock_maximo)       AS stock_maximo,
  NULL AS sector, NULL AS pasillo, NULL AS estante,
  MAX(s.fecha_ultimo_movimiento) AS fecha_ultimo_movimiento,
  MAX(s.se_maneja) AS se_maneja,
  SUM(s.stock_actual - s.stock_comprometido) AS stock_disponible,
  CASE
    WHEN p.activo = 0                                          THEN 'inactivo'
    WHEN SUM(s.stock_actual) <= 0                              THEN 'sin_stock'
    WHEN SUM(s.stock_actual) <= SUM(s.stock_minimo)            THEN 'critico'
    WHEN SUM(s.stock_actual) <= SUM(COALESCE(s.punto_reposicion, s.stock_minimo))
                                                               THEN 'reponer'
    ELSE 'ok'
  END AS estado_stock,
  -- en cuantos locales este articulo esta por debajo del minimo
  SUM(CASE WHEN s.se_maneja = 1 AND s.stock_actual <= s.stock_minimo THEN 1 ELSE 0 END)
    AS locales_bajo_minimo
-- CROSS JOIN = de cada producto a sus locales, en ese orden. Si elige SQLite, va al
-- reves y arma una tabla temporal para agrupar: tarda mas del doble.
FROM productos p
CROSS JOIN stock_deposito s ON s.producto_id = p.id
WHERE s.se_maneja = 1
GROUP BY p.id;

-- ============================================================
--  v3: clientes, presupuestos, ventas y cheques
-- ============================================================

CREATE TABLE IF NOT EXISTS clientes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre        TEXT NOT NULL,
  cuit          TEXT,
  telefono      TEXT,
  email         TEXT,
  direccion     TEXT,
  observaciones TEXT,
  activo        INTEGER NOT NULL DEFAULT 1,
  creado_en     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_clientes_nombre ON clientes(nombre);

-- Presupuestos y ventas comparten estructura: son el mismo papel con
-- distinto peso. El presupuesto NO toca el stock; la venta SI.
CREATE TABLE IF NOT EXISTS documentos (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo           TEXT NOT NULL,          -- 'presupuesto' | 'venta'
  numero         INTEGER NOT NULL,       -- correlativo POR LOCAL y por tipo
  deposito_id    INTEGER NOT NULL REFERENCES depositos(id),
  fecha          TEXT NOT NULL DEFAULT (datetime('now','localtime')),

  cliente_id     INTEGER REFERENCES clientes(id),
  cliente_nombre TEXT NOT NULL,          -- se guarda el nombre tal cual salio impreso

  estado         TEXT NOT NULL,          -- presupuesto: emitido|aceptado|vencido|anulado
                                         -- venta:       emitida|anulada
  validez_dias   INTEGER,                -- solo presupuestos
  forma_pago     TEXT,
  total          REAL NOT NULL DEFAULT 0,
  observaciones  TEXT,
  responsable    TEXT,

  -- Si esta venta nacio de un presupuesto, queda el vinculo en los dos sentidos
  presupuesto_id INTEGER REFERENCES documentos(id),
  venta_id       INTEGER REFERENCES documentos(id),

  creado_en      TEXT NOT NULL DEFAULT (datetime('now','localtime')),

  UNIQUE (tipo, deposito_id, numero)
);

CREATE INDEX IF NOT EXISTS idx_doc_tipo_fecha ON documentos(tipo, fecha);
CREATE INDEX IF NOT EXISTS idx_doc_por_vencer ON documentos(fecha) WHERE tipo = 'presupuesto' AND estado = 'emitido';
DROP INDEX IF EXISTS idx_doc_tipo;      -- lo reemplaza idx_doc_tipo_fecha
CREATE INDEX IF NOT EXISTS idx_doc_cliente ON documentos(cliente_id);
CREATE INDEX IF NOT EXISTS idx_doc_fecha   ON documentos(fecha DESC);

-- Un renglon del documento. producto_id puede ser NULL: en un presupuesto se
-- puede cotizar algo que todavia no esta en el maestro.
CREATE TABLE IF NOT EXISTS documento_items (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  documento_id    INTEGER NOT NULL REFERENCES documentos(id) ON DELETE CASCADE,
  orden           INTEGER NOT NULL DEFAULT 0,
  producto_id     INTEGER REFERENCES productos(id),
  descripcion     TEXT NOT NULL,
  detalle         TEXT,
  cantidad        REAL NOT NULL CHECK (cantidad > 0),
  unidad          TEXT NOT NULL DEFAULT 'un',
  ingresada_en    TEXT NOT NULL DEFAULT 'unidad',  -- 'unidad' | 'bulto'
  precio_unitario REAL NOT NULL DEFAULT 0,
  subtotal        REAL NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_items_doc ON documento_items(documento_id, orden);

-- ---------- Cheques ----------
-- recibido = de un cliente, entra plata en la fecha de cobro
-- emitido  = propio a un proveedor, sale plata en la fecha de debito

CREATE TABLE IF NOT EXISTS cheques (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo          TEXT NOT NULL,           -- 'recibido' | 'emitido'
  numero        TEXT NOT NULL,
  banco         TEXT NOT NULL,
  importe       REAL NOT NULL CHECK (importe > 0),
  fecha_emision TEXT,
  fecha_cobro   TEXT NOT NULL,           -- el dia que se cobra o se debita
  -- recibido: quien lo firmo. emitido: a quien se lo dimos.
  contraparte   TEXT,
  cliente_id    INTEGER REFERENCES clientes(id),
  deposito_id   INTEGER REFERENCES depositos(id),
  documento_id  INTEGER REFERENCES documentos(id),
  estado        TEXT NOT NULL,
  -- recibido: en_cartera|depositado|cobrado|rechazado|endosado
  -- emitido:  entregado|debitado|rechazado|anulado
  fecha_estado  TEXT,
  observaciones TEXT,
  creado_en     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_cheques_fecha  ON cheques(fecha_cobro);
CREATE INDEX IF NOT EXISTS idx_cheques_estado ON cheques(estado);
CREATE INDEX IF NOT EXISTS idx_cheques_tipo   ON cheques(tipo, fecha_cobro);

-- ============================================================
--  v5: relevamiento guiado para cargar el catalogo inicial
-- ============================================================

-- Lista de productos tipicos de corralon que sirve de andamio para la
-- carga inicial. No son productos del maestro: son CANDIDATOS. Primero se
-- decide cual se maneja (pasada 1, en el escritorio) y despues se completa
-- con la mercaderia delante (pasada 2, en el deposito).
CREATE TABLE IF NOT EXISTS sugeridos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  orden         INTEGER NOT NULL DEFAULT 0,
  rubro         TEXT NOT NULL,
  nombre        TEXT NOT NULL,
  unidad_texto  TEXT,              -- como lo escribio el relevamiento ("Bolsa 25 kg")
  unidad        TEXT,              -- unidad de la app deducida, puede quedar NULL
  nota          TEXT,
  -- pendiente | si | no | a_pedido
  decision      TEXT NOT NULL DEFAULT 'pendiente',
  decidido_en   TEXT,
  -- cuando ya se dio de alta, queda apuntando al producto real
  producto_id   INTEGER REFERENCES productos(id),
  cargado_en    TEXT,
  UNIQUE (rubro, nombre)
);

CREATE INDEX IF NOT EXISTS idx_sugeridos_decision ON sugeridos(decision, orden);

-- ============================================================
--  v6: usuarios con clave, sesiones y cuenta corriente de clientes
-- ============================================================

-- Quien puede entrar al sistema y que puede hacer.
--   dueno     : todo
--   mostrador : vende, presupuesta, cobra, carga cheques, registra entradas y salidas
--   deposito  : productos, movimientos, ajustes, transferencias y carga del catalogo
-- La clave nunca se guarda: se guarda su huella (scrypt) con una sal propia.
CREATE TABLE IF NOT EXISTS usuarios (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nombre              TEXT NOT NULL,
  rol                 TEXT NOT NULL,
  clave_hash          TEXT NOT NULL,
  clave_sal           TEXT NOT NULL,
  debe_cambiar_clave  INTEGER NOT NULL DEFAULT 0,
  deposito_id         INTEGER REFERENCES depositos(id),   -- local donde trabaja habitualmente
  activo              INTEGER NOT NULL DEFAULT 1,
  creado_en           TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  ultimo_ingreso      TEXT
);

-- Una fila por navegador con la sesion abierta. Se guarda la huella del
-- token, no el token: quien copie la base no puede hacerse pasar por nadie.
CREATE TABLE IF NOT EXISTS sesiones (
  token_hash  TEXT PRIMARY KEY,
  usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  creada_en   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  expira_en   TEXT NOT NULL,
  ultimo_uso  TEXT,
  origen      TEXT
);

CREATE INDEX IF NOT EXISTS idx_sesiones_usuario ON sesiones(usuario_id);

-- Registro de actividad (ver registro.js): ingresos, precios, usuarios, cheques.
CREATE TABLE IF NOT EXISTS registro (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha    TEXT NOT NULL,
  usuario  TEXT,                 -- "Nombre (usuario)", como era en ese momento
  accion   TEXT NOT NULL,
  detalle  TEXT,
  origen   TEXT                  -- desde que conexion
);

CREATE INDEX IF NOT EXISTS idx_registro_accion ON registro(accion, id);

-- ---------- Cuenta corriente ----------
-- Cada renglon es algo que el cliente quedo debiendo (cargo) o algo que
-- pago (pago). El saldo no se guarda en ningun lado: es la suma de los
-- cargos menos la suma de los pagos, sin contar lo anulado. Asi nunca
-- puede quedar un saldo que no se pueda explicar renglon por renglon.
CREATE TABLE IF NOT EXISTS cc_movimientos (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id      INTEGER NOT NULL REFERENCES clientes(id),
  fecha           TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  tipo            TEXT NOT NULL CHECK (tipo IN ('cargo','pago')),
  concepto        TEXT NOT NULL,
  importe         REAL NOT NULL CHECK (importe > 0),
  forma_pago      TEXT,                               -- solo pagos
  documento_id    INTEGER REFERENCES documentos(id),  -- la venta que origino el cargo
  cheque_id       INTEGER REFERENCES cheques(id),     -- si pago con cheque
  deposito_id     INTEGER REFERENCES depositos(id),
  observaciones   TEXT,
  responsable     TEXT,
  anulado         INTEGER NOT NULL DEFAULT 0,
  anulado_en      TEXT,
  anulado_por     TEXT,
  anulado_motivo  TEXT,
  creado_en       TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Llevan de mas lo que se suma: asi los saldos salen del indice, sin ir a buscar cada fila
CREATE INDEX IF NOT EXISTS idx_cc_cuenta    ON cc_movimientos(cliente_id, fecha, id, anulado, tipo, importe);
DROP INDEX IF EXISTS idx_cc_cliente;
CREATE INDEX IF NOT EXISTS idx_cc_documento ON cc_movimientos(documento_id);
CREATE INDEX IF NOT EXISTS idx_cc_fecha     ON cc_movimientos(fecha);

-- ============================================================
--  v7: factura electronica (ARCA)
-- ============================================================

-- Datos fiscales del emisor. Una sola fila (id = 1).
-- El certificado y su clave NO van en la base: viven en datos/arca/<ambiente>/
CREATE TABLE IF NOT EXISTS arca_config (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  cuit                TEXT,
  razon_social        TEXT,
  nombre_fantasia     TEXT,
  domicilio           TEXT,
  iibb                TEXT,
  inicio_actividades  TEXT,
  punto_venta         INTEGER,
  ambiente            TEXT NOT NULL DEFAULT 'homologacion',  -- 'homologacion' (prueba) | 'produccion'
  actualizado_en      TEXT
);

-- Permiso de acceso que da ARCA (vale 12 horas). Se guarda para no pedir
-- otro antes de tiempo: ARCA rechaza un pedido nuevo si el anterior sigue vigente.
CREATE TABLE IF NOT EXISTS arca_tickets (
  ambiente  TEXT PRIMARY KEY,
  token     TEXT NOT NULL,
  sign      TEXT NOT NULL,
  vence     TEXT NOT NULL
);

-- Cada factura o nota de credito pedida a ARCA. Una venta puede tener su
-- factura y, si se anula, su nota de credito. Lo rechazado queda como
-- historia, sin numero (ARCA no consume el numero de un rechazo).
CREATE TABLE IF NOT EXISTS facturas (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  documento_id           INTEGER NOT NULL REFERENCES documentos(id),
  ambiente               TEXT NOT NULL,
  clase                  TEXT NOT NULL CHECK (clase IN ('factura','nota_credito')),
  letra                  TEXT NOT NULL CHECK (letra IN ('A','B')),
  cbte_tipo              INTEGER NOT NULL,
  punto_venta            INTEGER NOT NULL,
  numero                 INTEGER,
  fecha                  TEXT NOT NULL,
  doc_tipo               INTEGER NOT NULL,
  doc_nro                TEXT NOT NULL,
  receptor_nombre        TEXT NOT NULL,
  receptor_domicilio     TEXT,
  condicion_iva_receptor INTEGER NOT NULL,
  neto                   REAL NOT NULL,
  iva                    REAL NOT NULL,
  total                  REAL NOT NULL,
  alicuotas              TEXT NOT NULL,          -- JSON [{alicuota, base, iva, total}]
  estado                 TEXT NOT NULL CHECK (estado IN ('pendiente','autorizada','rechazada')),
  cae                    TEXT,
  cae_vto                TEXT,
  observaciones          TEXT,
  error                  TEXT,
  factura_asociada_id    INTEGER REFERENCES facturas(id),
  responsable            TEXT,
  creado_en              TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  autorizada_en          TEXT,
  UNIQUE (ambiente, cbte_tipo, punto_venta, numero)
);

CREATE INDEX IF NOT EXISTS idx_facturas_documento ON facturas(documento_id);
CREATE INDEX IF NOT EXISTS idx_facturas_estado    ON facturas(estado);
-- Sin este, buscar la nota de credito de cada factura recorria todas las facturas
CREATE INDEX IF NOT EXISTS idx_facturas_asociada  ON facturas(factura_asociada_id) WHERE factura_asociada_id IS NOT NULL;

-- ============================================================
--  v8: cuenta corriente en mercaderia, a precio del dia
-- ============================================================

-- Lo que el cliente se llevo y debe, renglon por renglon. Si el renglon es
-- un producto, lo que debe se calcula con el precio de venta de HOY: si sube
-- el precio, sube la deuda. Lo que no es producto (un flete, un cheque
-- rechazado) queda con su importe fijo.
-- `pendiente` es cuanto de ese renglon falta pagar (en la unidad del renglon).
CREATE TABLE IF NOT EXISTS cc_items (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  movimiento_id    INTEGER NOT NULL REFERENCES cc_movimientos(id),
  cliente_id       INTEGER NOT NULL REFERENCES clientes(id),
  orden            INTEGER NOT NULL DEFAULT 0,
  producto_id      INTEGER REFERENCES productos(id),
  descripcion      TEXT NOT NULL,
  cantidad         REAL NOT NULL CHECK (cantidad > 0),
  unidad           TEXT,
  ingresada_en     TEXT NOT NULL DEFAULT 'unidad',   -- 'unidad' | 'bulto'
  precio_original  REAL NOT NULL,                     -- precio unitario el dia que se lo llevo
  precio_lista     REAL,                              -- precio de lista del producto ese dia (para actualizar en proporcion)
  precio_fijo      INTEGER NOT NULL DEFAULT 0,        -- 1 = no se actualiza (no es un producto)
  pendiente        REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cc_items_cliente ON cc_items(cliente_id, pendiente);
CREATE INDEX IF NOT EXISTS idx_cc_items_mov     ON cc_items(movimiento_id);
-- Lo que todavia se debe: es poco, aunque la historia sea larga (el numero es CASI_CERO de ctacte.js)
CREATE INDEX IF NOT EXISTS idx_cc_items_deuda   ON cc_items(cliente_id) WHERE pendiente > 0.000001;

-- Que parte de cada renglon cancelo cada pago, al precio del dia del pago.
-- Si se anula el pago, se borran sus aplicaciones y el renglon vuelve a deberse.
CREATE TABLE IF NOT EXISTS cc_aplicaciones (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  pago_id   INTEGER NOT NULL REFERENCES cc_movimientos(id),
  item_id   INTEGER NOT NULL REFERENCES cc_items(id),
  cantidad  REAL NOT NULL,
  importe   REAL NOT NULL,
  fecha     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_cc_apl_importe ON cc_aplicaciones(pago_id, importe);
DROP INDEX IF EXISTS idx_cc_apl_pago;
CREATE INDEX IF NOT EXISTS idx_cc_apl_item ON cc_aplicaciones(item_id);

-- Se fio un producto que no tenia precio de lista, a un precio arreglado. El
-- primer precio que se le cargue pasa a ser la base de esa deuda: ese dia no
-- cambia, y despues se actualiza en la misma proporcion que la lista.
CREATE TRIGGER IF NOT EXISTS trg_cc_primer_precio
AFTER UPDATE OF precio_venta ON productos
WHEN NEW.precio_venta > 0 AND COALESCE(OLD.precio_venta, 0) <= 0
BEGIN
  UPDATE cc_items
     SET precio_lista = NEW.precio_venta * CASE WHEN ingresada_en = 'bulto' THEN NEW.unidades_por_bulto ELSE 1 END
   WHERE producto_id = NEW.id AND precio_fijo = 0 AND precio_lista IS NULL;
END;
