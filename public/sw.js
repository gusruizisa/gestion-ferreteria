/* Service worker minimo: solo existe para que el celular pueda instalar el
 * sistema como app. No guarda nada: cada pedido va directo a la PC, asi los
 * cheques que se ven son siempre los de la base, nunca una copia vieja. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => { /* sin cache: lo resuelve la red */ });
