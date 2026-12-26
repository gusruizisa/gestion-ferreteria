/* ============================================================
   Balance a N días.
   Mira para atrás (lo que entró y salió) y para adelante (los
   cheques que se acreditan y los que hay que cubrir).
   ============================================================ */
'use strict';

const balanceUI = { dias: Number(localStorage.getItem('manantial_balance_dias')) || 30 };
const OPCIONES_DIAS = [7, 15, 30, 60, 90];

function diaCorto(iso) {
  const [, m, d] = String(iso).split('-');
  return `${Number(d)}/${Number(m)}`;
}

function plataBreve(n) {
  const x = Math.abs(Number(n) || 0);
  const signo = n < 0 ? '-' : '';
  if (x >= 1e6) return `${signo}$ ${enTexto(x / 1e6, 0, 1)} M`;
  if (x >= 1e3) return `${signo}$ ${enTexto(x / 1e3, 0, 0)} mil`;
  return `${signo}$ ${enTexto(x, 0, 0)}`;
}

function cambiarDiasBalance(n) {
  const dias = Math.min(365, Math.max(1, Math.round(Number(n) || 30)));
  balanceUI.dias = dias;
  localStorage.setItem('manantial_balance_dias', String(dias));
  estado.animar = true;
  render();
}

/**
 * Barras de a pares por día: verde lo que entra, rojo lo que sale.
 * Sin librerías: son divs con la altura en porcentaje.
 */
function graficoBarras(serie, claveSube, claveBaja, rotulos) {
  const maximo = Math.max(1, ...serie.map((d) => Math.max(d[claveSube], d[claveBaja])));
  const hayDatos = serie.some((d) => d[claveSube] || d[claveBaja]);
  if (!hayDatos) return `<div class="grafico-vacio">Sin movimientos en este período</div>`;
  // Con muchos dias no entran todas las fechas: se rotula una cada tanto
  const cada = Math.ceil(serie.length / 10);
  return `
    <div class="grafico" style="--n:${serie.length}">
      <div class="grafico__tope">${plataBreve(maximo)}</div>
      <div class="grafico__barras">
        ${serie.map((d, i) => `
          <div class="grafico__dia${d.fecha === hoyLocal() ? ' grafico__dia--hoy' : ''}"
               title="${fechaCortaAR(d.fecha)} · ${rotulos[0]} ${plata(d[claveSube])} · ${rotulos[1]} ${plata(d[claveBaja])}">
            <div class="grafico__par">
              <span class="barra barra--sube" style="--h:${(d[claveSube] / maximo * 100).toFixed(2)}%;--i:${i}"></span>
              <span class="barra barra--baja" style="--h:${(d[claveBaja] / maximo * 100).toFixed(2)}%;--i:${i}"></span>
            </div>
            <span class="grafico__fecha">${i % cada === 0 || i === serie.length - 1 ? diaCorto(d.fecha) : ''}</span>
          </div>`).join('')}
      </div>
      <div class="grafico__leyenda">
        <span><i class="punto punto--entra"></i>${rotulos[0]}</span>
        <span><i class="punto punto--sale"></i>${rotulos[1]}</span>
      </div>
    </div>`;
}

/** "$ 10 de ventas al contado, $ 5 cobrado de cuentas y $ 3 de cheques cobrados" */
function deQueEntro(p) {
  const partes = [
    [p.entro_ventas, 'de ventas al contado'],
    [p.entro_cuentas, 'cobrado de cuentas'],
    [p.entro_cheques, 'de cheques cobrados'],
  ].filter(([n]) => n);
  if (!partes.length) return 'de ventas al contado';
  if (partes.length === 1) return partes[0][1];
  const textos = partes.map(([n, que]) => `${plataEntera(n)} ${que}`);
  return `${textos.slice(0, -1).join(', ')} y ${textos.at(-1)}`;
}

