const CACHE_NAME = 'cozy-life-dashboard-shell-v10';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const scopeUrl = new URL('./', self.registration.scope);
    const indexUrl = new URL('./index.html', self.registration.scope);
    const response = await fetch(scopeUrl, { cache: 'reload' });
    if (!response.ok) throw new Error('Could not cache the dashboard shell');
    await cache.put(scopeUrl, response.clone());
    await cache.put(indexUrl, response);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(name => name.startsWith('cozy-life-dashboard-') && name !== CACHE_NAME)
        .map(name => caches.delete(name))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.includes('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const scopeUrl = new URL('./', self.registration.scope);
      const indexUrl = new URL('./index.html', self.registration.scope);
      try {
        const response = await fetch(request);
        if (response && response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(scopeUrl, response.clone());
          await cache.put(indexUrl, response.clone());
          return response;
        }
      } catch (error) {
        // Fall through to the saved dashboard shell.
      }

      const cache = await caches.open(CACHE_NAME);
      const cached =
        await cache.match(request, { ignoreSearch: true }) ||
        await cache.match(scopeUrl, { ignoreSearch: true }) ||
        await cache.match(indexUrl, { ignoreSearch: true }) ||
        await caches.match(scopeUrl, { ignoreSearch: true }) ||
        await caches.match(indexUrl, { ignoreSearch: true });

      if (cached) return cached;
      return new Response(
        'The dashboard shell is not cached yet. Open the dashboard while connected, wait for it to finish loading, then try again.',
        { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
      );
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response && response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      return new Response('', { status: 503, statusText: 'Offline' });
    }
  })());
});
