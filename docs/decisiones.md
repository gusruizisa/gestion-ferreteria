# Decisiones técnicas

Qué se eligió, por qué y qué se resignó.

## 1. Sin dependencias externas

**Decisión.** Usar el SQLite y el servidor HTTP que ya trae Node.js, en lugar de Express y `better-sqlite3`.

**Motivo.** `better-sqlite3` es un módulo nativo. En una PC con Windows sin herramientas de compilación, la instalación puede fallar. Sin dependencias, se copia la carpeta y anda, también sin internet.

**Costo.** Hubo que escribir un servidor web mínimo (`src/http.js`) y una capa sobre SQLite (`src/sqlite.js`), y mantenerlos.

## 2. El stock no se edita: se mueve

**Decisión.** La cantidad de un producto solo cambia registrando un movimiento, con tipo, motivo, responsable, stock anterior y posterior.

**Motivo.** Cuando falta mercadería, la pregunta es cuándo y por qué. Un número editado a mano no la responde.

**Costo.** Corregir un error lleva un paso más: hay que cargar un ajuste.

## 3. La deuda se lleva en mercadería

**Decisión.** Una cuenta corriente guarda los productos que se deben. El saldo se calcula con el precio del día y cada pago cancela primero lo más viejo.

**Motivo.** Con inflación, una deuda fija en pesos pierde valor. Es la misma lógica del cuaderno de fiado, con la cuenta hecha sola.

**Costo.** El saldo cambia aunque el cliente no compre nada. Por eso el resumen impreso muestra renglón por renglón de dónde sale.

## 4. Nunca duplicar una factura

**Decisión.** Si se corta la conexión mientras se pide una autorización, la factura queda **pendiente**. Al reintentar, primero se consulta a ARCA si ese número ya fue autorizado.

**Motivo.** Una factura autorizada no se borra: solo se anula con una nota de crédito. Reintentar a ciegas puede duplicarla.

**Costo.** Hay un estado intermedio que la persona tiene que entender y resolver.

## 5. Los permisos cierran por defecto

**Decisión.** Cada ruta de la API declara el permiso que necesita. Si alguna no figura en la lista, queda disponible solo para el dueño y se avisa al arrancar.

**Motivo.** Olvidarse de anotar un permiso tiene que dejar una puerta cerrada, no abierta.

## 6. Conexión cifrada dentro del local

**Decisión.** Las otras PCs y los celulares entran por HTTPS con un certificado que genera la propia PC. La ventana de escritorio compara la huella del certificado.

**Motivo.** En el WiFi del local, las claves no tienen que viajar a la vista.

**Costo.** Desde un celular, el navegador muestra una advertencia la primera vez.

## 7. Un ARCA simulado para las pruebas

**Decisión.** Las pruebas de facturación usan un servidor propio que imita las respuestas de ARCA, incluidos cortes y rechazos.

**Motivo.** Permite probar los casos difíciles, como un corte justo después de autorizar, sin emitir nada ni depender de internet.

**Costo.** El simulador puede quedar desactualizado. Antes de salir a producción hay que validar también en el ambiente de homologación.
