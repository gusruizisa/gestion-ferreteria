'use strict';

/**
 * Importa al catalogo un archivo armado a partir de comprobantes de compra.
 *
 *   node src/importar.js importar/compras-2026-11.json            (solo muestra que haria)
 *   node src/importar.js importar/compras-2026-11.json --aplicar  (lo graba)
 *
 * Que hace:
 *   - da de alta los proveedores que falten;
 *   - da de alta los productos que falten y completa costo, proveedor, marca,
 *     presentacion y codigos de los que ya estan;
 *   - si el producto trae "precio_venta" (el precio que anoto el dueno en el
 *     papel), lo carga; si no trae, NO toca el precio de venta.
 *   - NO toca el stock. Un comprobante de compra dice
 *     lo que se compro, no lo que hay hoy en el estante: el stock se carga
 *     contando (Registrar movimiento -> Ajuste -> Recuento).
 *
 * Se puede correr mas de una vez: reconoce lo que ya cargo y no lo duplica.
 */

const fs = require('fs');
const path = require('path');
const { db, asegurarFilasDeStock } = require('./db');

const archivo = process.argv[2];
const aplicar = process.argv.includes('--aplicar');
if (!archivo) {
  console.error('Uso: node src/importar.js <archivo.json> [--aplicar]');
  process.exit(1);
}

const datos = JSON.parse(fs.readFileSync(path.resolve(archivo), 'utf8'));

function prefijoSku(categoria, nombre) {
  return (categoria || nombre || 'ART')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'ART';
}

function proximoSku(categoria, nombre) {
  const base = prefijoSku(categoria, nombre);
  const usados = db.prepare('SELECT sku FROM productos WHERE sku LIKE ?').all(`${base}-%`)
    .map((f) => Number(String(f.sku).slice(base.length + 1))).filter(Number.isFinite);
  const n = (usados.length ? Math.max(...usados) : 0) + 1;
  return `${base}-${String(n).padStart(4, '0')}`;
}

const informe = { proveedores_nuevos: [], altas: [], actualizados: [], sin_cambios: 0, avisos: [], saltados: [] };

