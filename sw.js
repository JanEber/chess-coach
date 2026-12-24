// Keeps a copy of the app so it starts offline. Raise VERSION when files change.
const VERSION = 'chess-coach-6';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'css/pieces.css', 'js/app.js', 'js/chess.js', 'js/coach.js', 'js/engine.js', 'js/maia.js', 'js/analyse.js', 'js/pgn.js', 'js/pool.js', 'js/worker.js', 'js/store.js', 'js/ai.js', 'engine/stockfish.js', 'engine/stockfish.wasm', 'maia/policy.json', 'icons/icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('chess-coach-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Only this app's own files are cached; requests to chess.com and Groq go straight to the network.
// The app's code is fetched fresh when online, so an update never mixes old and new files.
// The large engine and network files come from the cache.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const large = /\/(engine|maia|icons)\//.test(url.pathname);
  e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    if (hit && large) return hit;
    try {
      const res = await fetch(e.request, large ? undefined : { cache: 'no-cache' });
      if (res.ok) c.put(e.request, res.clone());
      return res;
    } catch (err) {
      if (hit) return hit;
      throw err;
    }
  }));
});
