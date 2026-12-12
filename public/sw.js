// Service worker de limpieza: reemplaza al residual de Workbox de versiones anteriores.
// Se desregistra a sí mismo y recarga las pestañas para que carguen la app sin caché.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    self.registration
      .unregister()
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((clients) => clients.forEach((client) => client.navigate(client.url)))
  );
});