async function vistaBalance() {
  const b = await api(`/balance?dias=${balanceUI.dias}&deposito=${estado.deposito}`);
  const p = b.pasado;
  const f = b.futuro;
  const n = b.dias;
  const maxForma = Math.max(1, ...p.formas_de_pago.map((x) => x.total));
  const margen = p.vendido_con_costo > 0 ? Math.round(p.ganancia_bruta / p.vendido_con_costo * 100) : null;

  return `
    <div class="balance-barra">
      <span class="balance-barra__rotulo">Mirar</span>
      <div class="segmentos">
        ${OPCIONES_DIAS.map((d) => `<button class="${d === n ? 'activo' : ''}" onclick="cambiarDiasBalance(${d})">${d} días</button>`).join('')}
      </div>
      <label class="balance-otro">otro:
        <input type="number" min="1" max="365" value="${OPCIONES_DIAS.includes(n) ? '' : n}" placeholder="días"
               onchange="cambiarDiasBalance(this.value)">
      </label>
    </div>

    <h2 class="titulo-seccion">Los últimos ${n} días
      <small>del ${fechaCortaAR(p.desde)} a hoy</small></h2>

    <div class="kpis">
      <div class="kpi kpi--ok">
        <div class="kpi__rotulo">Entró</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(p.entro)}</div>
        <div class="kpi__nota">${deQueEntro(p)}</div>
      </div>
      <div class="kpi kpi--alerta">
        <div class="kpi__rotulo">Salió</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(p.salio)}</div>
        <div class="kpi__nota">cheques propios que se debitaron</div>
      </div>
      <div class="kpi kpi--destacado ${p.resultado >= 0 ? 'kpi--positivo' : 'kpi--negativo'}">
        <div class="kpi__rotulo">Balance</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(p.resultado)}</div>
        <div class="kpi__nota">${p.resultado >= 0 ? 'entró más de lo que salió' : 'salió más de lo que entró'}</div>
      </div>
      <div class="kpi kpi--marca">
        <div class="kpi__rotulo">Vendido</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(p.vendido)}</div>
        <div class="kpi__nota">${nf(p.ventas, 0)} venta${p.ventas === 1 ? '' : 's'}${p.fiado ? `, ${plataEntera(p.fiado)} quedaron fiados` : ''}</div>
      </div>
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>Día por día</h2></div>
      ${graficoBarras(p.por_dia, 'entro', 'salio', ['Entró', 'Salió'])}
    </div>

    <div class="dos-columnas">
      <div class="panel">
        <div class="panel__cab"><h2>Cómo entró la plata</h2></div>
        <div class="panel__cuerpo">
          ${p.formas_de_pago.length ? p.formas_de_pago.map((x, i) => `
            <div class="barra-h">
              <div class="barra-h__fila"><span>${esc(x.forma)}</span><strong>${plata(x.total)}</strong></div>
              <div class="barra-h__riel"><span style="--w:${(x.total / maxForma * 100).toFixed(1)}%;--i:${i}"></span></div>
            </div>`).join('')
            : '<p class="texto-suave">Todavía no entró plata en este período.</p>'}
          ${p.recibido_en_cheques ? `<p class="texto-suave">En este período se recibieron ${plata(p.recibido_en_cheques)} en cheques.
            Un cheque cuenta como plata que entró recién el día que se marca como cobrado.</p>` : ''}
        </div>
      </div>

      <div class="panel">
        <div class="panel__cab"><h2>Mercadería</h2></div>
        <div class="panel__cuerpo">
          <dl class="datos-lista">
            <div><dt>Ganancia bruta estimada (sin IVA)</dt>
              <dd>${plata(p.ganancia_bruta)}${margen !== null ? ` <span class="tag tag--ok">${margen}%</span>` : ''}</dd></div>
            <div><dt>Costo de lo vendido (sin IVA)</dt><dd>${plata(p.costo_vendido)}</dd></div>
            <div><dt>Compras registradas</dt><dd>${plata(p.comprado)}</dd></div>
          </dl>
          <p class="texto-suave">La ganancia es el precio de venta, sacándole el IVA, menos el <em>último costo</em> de cada producto.
            ${p.renglones_sin_costo ? `<strong>${p.renglones_sin_costo} renglón${p.renglones_sin_costo === 1 ? '' : 'es'} vendido${p.renglones_sin_costo === 1 ? '' : 's'} no tiene${p.renglones_sin_costo === 1 ? '' : 'n'} costo cargado</strong> y no entra${p.renglones_sin_costo === 1 ? '' : 'n'} en la cuenta.` : ''}
            ${p.compras_sin_costo ? `Hay ${p.compras_sin_costo} compra${p.compras_sin_costo === 1 ? '' : 's'} sin costo unitario.` : ''}</p>
        </div>
      </div>
    </div>

    <h2 class="titulo-seccion">Los próximos ${n} días
      <small>de hoy al ${fechaCortaAR(f.hasta)}</small></h2>

    ${f.peor_dia ? `<div class="aviso aviso--error"><span>Ojo: el <strong>${fechaCortaAR(f.peor_dia.fecha)}</strong> los cheques que
      hay que cubrir superan a los que entran por <strong>${plata(-f.peor_dia.acumulado)}</strong>. Esa plata tiene que estar en la cuenta.</span></div>` : ''}
    ${f.atrasado_cobrar || f.atrasado_pagar ? `<div class="aviso aviso--info"><span>Hay cheques a los que ya se les pasó la fecha y siguen pendientes
      (${f.atrasado_cobrar ? plata(f.atrasado_cobrar) + ' a cobrar' : ''}${f.atrasado_cobrar && f.atrasado_pagar ? ' y ' : ''}${f.atrasado_pagar ? plata(f.atrasado_pagar) + ' a pagar' : ''}).
      Están contados como si fueran de hoy. <a href="#" onclick="ir('cheques'); return false;">Revisarlos</a></span></div>` : ''}

    <div class="kpis">
      <div class="kpi kpi--ok">
        <div class="kpi__rotulo">Cheques que se acreditan</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(f.a_cobrar)}</div>
        <div class="kpi__nota">de clientes, en cartera o depositados</div>
      </div>
      <div class="kpi kpi--alerta">
        <div class="kpi__rotulo">Cheques a cubrir</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(f.a_pagar)}</div>
        <div class="kpi__nota">propios, entregados a proveedores</div>
      </div>
      <div class="kpi kpi--destacado ${f.neto >= 0 ? 'kpi--positivo' : 'kpi--negativo'}">
        <div class="kpi__rotulo">Diferencia</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(f.neto)}</div>
        <div class="kpi__nota">${f.neto >= 0 ? 'a favor' : 'en contra'} en ${n} días</div>
      </div>
      <button class="kpi kpi--boton kpi--atencion" onclick="ir('cuentas')">
        <div class="kpi__rotulo">Además te deben</div>
        <div class="kpi__valor kpi__valor--plata">${plataEntera(b.posicion.te_deben)}</div>
        <div class="kpi__nota">${nf(b.posicion.clientes_con_deuda, 0)} cuenta${b.posicion.clientes_con_deuda === 1 ? '' : 's'} corriente${b.posicion.clientes_con_deuda === 1 ? '' : 's'}, sin fecha de cobro</div>
      </button>
    </div>

    <div class="panel">
      <div class="panel__cab"><h2>Qué día entra y qué día sale</h2></div>
      ${graficoBarras(f.por_dia, 'entra', 'sale', ['Se acredita', 'Hay que cubrir'])}
    </div>

    ${f.cheques.length ? `<div class="panel">
      <div class="panel__cab"><h2>Los cheques de este período</h2><span class="contador">${f.cheques.length}</span></div>
      <div class="tabla-wrap"><table class="tabla">
        <thead><tr><th>Fecha</th><th>Cheque</th><th>De / para</th><th class="num">Entra</th><th class="num">Sale</th></tr></thead>
        <tbody>${f.cheques.map((ch) => `
          <tr class="${ch.atrasado ? 'fila--atrasada' : ''}">
            <td style="white-space:nowrap;min-width:0">${fechaCortaAR(ch.fecha_cobro)}${ch.atrasado ? ' <span class="tag tag--critico">pasado</span>' : ''}</td>
            <td><span class="sku">N° ${esc(ch.numero)}</span> · ${esc(ch.banco)}</td>
            <td>${esc(ch.cliente_nombre || ch.contraparte || '—')}</td>
            <td class="num" style="color:var(--verde);font-weight:700">${ch.tipo === 'recibido' ? plata(ch.importe) : ''}</td>
            <td class="num" style="color:var(--rojo);font-weight:700">${ch.tipo === 'emitido' ? plata(ch.importe) : ''}</td>
          </tr>`).join('')}
        </tbody></table></div>
    </div>` : ''}

    <p class="nota-balance">Este balance sale de lo que está cargado en el sistema: ventas, cobros de cuentas corrientes,
      compras y cheques${estado.deposito ? ' de ' + esc(nombreDeposito(estado.deposito)) : ' de todos los locales'}.
      No incluye sueldos, alquiler, impuestos ni pagos a proveedores en efectivo o por transferencia.
      Inventario valorizado hoy: <strong>${plata(b.posicion.inventario)}</strong>.</p>
  `;
}
