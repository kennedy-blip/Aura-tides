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
	return { status: res.status, headers: res.headers, text: await res.text() };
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
	for (const path of ['/browse', '/search', '/library', '/dj', '/rooms']) assert.equal((await get(path)).status, 200, path);
	assert.equal((await get('/no-such-page')).status, 404);
	const data = JSON.parse((await get('/catalog/metadata.json')).text);
	assert.equal(data.tracks.length, 24);
	return '6 pages, 404 for unknown paths, static catalog';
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
		{ id: 's3', action: 'nonsense', payload: {}, ts: 1002 }
	];
	const first = await api('POST', '/sync', { deviceId: key, mutations, history: [{ id: 'h1', trackId: 't03', ts: 5, msPlayed: 1000 }] });
	assert.equal(first.status, 200);
	assert.deepEqual(first.data.applied, ['s1', 's2']);
	assert.deepEqual(first.data.items.map((i) => i.id).sort(), ['like:t03', 'playlist-smoke']);
	assert.deepEqual(first.data.history.map((h) => h.id), ['h1']);
	const again = await api('POST', '/sync', { deviceId: key, mutations: [], history: [{ id: 'h2', trackId: 't07', ts: 9, msPlayed: 2000 }] });
	assert.deepEqual(again.data.items.map((i) => i.id).sort(), ['like:t03', 'playlist-smoke']);
	assert.deepEqual(again.data.history.map((h) => h.id), ['h2', 'h1']);
	const stranger = await api('POST', '/sync', { deviceId: randomBytes(16).toString('hex'), mutations: [] });
	assert.equal(stranger.data.items.length, 0);
	assert.equal(stranger.data.history.length, 0);
	assert.equal((await api('POST', '/sync', { deviceId: 'short', mutations: [] })).status, 400);
	return `2 items + 2 history rows under ${key.slice(0, 6)}…, another key sees nothing`;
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

log(`SMOKE TEST: PASS — ${base}`);
} catch {
	log('SMOKE TEST: FAIL');
	process.exitCode = 1;
}
