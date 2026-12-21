const CACHE_NAME = 'bar-app-v7';
const ASSETS = [
    './',
    './index.html',
    './style.css',
    './config.js',
    './app.js',
    './manifest.json',
    './logo.png',
    './icon-192.png',
    './icon-512.png'
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);

    // API/Auth/Realtime do Supabase: NUNCA cachear (dado online, com login).
    if (url.hostname.endsWith('.supabase.co')) return;

    // Biblioteca supabase-js (CDN): cache primeiro, para o shell abrir offline.
    if (url.hostname === 'cdn.jsdelivr.net') {
        event.respondWith(
            caches.match(event.request).then(cached =>
                cached || fetch(event.request).then(response => {
                    const copia = response.clone();
                    caches.open(CACHE_NAME).then(cache => cache.put(event.request, copia));
                    return response;
                }))
        );
        return;
    }

    if (url.origin !== self.location.origin) return;

    // Arquivos do app: rede primeiro (atualização chega), cache como reserva offline.
    event.respondWith(
        fetch(event.request)
            .then(response => {
                const copia = response.clone();
                caches.open(CACHE_NAME).then(cache => cache.put(event.request, copia));
                return response;
            })
            .catch(() => caches.match(event.request))
    );
});
