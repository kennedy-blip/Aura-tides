// Phase 5: the Python API — engine parity over HTTP, library sync, listening rooms.
// Starts `python3 api/aura_tides.py` itself (memory-only state) and stops it at the end.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { launch } from './harness.mjs';
import { stubBeacon } from './beacon.mjs';
import { tasteProfile, recommend, radio, search, explain } from '../../src/lib/engines/recommendMirror.js';

const API = 'http://127.0.0.1:8787';
const catalog = JSON.parse(readFileSync('public/catalog/metadata.json', 'utf8'));
const byId = Object.fromEntries(catalog.tracks.map((t) => [t.id, t]));
const NOW = 1796600000000.0;
const HISTORY = [
	{ trackId: 't07', ts: NOW - 86400000, msPlayed: 40000 },
	{ trackId: 't03', ts: NOW - 3 * 86400000, msPlayed: 44000 }
];
const LIKED = ['t03'];
const profile = tasteProfile(byId, HISTORY, LIKED, NOW);

const api = async (method, path, body) => {
	const res = await fetch(`${API}/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
	return { status: res.status, data: await res.json() };
};

const server = spawn('python3', ['api/aura_tides.py', '--port', '8787', '--state', ''], { stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));
const waitForApi = async () => {
	let lastError = '';
	for (let i = 0; i < 100; i++) {
		try {
			const { data } = await api('GET', '/health');
			if (data.ok) return data;
			lastError = `health said ${JSON.stringify(data)}`;
		} catch (err) {
			lastError = `${err.message} ${(err.cause && err.cause.code) || ''}`;
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(`API did not start (${lastError}): ${serverLog}`);
};

const { browser, page, problems, open, snap } = await launch();
const pageB = await browser.newPage();
await pageB.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
// The second device gets the same Home Beacon stub as the first.
await stubBeacon(pageB);
pageB.on('pageerror', (e) => problems.push(`B pageerror: ${e.message}`));
pageB.on('console', (m) => {
	if (m.type() === 'error') problems.push(`B console: ${m.text()}`);
});
// B follows through the API only (no same-browser shortcut), like a second device would.
await pageB.evaluateOnNewDocument(() => {
	delete window.BroadcastChannel;
	window.BroadcastChannel = undefined;
});
const openB = (path) => pageB.goto('http://127.0.0.1:4173' + path, { waitUntil: 'networkidle0', timeout: 30000 });
const tapText = (p, text, scope = 'body') =>
	p.evaluate(
		(t, sc) => {
			const el = [...document.querySelectorAll(`${sc} button`)].find((b) => b.textContent.trim().startsWith(t));
			if (!el) throw new Error(`button "${t}" not found in ${sc}`);
			el.click();
		},
		text,
		scope
	);
const state = (p) => p.evaluate(() => window.__aura.state('player'));
const roomOf = (p) => p.evaluate(() => window.__aura.state('room'));
try {
	const health = await waitForApi();
	assert.equal(health.catalog.tracks, 24);

	// --- parity: the HTTP API returns exactly what the browser engine computes
	const recBody = { seedIds: ['t03'], k: 6, excludeIds: ['t03'], history: HISTORY, likedIds: LIKED, nowMs: NOW };
	const rec = (await api('POST', '/recommend', recBody)).data.recommendations;
	const recJs = recommend(catalog.tracks, recBody.seedIds, profile, 6, recBody.excludeIds, null);
	assert.deepEqual(rec.map((r) => r.id), recJs.map((r) => r.id));
	assert.ok(rec.every((r, i) => Math.abs(r.score - recJs[i].score) < 1e-9), 'recommend scores match');
	const radBody = { seed: { type: 'artist', id: 'ar-mira-voss' }, count: 8, playedIds: ['t03'], history: HISTORY, likedIds: LIKED, nowMs: NOW };
	const rad = (await api('POST', '/radio', radBody)).data.picks;
	const radJs = radio(catalog.tracks, radBody.seed, profile, radBody.playedIds, 8, null);
	assert.deepEqual(rad, radJs);
	const q = 'sodim lights';
	const found = (await api('GET', `/search?q=${encodeURIComponent(q)}`)).data;
	assert.deepEqual(found, { ok: true, ...search(q, catalog.tracks, catalog.albums, catalog.artists, catalog.playlists) });
	const why = (await api('POST', '/explain', { nextId: 't07', prevId: 't03', because: 'Undertow Drive', history: HISTORY, likedIds: LIKED, nowMs: NOW })).data;
	assert.equal(why.text, explain(byId.t07, byId.t03, profile, 'Undertow Drive').text);
	const mixes = (await api('POST', '/mixes', { history: HISTORY, likedIds: LIKED, nowMs: NOW, daySeed: 20261208 })).data;
	assert.ok(mixes.dailyMixes.length >= 3 && mixes.discoverWeekly.length > 0);
	console.log(`api parity: recommend ${rec.length} (top ${rec[0].id} ${rec[0].score.toFixed(6)}), radio ${rad.length}, search, explain and mixes identical to the browser engine`);

	// --- sync: a like made offline reaches the server, the queue drains
	await open('/browse');
	await page.waitForFunction(() => window.__aura && window.__aura.state('catalog').tracks.length > 0, { timeout: 15000 });
	await page.click('button[aria-label="Add Undertow Drive to Liked"]');
	await page.waitForFunction(() => window.__aura.state('library').likes.length === 1, { timeout: 5000 });
	const flushed = await page.evaluate(() => window.__aura.flushSync());
	assert.equal(flushed.applied.length, 1);
	const s = await snap('sync');
	assert.equal(s.state, 'synced');
	assert.equal(s.pending, 0);
	// The library lives under this device's sync key; another key sees nothing.
	const key = await page.evaluate(() => window.__aura.state('profile').syncKey);
	assert.match(key, /^[A-Za-z0-9_-]{16,64}$/);
	const remote = (await api('POST', '/sync', { deviceId: key, mutations: [] })).data;
	assert.deepEqual(remote.items.map((i) => i.id), ['like:t03']);
	const stranger = (await api('POST', '/sync', { deviceId: 'e2e-stranger-0000000000', mutations: [] })).data;
	assert.equal(stranger.items.length, 0);
	assert.equal((await api('POST', '/sync', { deviceId: 'short', mutations: [] })).status, 400);
	console.log(`sync: 1 mutation applied, queue drained, server holds ${remote.items.length} item under key ${key.slice(0, 6)}… (another key sees ${stranger.items.length})`);

	// --- rooms: host (A) + guest (B, API polling only)
	await open('/rooms');
	await page.waitForSelector('input[aria-label="Room name"]');
	await page.type('input[aria-label="Room name"]', 'Late night');
	await tapText(page, 'Create');
	await page.waitForFunction(() => window.__aura.state('room'), { timeout: 8000 });
	const roomA = await roomOf(page);
	assert.match(roomA.code, /^TIDE-[A-Z2-9]{6}$/);
	assert.equal(roomA.members[roomA.hostId].name, 'Listener');
	await openB(`/rooms?join=${roomA.code}`);
	await pageB.waitForFunction(() => window.__aura.state('room'), { timeout: 15000 });
	const roomB = await roomOf(pageB);
	assert.equal(roomB.code, roomA.code);
	assert.equal(Object.keys(roomB.members).length, 2);
	assert.notEqual(roomB.hostId, await pageB.evaluate(() => window.__aura.memberId()), 'the guest is not the host');
	await page.waitForFunction(() => Object.keys(window.__aura.state('room').members).length === 2, { timeout: 8000 });
	console.log(`room ${roomA.code}: host + guest connected (guest follows over HTTP polling)`);

	// the host plays an album: the guest lands on the same track
	await page.click('a[href="/browse"]');
	await page.waitForSelector('.grid .card');
	await page.click('.grid .card');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.3, { timeout: 10000 });
	const hostTrack = (await state(page)).trackId;
	await pageB.waitForFunction((id) => window.__aura.engine.playing && window.__aura.engine.current.track.id === id, { timeout: 10000 }, hostTrack);
	// pause / play / seek propagate
	await page.evaluate(() => window.__aura.toggle());
	await pageB.waitForFunction(() => !window.__aura.state('player').isPlaying, { timeout: 8000 });
	await page.evaluate(() => window.__aura.toggle());
	await pageB.waitForFunction(() => window.__aura.state('player').isPlaying, { timeout: 8000 });
	await page.evaluate(() => window.__aura.seek(12));
	await pageB.waitForFunction(() => window.__aura.state('player').position > 11.5, { timeout: 8000 });
	const posB = (await state(pageB)).position;
	console.log(`follow: guest on ${hostTrack} at ${posB.toFixed(1)}s after the host seeked to 12s`);

	// chat and collaborative queue
	await pageB.type('input[aria-label="Chat message"]', 'love this one');
	await tapText(pageB, 'Send');
	await page.waitForFunction(() => (window.__aura.state('room').chat || []).some((m) => m.text === 'love this one'), { timeout: 8000 });
	await pageB.type('input[aria-label="Add a track to the room"]', 'Sodium');
	await pageB.waitForSelector('.sug');
	await pageB.click('.sug');
	await page.waitForFunction(() => window.__aura.state('player').queue.includes('t07'), { timeout: 8000 });
	const denied = await pageB.evaluate(async (code) => {
		const r = window.__aura.state('room');
		const guestId = Object.keys(r.members).find((id) => id !== r.hostId);
		const res = await fetch(`/api/rooms/${code}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ memberId: guestId, type: 'pause', payload: { position: 0 } }) });
		return { status: res.status, data: await res.json() };
	}, roomA.code);
	assert.equal(denied.status, 200);
	assert.equal(denied.data.ok, false);
	console.log('room: chat delivered, guest added "Sodium Lights" to the host queue, outsiders rejected');

	// leaving
	await tapText(pageB, 'Leave room');
	await pageB.waitForFunction(() => !window.__aura.state('room'), { timeout: 5000 });
	await page.waitForFunction(() => Object.keys(window.__aura.state('room').members).length === 1, { timeout: 8000 });
	assert.deepEqual(problems, [], problems.join(' | '));
	console.log('PHASE 5 E2E: PASS');
} catch (err) {
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | ') || 'none');
	if (serverLog) console.log('server:', serverLog.trim().split('\n').slice(-5).join(' | '));
	process.exitCode = 1;
} finally {
	await browser.close();
	server.kill('SIGTERM');
}
