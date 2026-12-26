# Gestión para ferreterías y corralones

Sistema de gestión hecho a medida para **El Manantial**, un corralón familiar de Tucumán, Argentina. Reúne stock por sucursal, ventas, presupuestos, cheques, cuentas corrientes y factura electrónica (ARCA) en un solo programa que corre en una PC del local, sin instalar dependencias.

[![Pruebas](https://github.com/gusruizisa/gestion-ferreteria/actions/workflows/pruebas.yml/badge.svg)](https://github.com/gusruizisa/gestion-ferreteria/actions/workflows/pruebas.yml)
![Node.js 22.13 o superior](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.13-3c873a)
![Sin dependencias](https://img.shields.io/badge/dependencias-0-fd5a1d)

> **In English:** Inventory, sales, checks, customer credit and Argentine e-invoicing for a family-owned hardware store. Plain Node.js + SQLite, zero npm dependencies, 451 automated checks. All data in this repository is fictional.

![Panel principal con ventas del día, artículos bajo mínimo y reposición sugerida](docs/capturas/panel.png)

## El problema

La empresa llevaba más de 40 años haciendo todo a mano. Necesitaba ver en un solo lugar el stock, los cheques y el fiado. Además de desarrollar el sistema, cargué cada producto y cada cuenta corriente para ponerlo en marcha. El rubro tiene tres particularidades que marcaron el diseño:

- **La misma mercadería se compra por pallet y se vende por unidad**, y está repartida en más de un local.
- **El fiado se debe en materiales, no en pesos.** Si sube el cemento, sube la deuda.
- **La PC del mostrador es común y a veces no hay internet.** Tiene que andar igual.

## Qué hace

| Módulo | Lo importante |
|---|---|
| **Stock** | Por sucursal, con mínimos, punto de reposición y transferencias. Nunca se edita a mano: cada cambio es un movimiento con responsable y motivo. |
| **Ventas y presupuestos** | Venta rápida con lector de código de barras. Un presupuesto aceptado se convierte en venta y descuenta el stock. |
| **Cuentas corrientes** | La deuda se actualiza con el precio del día y cada pago cancela primero lo más viejo. |
| **Cheques** | Recibidos y emitidos, con calendario de lo que entra y lo que sale. |
| **Factura electrónica** | Facturas A y B y notas de crédito contra los servicios web de ARCA, con QR. |
| **Usuarios** | Tres roles, registro de actividad y cierre de sesiones a distancia. |
| **Copias** | Automáticas y cifradas, y se verifican antes de darlas por buenas. |

<table>
  <tr>
    <td width="50%"><img src="docs/capturas/venta.png" alt="Pantalla de venta con tres productos cargados"></td>
    <td width="50%"><img src="docs/capturas/cheques.png" alt="Calendario de cheques a cobrar y a pagar"></td>
  </tr>
  <tr>
    <td>Venta en el mostrador</td>
    <td>Calendario de cheques</td>
  </tr>
</table>

## Probarlo

Hace falta [Node.js](https://nodejs.org) 22.13 o superior. No hay `npm install`.

```bash
git clone https://github.com/gusruizisa/gestion-ferreteria.git
cd gestion-ferreteria
npm run seed     # carga 20 productos y clientes inventados
npm start        # abre en http://localhost:4321
```

La primera vez pide crear el usuario del dueño. Los datos quedan en la carpeta `datos/`, que git ignora.

## Pruebas

```bash
npm test
```

Son **451 comprobaciones en 11 suites**: reglas de stock, ventas, cuentas corrientes, facturación, seguridad, copias y velocidad. Cada suite levanta su propio servidor con una base vacía en una carpeta temporal. La facturación se prueba contra un ARCA simulado, sin salir a internet. Las pruebas de copias usan herramientas de Windows, que es donde corre el sistema.

## Cómo está hecho

```mermaid
flowchart LR
    M[Mostrador] -->|navegador o ventana propia| S
    D[Celulares y otras PCs] -->|HTTPS en la red local| S
    S[Servidor Node.js] --> R[Reglas de negocio]
    R --> B[(SQLite)]
    R -->|firma digital| A[ARCA]
    B --> C[Copias cifradas]
```

| Carpeta | Contenido |
|---|---|
| `src/` | Servidor, API, reglas de negocio y esquema de la base |
| `src/arca/` | Firma digital y servicios web de factura electrónica |
| `public/` | Interfaz, en HTML, CSS y JavaScript sin framework |
| `pruebas/` | Suites y simulador de ARCA |
| `ventana/` | Ventana de escritorio para Windows (C# y WebView2) |

Las decisiones técnicas, con su motivo y su costo, están en [docs/decisiones.md](docs/decisiones.md).

## Estado

Versión 0.9, **en uso** en el negocio. Lo que falta o tiene límites conocidos:

- El balance no incluye sueldos, alquiler ni impuestos: solo lo que se carga en el sistema.
- La interfaz usa manejadores en línea, así que la política de seguridad de contenido todavía permite `'unsafe-inline'`.
- Está pensado para un solo negocio con varias sucursales, no para varias empresas a la vez.

## Cómo se desarrolló

Lo dirigí yo, **Gustavo Ruiz Isa**, estudiante de Ingeniería Industrial, a partir de seis años de trabajo en el mostrador y la caja del corralón. Definí los procesos, las reglas de negocio y las prioridades, y validé cada módulo. El código se escribió con asistencia de IA (Claude Code).

Este repositorio es una copia preparada para mostrar el proyecto. **Los clientes, precios, CUIT y domicilios son inventados**, y no incluye claves, certificados ni datos del negocio.

## Relacionado

[facturador-arca-mcp](https://github.com/gusruizisa/facturador-arca-mcp): emite facturas desde un asistente de IA, con confirmación humana obligatoria.

## Licencia

El código se publica para consulta y evaluación. Ver [LICENSE](LICENSE). Los componentes de terceros conservan la suya: [docs/licencias-de-terceros.md](docs/licencias-de-terceros.md).
