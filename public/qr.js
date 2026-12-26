/* ============================================================
   Generador de codigos QR (modo byte, correccion M), sin librerias.
   Sigue el estandar ISO/IEC 18004; basado en el algoritmo de
   referencia de Project Nayuki (licencia MIT).
     qrSvg('https://...', { tam: 120 })  -> '<svg ...>'
   ============================================================ */
'use strict';

const QR = (() => {
  const FORMATO = { L: 1, M: 0 };
  const ECC_POR_BLOQUE = {
    L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  };
  const BLOQUES = {
    L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  };

  function modulosDeDatos(ver) {
    let r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const n = Math.floor(ver / 7) + 2;
      r -= (25 * n - 10) * n - 55;
      if (ver >= 7) r -= 36;
    }
    return r;
  }
  const palabrasDeDatos = (ver, ecl) => Math.floor(modulosDeDatos(ver) / 8) - ECC_POR_BLOQUE[ecl][ver] * BLOQUES[ecl][ver];

  // Multiplicar en el campo del QR: con las tablas ya hechas es una suma en vez de ocho pasos
  const EXP = new Uint8Array(510);
  const LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = EXP[i + 255] = x;
    LOG[x] = i;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
  }
  const mult = (x, y) => (x && y ? EXP[LOG[x] + LOG[y]] : 0);

  function divisor(grado) {
    const r = [];
    for (let i = 0; i < grado - 1; i++) r.push(0);
    r.push(1);
    let raiz = 1;
    for (let i = 0; i < grado; i++) {
      for (let j = 0; j < r.length; j++) {
        r[j] = mult(r[j], raiz);
        if (j + 1 < r.length) r[j] ^= r[j + 1];
      }
      raiz = mult(raiz, 0x02);
    }
    return r;
  }
  function resto(datos, div) {
    const largo = div.length;
    const r = new Uint8Array(datos.length + largo);
    r.set(datos);
    for (let k = 0; k < datos.length; k++) {
      const f = r[k];
      if (f) for (let i = 0; i < largo; i++) r[k + 1 + i] ^= mult(div[i], f);
    }
    return Array.from(r.subarray(datos.length));
  }

  function codificar(texto, ecl = 'M') {
    const bytes = Array.from(new TextEncoder().encode(texto));
    let ver;
    let capacidad = 0;
    for (ver = 1; ver <= 40; ver++) {
      capacidad = palabrasDeDatos(ver, ecl) * 8;
      if (4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= capacidad) break;
    }
    if (ver > 40) throw new Error('Texto demasiado largo para un QR');

    const bits = [];
    const poner = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
    poner(4, 4);
    poner(bytes.length, ver < 10 ? 8 : 16);
    for (const b of bytes) poner(b, 8);
    poner(0, Math.min(4, capacidad - bits.length));
    poner(0, (8 - (bits.length % 8)) % 8);
    for (let relleno = 0xec; bits.length < capacidad; relleno ^= 0xec ^ 0x11) poner(relleno, 8);
    const datos = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      datos.push(v);
    }

    // Correccion de errores por bloque y entrelazado
    const nBloques = BLOQUES[ecl][ver];
    const eccLen = ECC_POR_BLOQUE[ecl][ver];
    const crudas = Math.floor(modulosDeDatos(ver) / 8);
    const nCortos = nBloques - (crudas % nBloques);
    const largoCorto = Math.floor(crudas / nBloques);
    const div = divisor(eccLen);
    const bloques = [];
    for (let i = 0, k = 0; i < nBloques; i++) {
      const dat = datos.slice(k, k + largoCorto - eccLen + (i < nCortos ? 0 : 1));
      k += dat.length;
      const ecc = resto(dat, div);
      if (i < nCortos) dat.push(0);
      bloques.push(dat.concat(ecc));
    }
    const final = [];
    for (let i = 0; i < bloques[0].length; i++) {
      bloques.forEach((b, j) => { if (i !== largoCorto - eccLen || j >= nCortos) final.push(b[i]); });
    }

    // Matriz
    const tam = ver * 4 + 17;
    const m = Array.from({ length: tam }, () => Array(tam).fill(false));
    const fija = Array.from({ length: tam }, () => Array(tam).fill(false));
    const fijar = (x, y, osc) => { m[y][x] = osc; fija[y][x] = true; };

    for (let i = 0; i < tam; i++) { fijar(6, i, i % 2 === 0); fijar(i, 6, i % 2 === 0); }
    const buscador = (x, y) => {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && xx < tam && yy >= 0 && yy < tam) fijar(xx, yy, dist !== 2 && dist !== 4);
        }
      }
    };
    buscador(3, 3);
    buscador(tam - 4, 3);
    buscador(3, tam - 4);

    const alin = (() => {
      if (ver === 1) return [];
      const n = Math.floor(ver / 7) + 2;
      const paso = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
      const r = [6];
      for (let pos = tam - 7; r.length < n; pos -= paso) r.splice(1, 0, pos);
      return r;
    })();
    const na = alin.length;
    for (let i = 0; i < na; i++) {
      for (let j = 0; j < na; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) fijar(alin[i] + dx, alin[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }

    const formato = (mascara) => {
      const d = (FORMATO[ecl] << 3) | mascara;
      let r = d;
      for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      const b = ((d << 10) | r) ^ 0x5412;
      const g = (i) => ((b >>> i) & 1) !== 0;
      for (let i = 0; i <= 5; i++) fijar(8, i, g(i));
      fijar(8, 7, g(6));
      fijar(8, 8, g(7));
      fijar(7, 8, g(8));
      for (let i = 9; i < 15; i++) fijar(14 - i, 8, g(i));
      for (let i = 0; i < 8; i++) fijar(tam - 1 - i, 8, g(i));
      for (let i = 8; i < 15; i++) fijar(8, tam - 15 + i, g(i));
      fijar(8, tam - 8, true);
    };
    formato(0);

    if (ver >= 7) {
      let r = ver;
      for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
      const b = (ver << 12) | r;
      for (let i = 0; i < 18; i++) {
        const c = ((b >>> i) & 1) !== 0;
        const a = tam - 11 + (i % 3);
        const bb = Math.floor(i / 3);
        fijar(a, bb, c);
        fijar(bb, a, c);
      }
    }

    let i = 0;
    for (let der = tam - 1; der >= 1; der -= 2) {
      if (der === 6) der = 5;
      for (let vert = 0; vert < tam; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = der - j;
          const arriba = ((der + 1) & 2) === 0;
          const y = arriba ? tam - 1 - vert : vert;
          if (!fija[y][x] && i < final.length * 8) {
            m[y][x] = ((final[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
      }
    }

    const enmascarar = (k) => {
      for (let y = 0; y < tam; y++) {
        for (let x = 0; x < tam; x++) {
          if (fija[y][x]) continue;
          let inv;
          switch (k) {
            case 0: inv = (x + y) % 2 === 0; break;
            case 1: inv = y % 2 === 0; break;
            case 2: inv = x % 3 === 0; break;
            case 3: inv = (x + y) % 3 === 0; break;
            case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
            case 5: inv = ((x * y) % 2) + ((x * y) % 3) === 0; break;
            case 6: inv = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
            default: inv = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
          }
          if (inv) m[y][x] = !m[y][x];
        }
      }
    };

    // Penalidad simplificada (rachas, bloques 2x2 y balance): solo sirve
    // para elegir la mascara mas pareja; cualquier mascara es valida.
    const penalidad = () => {
      let p = 0;
      let oscuros = 0;
      for (let a = 0; a < tam; a++) {
        let rf = 1;
        let rc = 1;
        for (let b = 1; b < tam; b++) {
          if (m[a][b] === m[a][b - 1]) rf++; else { if (rf >= 5) p += rf - 2; rf = 1; }
          if (m[b][a] === m[b - 1][a]) rc++; else { if (rc >= 5) p += rc - 2; rc = 1; }
        }
        if (rf >= 5) p += rf - 2;
        if (rc >= 5) p += rc - 2;
      }
      for (let y = 0; y < tam; y++) {
        for (let x = 0; x < tam; x++) {
          if (m[y][x]) oscuros++;
          if (x < tam - 1 && y < tam - 1 && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
        }
      }
      const total = tam * tam;
      p += (Math.ceil(Math.abs(oscuros * 20 - total * 10) / total) - 1) * 10;
      return p;
    };

    let mejor = 0;
    let minimo = Infinity;
    for (let k = 0; k < 8; k++) {
      enmascarar(k);
      formato(k);
      const p = penalidad();
      if (p < minimo) { minimo = p; mejor = k; }
      enmascarar(k);
    }
    enmascarar(mejor);
    formato(mejor);
    return m;
  }

  // La factura se dibuja en hoja y en ticket: el código es el mismo
  let ultimo = { texto: null, matriz: null };

  function svg(texto, { tam = 140, margen = 4 } = {}) {
    if (ultimo.texto !== texto) ultimo = { texto, matriz: codificar(texto) };
    const m = ultimo.matriz;
    const n = m.length + margen * 2;
    // Los cuadraditos pegados van en un solo rectángulo: menos para dibujar y sin rayitas entre uno y otro
    let d = '';
    m.forEach((fila, y) => {
      for (let x = 0; x < fila.length; x++) {
        if (!fila[x]) continue;
        const desde = x;
        while (fila[x + 1]) x++;
        d += `M${desde + margen},${y + margen}h${x - desde + 1}v1H${desde + margen}z`;
      }
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${tam}" height="${tam}" shape-rendering="crispEdges">` +
      `<rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }

  return { codificar, svg };
})();

function qrSvg(texto, opciones) { return QR.svg(texto, opciones); }
