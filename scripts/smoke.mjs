#!/usr/bin/env node
// AURA-TIDES · production smoke test
//
//   node scripts/smoke.mjs https://<deployment>        (or AURA_URL=https://<deployment>)
//   EXPECT_COMMIT=<sha>   wait until /api/health reports that commit (a rollout is still going)
//   EXPECT_STORAGE=supabase|memory|file
//
// Drives a deployment over HTTP the way a browser does: the static shell and its headers, the
// Python API (catalog, search and recommendations compared with the browser engine), library
// sync under a throwaway sync key, and one full listening-room session.  Exits 1 on any failure.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tasteProfile, recommend, radio, search, explain } from '../src/lib/engines/recommendMirror.js';

const base = (process.argv[2] || process.env.AURA_URL || '').replace(/\/$/, '');
if (!base) {
	console.error('usage: node scripts/smoke.mjs https://<deployment>');
	process.exit(2);
}
const wantCommit = (process.env.EXPECT_COMMIT || '').slice(0, 12);
const wantStorage = process.env.EXPECT_STORAGE || 'supabase';
// The security headers come from vercel.json, so only a real deployment has them (EXPECT_HEADERS=1 forces the check).
const wantHeaders = base.startsWith('https://') || process.env.EXPECT_HEADERS === '1';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('../public/catalog/metadata.json', import.meta.url), 'utf8'));
const byId = Object.fromEntries(catalog.tracks.map((t) => [t.id, t]));
const NOW = 1796600000000;
const HISTORY = [
	{ trackId: 't07', ts: NOW - 86400000, msPlayed: 40000 },
	{ trackId: 't03', ts: NOW - 3 * 86400000, msPlayed: 44000 }
];
const LIKED = ['t03'];
const profile = tasteProfile(byId, HISTORY, LIKED, NOW);
const started = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(5)}s] ${msg}`);
const timeout = () => AbortSignal.timeout(20000);

async function api(method, path, body) {
	const res = await fetch(`${base}/api${path}`, {
		method,
		headers: { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: timeout()
	});
	const text = await res.text();
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		data = { raw: text.slice(0, 200) };
	}
	return { status: res.status, ok: res.ok, data, headers: res.headers };
}

async function get(path, init = {}) {
	const res = await fetch(`${base}${path}`, { signal: timeout(), ...init });
	const bytes = Buffer.from(await res.arrayBuffer());
	return { status: res.status, headers: res.headers, text: bytes.toString('utf8'), bytes: bytes.length };
}

async function step(name, fn) {
	try {
		const detail = await fn();
		log(`ok   ${name}${detail ? ` — ${detail}` : ''}`);
	} catch (err) {
		log(`FAIL ${name}\n     ${String((err && err.message) || err).split('\n').join('\n     ')}`);
		throw err;
	}
}

async function waitForCommit() {
	if (!wantCommit) return null;
	const deadline = Date.now() + 15 * 60 * 1000;
	let last = 'no answer';
	while (Date.now() < deadline) {
		try {
			const { data } = await api('GET', '/health');
			if (data.ok && String(data.commit || '').startsWith(wantCommit)) return data;
			last = data.ok ? `serving ${data.commit || 'an unknown commit'}` : JSON.stringify(data);
		} catch (err) {
			last = String((err && err.message) || err);
		}
		await sleep(10000);
	}
	throw new Error(`the deployment never served commit ${wantCommit} (${last})`);
}

let health;
try {
await step('api: health', async () => {
	health = await waitForCommit();
	if (!health) health = (await api('GET', '/health')).data;
	assert.equal(health.ok, true);
	assert.equal(health.version, pkg.version);
	assert.equal(health.storage, wantStorage, `storage is ${health.storage}`);
	assert.equal(health.catalog.tracks, 24);
	return `v${health.version} · ${health.storage}${health.commit ? ` · commit ${health.commit}` : ''} · ${health.rooms} room(s)`;
});

await step('app shell and headers', async () => {
	const res = await get('/');
	assert.equal(res.status, 200);
	assert.match(res.headers.get('content-type') || '', /text\/html/);
	if (wantHeaders) {
		assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
		assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
		assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
	}
	assert.match(res.text, /<title>AURA-TIDES<\/title>/);
	assert.match(res.text, /manifest\.webmanifest/);
	const asset = res.text.match(/\/_app\/immutable\/[^"'\s]+\.js/);
	assert.ok(asset, 'the shell loads a hashed build asset');
	const js = await get(asset[0]);
	assert.equal(js.status, 200);
	assert.match(js.headers.get('cache-control') || '', /immutable/);
	const version = JSON.parse((await get('/_app/version.json')).text);
	assert.equal(version.version, pkg.version);
	return `${res.text.length} bytes of HTML, ${asset[0].split('/').pop()} immutable`;
});

await step('PWA files', async () => {
	const manifest = JSON.parse((await get('/manifest.webmanifest')).text);
	assert.equal(manifest.name, 'AURA-TIDES');
	assert.ok(manifest.icons.length >= 2);
	assert.equal((await get(manifest.icons[0].src)).status, 200);
	const sw = await get('/sw.js');
	assert.equal(sw.status, 200);
	if (wantHeaders) assert.match(sw.headers.get('cache-control') || '', /max-age=0/);
	assert.match(sw.text, /precache/i);
	return `${manifest.icons.length} icons, sw.js ${sw.text.length} bytes (not cached)`;
});

await step('routes and catalog', async () => {
	for (const path of ['/browse', '/search', '/world', '/library', '/dj', '/rooms']) assert.equal((await get(path)).status, 200, path);
	assert.equal((await get('/no-such-page')).status, 404);
	const data = JSON.parse((await get('/catalog/metadata.json')).text);
	assert.equal(data.tracks.length, 24);
	return '7 pages, 404 for unknown paths, static catalog';
});

await step('api: engine parity', async () => {
	const cat = (await api('GET', '/catalog')).data;
	assert.equal(cat.tracks.length, 24);
	assert.equal(cat.playlists.length, 4);
	const q = 'sodim lights';
	const found = (await api('GET', `/search?q=${encodeURIComponent(q)}`)).data;
	assert.deepEqual(found, { ok: true, ...search(q, catalog.tracks, catalog.albums, catalog.artists, catalog.playlists) });
	const recBody = { seedIds: ['t03'], k: 6, excludeIds: ['t03'], history: HISTORY, likedIds: LIKED, nowMs: NOW };
	const rec = (await api('POST', '/recommend', recBody)).data.recommendations;
	const recJs = recommend(catalog.tracks, recBody.seedIds, profile, 6, recBody.excludeIds, null);
	assert.deepEqual(rec.map((r) => r.id), recJs.map((r) => r.id));
	assert.ok(rec.every((r, i) => Math.abs(r.score - recJs[i].score) < 1e-9), 'recommend scores match');
	const radBody = { seed: { type: 'artist', id: 'ar-mira-voss' }, count: 8, playedIds: ['t03'], history: [], likedIds: [], nowMs: NOW };
	const rad = (await api('POST', '/radio', radBody)).data.picks;
	assert.deepEqual(rad, radio(catalog.tracks, radBody.seed, tasteProfile(byId, [], [], NOW), radBody.playedIds, 8, null));
	const mixes = (await api('POST', '/mixes', { history: HISTORY, likedIds: LIKED, nowMs: NOW, daySeed: 20261208 })).data;
	assert.ok(mixes.dailyMixes.length >= 3 && mixes.discoverWeekly.length > 0);
	const why = (await api('POST', '/explain', { nextId: 't07', prevId: 't03', because: 'Undertow Drive', history: HISTORY, likedIds: LIKED, nowMs: NOW })).data;
	assert.equal(why.text, explain(byId.t07, byId.t03, profile, 'Undertow Drive').text);
	assert.equal((await api('GET', '/nope')).status, 404);
	assert.equal((await api('POST', '/explain', { nextId: 'nope' })).status, 404);
	return `recommend ${rec.length} (top ${rec[0].id}), radio ${rad.length}, ${mixes.dailyMixes.length} daily mixes — identical to the browser engine`;
});

await step('api: library sync under a throwaway key', async () => {
	const key = randomBytes(16).toString('hex');
	const mutations = [
		{ id: 's1', action: 'like', payload: { trackId: 't03' }, ts: 1000 },
		{ id: 's2', action: 'playlist-create', payload: { id: 'playlist-smoke', title: 'Smoke', trackIds: ['t03'] }, ts: 1001 },
		{ id: 's3', action: 'nonsense', payload: {}, ts: 1002 },
		{ id: 's4', action: 'world-save', payload: { trackId: 'ov-smoke', track: { id: 'ov-smoke', title: 'Smoke test song', source: 'world', files: { lossy: { src: 'https://example.com/s.mp3', via: 'direct' } } } }, ts: 1003 }
	];
	const first = await api('POST', '/sync', { deviceId: key, mutations, history: [{ id: 'h1', trackId: 't03', ts: 5, msPlayed: 1000 }] });
	assert.equal(first.status, 200);
	assert.deepEqual(first.data.applied, ['s1', 's2', 's4']);
	assert.deepEqual(first.data.items.map((i) => i.id).sort(), ['like:t03', 'playlist-smoke', 'world:ov-smoke']);
	assert.equal(first.data.items.find((i) => i.id === 'world:ov-smoke').track.title, 'Smoke test song');
	assert.deepEqual(first.data.history.map((h) => h.id), ['h1']);
	const again = await api('POST', '/sync', { deviceId: key, mutations: [], history: [{ id: 'h2', trackId: 't07', ts: 9, msPlayed: 2000 }] });
	assert.deepEqual(again.data.items.map((i) => i.id).sort(), ['like:t03', 'playlist-smoke', 'world:ov-smoke']);
	assert.deepEqual(again.data.history.map((h) => h.id), ['h2', 'h1']);
	const stranger = await api('POST', '/sync', { deviceId: randomBytes(16).toString('hex'), mutations: [] });
	assert.equal(stranger.data.items.length, 0);
	assert.equal(stranger.data.history.length, 0);
	assert.equal((await api('POST', '/sync', { deviceId: 'short', mutations: [] })).status, 400);
	return `3 items + 2 history rows under ${key.slice(0, 6)}…, another key sees nothing`;
});

await step('api: listening room', async () => {
	const created = await api('POST', '/rooms', { name: 'Smoke test', memberId: 'host', memberName: 'Mira' });
	assert.equal(created.status, 200);
	const code = created.data.room.code;
	assert.match(code, /^TIDE-[A-Z2-9]{6}$/);
	assert.equal(created.data.room.hostId, 'host');
	const joined = await api('POST', '/rooms/join', { code: code.toLowerCase(), memberId: 'guest', memberName: 'Nyx' });
	assert.equal(joined.status, 200);
	assert.deepEqual(Object.keys(joined.data.room.members).sort(), ['guest', 'host']);
	assert.equal((await api('POST', '/rooms/join', { code: 'TIDE-0000', memberId: 'x' })).status, 404);
	const seq = joined.data.room.seq;
	const played = await api('POST', `/rooms/${code}/events`, { memberId: 'host', type: 'play', payload: { trackId: 't03', position: 8.5, queue: ['t03', 't07'] } });
	assert.equal(played.status, 200);
	assert.equal(played.data.room.state.isPlaying, true);
	const denied = await api('POST', `/rooms/${code}/events`, { memberId: 'guest', type: 'pause', payload: { position: 9 } });
	assert.equal(denied.status, 200);
	assert.equal(denied.data.ok, false);
	await api('POST', `/rooms/${code}/events`, { memberId: 'guest', type: 'chat', payload: { text: 'love this one' } });
	await api('POST', `/rooms/${code}/events`, { memberId: 'guest', type: 'queue', payload: { add: 't11' } });
	assert.equal((await api('POST', `/rooms/${code}/events`, { memberId: 'outsider', type: 'chat', payload: { text: 'hi' } })).status, 404);
	const polled = await api('GET', `/rooms/${code}?since=${seq}`);
	assert.equal(polled.status, 200);
	assert.deepEqual(polled.data.events.map((e) => e.type), ['play', 'chat', 'queue']);
	assert.deepEqual(polled.data.room.state.queue, ['t03', 't07', 't11']);
	assert.equal((await api('GET', `/rooms/${code}?since=${polled.data.room.seq}`)).data.events.length, 0);
	assert.equal((await api('GET', '/rooms/TIDE-ZZZZZZ')).status, 404);
	const left = await api('POST', `/rooms/${code}/events`, { memberId: 'host', type: 'leave', payload: {} });
	assert.equal(left.data.room.hostId, 'guest');
	await api('POST', `/rooms/${code}/events`, { memberId: 'guest', type: 'leave', payload: {} });
	return `${code}: host + guest, play/chat/queue, host-only transport, outsiders refused`;
});

await step('api: relay guards', async () => {
	const proxy = (kind, url, range) => get(`/api/proxy?kind=${kind}&url=${encodeURIComponent(url)}`, range ? { headers: { Range: range } } : {});
	assert.equal((await proxy('audio', 'http://example.com/a.mp3')).status, 400, 'plain http');
	assert.equal((await proxy('audio', 'https://user:pw@example.com/a.mp3')).status, 400, 'credentials');
	assert.equal((await proxy('audio', 'https://127.0.0.1/a.mp3')).status, 403, 'loopback');
	assert.equal((await proxy('audio', 'https://169.254.169.254/latest/meta-data')).status, 403, 'metadata service');
	assert.equal((await proxy('audio', 'https://10.0.0.5/a.mp3')).status, 403, 'private network');
	assert.equal((await proxy('json', 'https://example.com/api')).status, 403, 'JSON is relayed for ccMixter only');
	assert.equal((await proxy('video', 'https://example.com/a.mp4')).status, 400, 'unknown kind');
	assert.equal((await proxy('audio', 'https://example.com/a.mp3', 'bytes=abc')).status, 400, 'malformed range');
	assert.equal((await proxy('audio', '')).status, 400, 'no url');
	// A station logo is the one read that never fails: what cannot be read comes back as the app's tile.
	const tile = await proxy('image', 'https://10.0.0.5/logo.png');
	assert.equal(tile.status, 200, 'a logo on a private network is not fetched');
	assert.equal(tile.headers.get('x-aura-image'), 'fallback');
	assert.equal(tile.headers.get('content-type'), 'image/svg+xml');
	return 'refuses plain http, credentials, loopback, link-local, private networks, foreign JSON, bad ranges; a dead logo answers with the app tile';
});

// The APK runs on https://localhost and talks to this API cross-origin: every call is preceded
// by a CORS preflight (the client always sends `content-type: application/json`), and the app's
// own code has to be able to read Content-Range on a relayed range.
await step('api: Android app origin (https://localhost)', async () => {
	const origin = 'https://localhost';
	const preflight = async (path, header) => {
		const res = await fetch(`${base}/api${path}`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': header }, signal: timeout() });
		assert.ok(res.status === 204 || res.status === 200, `preflight for ${path} answered ${res.status}`);
		assert.equal(res.headers.get('access-control-allow-origin'), '*');
		assert.match(res.headers.get('access-control-allow-headers') || '', new RegExp(header, 'i'));
		assert.match(res.headers.get('access-control-allow-methods') || '', /GET/);
	};
	await preflight('/health', 'content-type');
	await preflight('/proxy?kind=audio&url=https%3A%2F%2Fexample.com%2Fa.mp3', 'range');
	const health = await fetch(`${base}/api/health`, { headers: { Origin: origin, 'content-type': 'application/json' }, signal: timeout() });
	assert.equal(health.status, 200);
	assert.equal(health.headers.get('access-control-allow-origin'), '*');
	// A refused read answers with the CORS header too, so the app sees the status instead of a network error.
	const refused = await fetch(`${base}/api/proxy?kind=audio&url=${encodeURIComponent('https://127.0.0.1/a.mp3')}`, { headers: { Origin: origin, Range: 'bytes=0-99' }, signal: timeout() });
	assert.equal(refused.status, 403);
	assert.equal(refused.headers.get('access-control-allow-origin'), '*');
	return 'preflight for JSON and ranged relay reads, CORS on answers and refusals';
});

// The APK runs on https://localhost and talks to this API cross-origin: every call is preceded
// by a CORS preflight (the client always sends `content-type: application/json`), and the app's
// own code has to be able to read Content-Range on a relayed range.
await step('api: Android app origin (https://localhost)', async () => {
	const origin = 'https://localhost';
	const preflight = async (path, header) => {
		const res = await fetch(`${base}/api${path}`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': header }, signal: timeout() });
		assert.ok(res.status === 204 || res.status === 200, `preflight for ${path} answered ${res.status}`);
		assert.equal(res.headers.get('access-control-allow-origin'), '*');
		assert.match(res.headers.get('access-control-allow-headers') || '', new RegExp(header, 'i'));
		assert.match(res.headers.get('access-control-allow-methods') || '', /GET/);
	};
	await preflight('/health', 'content-type');
	await preflight('/proxy?kind=audio&url=https%3A%2F%2Fexample.com%2Fa.mp3', 'range');
	const health = await fetch(`${base}/api/health`, { headers: { Origin: origin, 'content-type': 'application/json' }, signal: timeout() });
	assert.equal(health.status, 200);
	assert.equal(health.headers.get('access-control-allow-origin'), '*');
	// A refused read answers with the CORS header too, so the app sees the status instead of a network error.
	const refused = await fetch(`${base}/api/proxy?kind=audio&url=${encodeURIComponent('https://127.0.0.1/a.mp3')}`, { headers: { Origin: origin, Range: 'bytes=0-99' }, signal: timeout() });
	assert.equal(refused.status, 403);
	assert.equal(refused.headers.get('access-control-allow-origin'), '*');
	return 'preflight for JSON and ranged relay reads, CORS on answers and refusals';
});

// The relay against a third party: ccMixter's query API and one of its files.  A third party
// being down is not this deployment's failure, so that part warns instead of failing.
{
	const query = 'https://ccmixter.org/api/query?tags=lofi&limit=1&f=json';
	const res = await get(`/api/proxy?kind=json&url=${encodeURIComponent(query)}`);
	let file = null;
	try {
		const uploads = JSON.parse(res.text);
		file = uploads[0] && uploads[0].files && uploads[0].files[0] && uploads[0].files[0].download_url;
	} catch {
		/* reported below */
	}
	if (res.status !== 200 || !file) {
		log(`warn relay: ccMixter did not answer (HTTP ${res.status}) — the relay itself is covered by the guards above`);
	} else {
		const audio = await get(`/api/proxy?kind=audio&url=${encodeURIComponent(file)}`, { headers: { Range: 'bytes=0-1023' } });
		assert.equal(audio.status, 206, `ccMixter file relay answered ${audio.status}`);
		assert.match(audio.headers.get('content-type') || '', /^audio\//);
		assert.match(audio.headers.get('content-range') || '', /^bytes 0-1023\/\d+$/);
		assert.equal(audio.headers.get('access-control-allow-origin'), '*');
		assert.match(audio.headers.get('access-control-expose-headers') || '', /content-range/i, 'the app can read Content-Range cross-origin');
		assert.equal(audio.bytes, 1024);
		log(`ok   api: relay to ccMixter — query + 1 KiB of ${file.split('/').pop()}`);
	}
}

log(`SMOKE TEST: PASS — ${base}`);
} catch {
	log('SMOKE TEST: FAIL');
	process.exitCode = 1;
}
