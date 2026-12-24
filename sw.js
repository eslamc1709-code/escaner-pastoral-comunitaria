var CACHE_NAME = 'escaner-real-v4';
// Sin './' en la lista: cache.addAll es todo-o-nada, y no todo hosting
// estático sirve un directorio como si fuera su index.html — un solo 404
// ahí tiraría abajo el cacheo completo del app shell. './index.html' ya
// cubre el mismo contenido (start_url del manifest apunta ahí también).
var ARCHIVOS = ['./index.html', './app.js', './queue.js', './pinLocal.js', './manifest.webmanifest'];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(ARCHIVOS);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (nombres) {
      return Promise.all(nombres.filter(function (n) { return n !== CACHE_NAME; }).map(function (n) { return caches.delete(n); }));
    }).then(function () { return self.clients.claim(); })
  );
});

// App shell (HTML/JS/manifest) sirve siempre desde caché, sin señal: solo
// las llamadas al Web App de Apps Script (fetch dentro de app.js) van a la
// red, y esas ya manejan su propio reintento (sincronizarCola_).
self.addEventListener('fetch', function (event) {
  event.respondWith(
    caches.match(event.request).then(function (respuesta) {
      return respuesta || fetch(event.request);
    })
  );
});
