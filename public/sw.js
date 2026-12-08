// AURA-TIDES service worker: app shell + catalog caching for offline playback.
// Downloads made with the download button live in IndexedDB; this cache additionally keeps
// whatever was streamed, so previously played tracks also start with the network off.
const VERSION = 'v1';
const SHELL = `aura-shell-${VERSION}`;
const MEDIA = `aura-media-${VERSION}`;
const MAX_AUDIO_ENTRIES = 40;
const PRECACHE = ['/', '/manifest.webmanifest', '/icons/aura-192.png', '/icons/aura-512.png', '/icons/aura.svg'];
// Filled in at build time by the `aura-offline-precache` plugin in vite.config.js.
const PRECACHE_ASSETS = /*__PRECACHE__*/ [];
const PRECACHE_URLS = [...new Set([...PRECACHE, ...PRECACHE_ASSETS])];

self.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(SHELL)
			.then((cache) => cache.addAll(PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' }))))
			.then(() => self.skipWaiting())
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== MEDIA).map((k) => caches.delete(k))))
			.then(() => self.clients.claim())
	);
});

async function trim(cacheName, max) {
	const cache = await caches.open(cacheName);
	const keys = await cache.keys();
	if (keys.length <= max) return;
	for (const key of keys.slice(0, keys.length - max)) await cache.delete(key);
}

/** Cache-first across one or more caches (first hit wins); a network response is stored in the first. */
async function cacheFirst(request, cacheNames) {
	for (const name of cacheNames) {
		const hit = await caches.open(name).then((cache) => cache.match(request));
		if (hit) return hit;
	}
	const response = await fetch(request);
	if (response && response.ok) {
		// Clone synchronously: once the response is handed to the page its body is locked.
		const copy = response.clone();
		const store = cacheNames[0];
		caches.open(store).then((cache) => cache.put(request, copy));
		if (/\/catalog\/audio\//.test(request.url)) trim(store, MAX_AUDIO_ENTRIES);
	}
	return response;
}

async function networkFirst(request, cacheName, fallback) {
	const cache = await caches.open(cacheName);
	try {
		const response = await fetch(request);
		if (response && response.ok) cache.put(request, response.clone());
		return response;
	} catch (err) {
		const hit = await cache.match(request);
		if (hit) return hit;
		if (fallback) {
			const shell = await cache.match(fallback);
			if (shell) return shell;
		}
		throw err;
	}
}

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	if (url.pathname.startsWith('/api/')) {
		event.respondWith(fetch(request).catch(() => new Response(JSON.stringify({ ok: false, offline: true }), { status: 503, headers: { 'content-type': 'application/json' } })));
		return;
	}
	if (request.mode === 'navigate') {
		event.respondWith(networkFirst(request, SHELL, '/'));
		return;
	}
	if (url.pathname.startsWith('/_app/') || url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
		event.respondWith(cacheFirst(request, [SHELL]));
		return;
	}
	if (url.pathname === '/catalog/metadata.json' || url.pathname === '/catalog/golden_vectors.json' || url.pathname === '/catalog/recommendation_golden.json') {
		event.respondWith(networkFirst(request, SHELL));
		return;
	}
	if (url.pathname.startsWith('/catalog/')) {
		// Streamed files live in the media cache; art and lyrics are also precached with the shell.
		event.respondWith(cacheFirst(request, [MEDIA, SHELL]));
	}
});