const importar = db.transaction(() => {
  // ---------- proveedores ----------
  const nombreProveedor = {};
  for (const [clave, p] of Object.entries(datos.proveedores || {})) {
    nombreProveedor[clave] = p.nombre;
    const ya = db.prepare('SELECT id FROM proveedores WHERE nombre = ? COLLATE NOCASE OR (cuit IS NOT NULL AND cuit = ?)')
      .get(p.nombre, p.cuit || '');
    if (ya) continue;
    db.prepare('INSERT INTO proveedores (nombre, cuit, telefono, email, observaciones) VALUES (?,?,?,?,?)')
      .run(p.nombre, p.cuit || null, p.telefono || null, p.email || null, p.observaciones || null);
    informe.proveedores_nuevos.push(p.nombre);
  }

  // ---------- productos ----------
  for (const p of datos.productos) {
    const proveedor = p.proveedor ? nombreProveedor[p.proveedor] : null;

    let actual = null;
    if (p.unir_con_sku) actual = db.prepare('SELECT * FROM productos WHERE sku = ?').get(p.unir_con_sku);
    if (!actual && p.codigo_barras) actual = db.prepare('SELECT * FROM productos WHERE codigo_barras = ?').get(p.codigo_barras);
    if (!actual) actual = db.prepare('SELECT * FROM productos WHERE nombre = ? COLLATE NOCASE').get(p.nombre);

    // Un codigo de barras que ya es de OTRO producto no se pisa
    let barras = p.codigo_barras || null;
    if (barras) {
      const otro = db.prepare('SELECT id, nombre FROM productos WHERE codigo_barras = ? AND id <> ?')
        .get(barras, actual ? actual.id : 0);
      if (otro) {
        informe.avisos.push(`${p.nombre}: el código de barras ${barras} ya es de "${otro.nombre}"; no se cargó.`);
        barras = null;
      }
    }

    if (!actual) {
      const sku = proximoSku(p.categoria, p.nombre);
      const info = db.prepare(`
        INSERT INTO productos
          (sku, codigo_barras, nombre, marca, categoria, unidad, presentacion, unidades_por_bulto,
           proveedor_habitual, codigo_proveedor, ultimo_costo, fecha_ultima_compra, precio_venta, observaciones)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(sku, barras, p.nombre, p.marca, p.categoria, p.unidad, p.presentacion, p.unidades_por_bulto || 1,
        proveedor, p.codigo_proveedor, p.ultimo_costo, p.fecha_ultima_compra, p.precio_venta ?? null, p.observaciones || null);
      asegurarFilasDeStock(info.lastInsertRowid);
      informe.altas.push(`${sku}  ${p.nombre}`);
    } else {
      // Lo que ya estaba cargado a mano manda: solo se completa lo vacio.
      // El costo y la fecha si se actualizan, salvo que la compra del archivo sea
      // mas vieja que la ultima cargada: importar un comprobante atrasado no baja el costo.
      const atrasada = Boolean(p.fecha_ultima_compra && actual.fecha_ultima_compra && actual.ultimo_costo !== null
        && String(p.fecha_ultima_compra).slice(0, 10) < String(actual.fecha_ultima_compra).slice(0, 10));
      if (atrasada && p.ultimo_costo !== null && p.ultimo_costo !== undefined && p.ultimo_costo !== actual.ultimo_costo) {
        informe.avisos.push(`${actual.nombre}: la compra es del ${p.fecha_ultima_compra} y ya hay una del ${actual.fecha_ultima_compra}; quedó el costo que estaba.`);
      }
      const nuevo = {
        codigo_barras: actual.codigo_barras || barras,
        marca: actual.marca || p.marca,
        categoria: actual.categoria || p.categoria,
        presentacion: actual.presentacion || p.presentacion,
        proveedor_habitual: (!atrasada && proveedor) || actual.proveedor_habitual || proveedor,
        codigo_proveedor: (!atrasada && p.codigo_proveedor) || actual.codigo_proveedor || p.codigo_proveedor,
        ultimo_costo: !atrasada && p.ultimo_costo !== null && p.ultimo_costo !== undefined ? p.ultimo_costo : actual.ultimo_costo,
        fecha_ultima_compra: (!atrasada && p.fecha_ultima_compra) || actual.fecha_ultima_compra,
        precio_venta: p.precio_venta ?? actual.precio_venta,
      };
      const cambios = Object.keys(nuevo).filter((k) => (nuevo[k] ?? null) !== (actual[k] ?? null));
      if (!cambios.length) { informe.sin_cambios++; }
      else {
        db.prepare(`
          UPDATE productos SET codigo_barras = @codigo_barras, marca = @marca, categoria = @categoria,
                 presentacion = @presentacion, proveedor_habitual = @proveedor_habitual,
                 codigo_proveedor = @codigo_proveedor, ultimo_costo = @ultimo_costo,
                 fecha_ultima_compra = @fecha_ultima_compra, precio_venta = @precio_venta,
                 actualizado_en = datetime('now','localtime')
           WHERE id = @id
        `).run({ ...nuevo, id: actual.id });
        informe.actualizados.push(`${actual.sku}  ${actual.nombre}  (${cambios.join(', ')})`);
      }
    }
    for (const a of p.avisos || []) informe.avisos.push(`${p.nombre}: ${a}`);
  }

  if (!aplicar) throw new Error('__SOLO_MOSTRAR__');
});

try {
  importar();
} catch (e) {
  if (e.message !== '__SOLO_MOSTRAR__') { console.error('No se pudo importar:', e.message); process.exit(1); }
}

console.log(`\n${datos.titulo || archivo}`);
console.log(aplicar ? 'IMPORTADO.' : 'SIMULACIÓN: no se grabó nada. Para grabar, agregar --aplicar');
console.log(`  Proveedores nuevos: ${informe.proveedores_nuevos.length}`);
console.log(`  Productos dados de alta: ${informe.altas.length}`);
console.log(`  Productos actualizados: ${informe.actualizados.length}`);
console.log(`  Ya estaban iguales: ${informe.sin_cambios}`);
if (process.argv.includes('--detalle')) {
  for (const t of ['proveedores_nuevos', 'altas', 'actualizados', 'avisos']) {
    console.log(`\n${t}:`);
    for (const l of informe[t]) console.log('  ' + l);
  }
} else {
  for (const l of informe.actualizados) console.log('    ~ ' + l);
  console.log(`  Avisos para revisar: ${informe.avisos.length} (agregar --detalle para verlos)`);
}
