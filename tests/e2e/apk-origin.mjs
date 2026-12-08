// The APK's web bundle, run the way the Android WebView runs it: from an origin of its own
// (https://localhost in the app; a throwaway static server here), with `window.Capacitor`
// present and the Python API on another origin — so every API call and every relayed byte
// range is a cross-origin read, exactly as on a phone.  No third party is contacted: the
// worldwide catalog is a fixture and the relayed file comes from a loopback server.
//
//   node tests/e2e/apk-origin.mjs
//   E2E_MODULES=/path/to/node_modules  CHROMIUM_PATH=/path/to/chromium  SHOT_DIR=/tmp
//
// The script builds capacitor/www itself with VITE_API_BASE pointing at its own API instance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, statSync, createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';
import { launch } from './harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
	new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});

// ------------------------------------------------------------------ fixture audio (no CORS headers)
const small = readFileSync(join(root, 'public/catalog/audio/t09.mp3'));
const big = Buffer.concat(Array.from({ length: 12 }, () => small)); // 8.4 MB: five relay chunks
const SMALL_SECONDS = 44.036;
const BIG_SECONDS = Math.round(SMALL_SECONDS * 12 * 100) / 100;
const upstream = createServer((req, res) => {
	const body = { '/audio/big.mp3': big }[req.url.split('?')[0]];
	if (!body) {
		res.writeHead(404, { 'content-type': 'text/plain' });
		res.end('missing');
		return;
	}
	const head = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes' };
	const range = req.headers.range;
	if (!range) {
		res.writeHead(200, { ...head, 'content-length': body.length });
		res.end(body);
		return;
	}
	const m = /bytes=(\d+)-(\d*)/.exec(range);
	const start = Number(m[1]);
	const end = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
	const part = body.subarray(start, end + 1);
	res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': part.length });
	res.end(part);
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const up = (path) => `http://127.0.0.1:${upstream.address().port}${path}`;

// ------------------------------------------------------------------ the API on its own origin
const apiPort = await freePort();
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const health = async () => {
	try {
		return (await fetch(`${apiOrigin}/api/health`)).ok;
	} catch {
		return false;
	}
};
const api = spawn('python3', ['api/aura_tides.py', '--port', String(apiPort), '--state', ''], { cwd: root, env: { ...process.env, AURA_PROXY_ALLOW_LOOPBACK: '1' }, stdio: 'ignore' });
for (let i = 0; i < 60 && !(await health()); i++) await sleep(250);
if (!(await health())) throw new Error('the API did not start');

// ------------------------------------------------------------------ the APK bundle
const build = spawnSync('npm', ['run', 'build:capacitor'], { cwd: root, env: { ...process.env, VITE_API_BASE: apiOrigin }, stdio: 'inherit' });
if (build.status !== 0) throw new Error('the Capacitor bundle did not build');
const www = join(root, 'capacitor/www');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.lrc': 'text/plain' };
const app = createServer((req, res) => {
	let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
	if (path.endsWith('/')) path += 'index.html';
	let file = normalize(join(www, path));
	if (!file.startsWith(www)) {
		res.writeHead(403).end();
		return;
	}
	try {
		if (statSync(file).isDirectory()) file = join(file, 'index.html');
	} catch {
		try {
			file = `${file}.html`; // /search → search.html, like the Capacitor local server
			statSync(file);
		} catch {
			res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
			return;
		}
	}
	const size = statSync(file).size;
	const type = TYPES[extname(file)] || 'application/octet-stream';
	const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
	if (!range) {
		res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' });
		createReadStream(file).pipe(res);
		return;
	}
	const start = Number(range[1]);
	const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
	res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
	createReadStream(file, { start, end }).pipe(res);
});
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
process.env.URL = `http://127.0.0.1:${app.address().port}/`;

// ------------------------------------------------------------------ catalog fixture
const TRACK = {
	id: '8602ee05-e218-4056-b694-fb25a51548f7',
	title: '6 - Afrobeat 80 dance version',
	foreign_landing_url: 'https://www.jamendo.com/track/1542666',
	url: up('/audio/big.mp3'), // relayed like every Jamendo file
	creator: 'LELE RAMBELLI',
	license: 'by',
	license_version: '3.0',
	license_url: 'https://creativecommons.org/licenses/by/3.0/',
	provider: 'jamendo',
	source: 'jamendo',
	category: 'music',
	genres: ['african', 'dance'],
	filetype: 'mp32',
	tags: [{ name: 'groovepop' }],
	attribution: '"6 - Afrobeat 80 dance version" by LELE RAMBELLI is licensed under CC BY 3.0.',
	audio_set: { title: 'Poor People in the World - Lele Rambelli' },
	duration: BIG_SECONDS * 1000,
	thumbnail: 'https://api.openverse.org/v1/audio/8602ee05-e218-4056-b694-fb25a51548f7/thumb/'
};
const ID = 'ov-8602ee05-e218-4056-b694-fb25a51548f7';
const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

const { browser, page, problems, notes, open, snap, serve, shot } = await launch();
let relayed = 0;
page.on('request', (req) => {
	if (req.url().startsWith(`${apiOrigin}/api/proxy?kind=audio`)) relayed += 1;
});
// What the native bridge injects, and a count of service-worker registrations (there must be none).
await page.evaluateOnNewDocument(() => {
	window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} };
	window.__swAttempts = 0;
	if (navigator.serviceWorker) {
		const register = navigator.serviceWorker.register.bind(navigator.serviceWorker);
		navigator.serviceWorker.register = (...args) => {
			window.__swAttempts += 1;
			return register(...args);
		};
	}
});
serve((req) => {
	const u = new URL(req.url());
	if (u.hostname === 'api.openverse.org') {
		if (u.pathname.endsWith('/thumb/')) return { status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') };
		return json({ result_count: 1, page_count: 1, results: [TRACK] });
	}
	if (req.url().includes('/api/proxy')) return 'pass'; // audio: the real relay reads the loopback fixture
	return null;
});

const store = (name) =>
	page.evaluate((n) => {
		let value;
		window.__aura[n].subscribe((v) => (value = v))();
		return value;
	}, name);
const playing = (id, streaming, timeout = 30000) =>
	page.waitForFunction(
		(trackId, stream) => {
			const e = window.__aura.engine;
			return e.playing && e.position > 0.5 && e.streaming === stream && e.current.track.id === trackId;
		},
		{ timeout },
		id,
		streaming
	);
const tap = async (label) => {
	const selector = `button[aria-label="${label}"]`;
	assert.ok(await page.$(selector), `button "${label}" exists`);
	await page.click(selector);
};

let exitCode = 0;
try {
	// --- the app boots from its own origin and finds the API on another one
	await open('/search');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 20000 });
	assert.equal((await store('settings')).apiBase, apiOrigin, 'the APK bundle carries its API base');
	await page.waitForFunction(
		() => {
			let online;
			window.__aura.apiOnline.subscribe((v) => (online = v))();
			return online === true;
		},
		{ timeout: 15000 }
	);
	assert.equal(await page.evaluate(() => window.__swAttempts), 0, 'no service worker is registered inside the app');
	assert.equal((await store('sync')).state !== 'offline', true, 'the library sync talks to the API');
	console.log(`boot: assets from ${process.env.URL} · API on ${apiOrigin} (cross-origin, preflighted) · no service worker`);

	// --- Android's back button: an open sheet closes first, then the page history
	assert.equal(await page.evaluate(() => window.__auraBack()), false, 'nothing open: the page goes back');
	await page.evaluate(() => window.__aura.openSheet('settings'));
	await page.waitForSelector('.sheet');
	assert.equal(await page.evaluate(() => window.__auraBack()), true, 'a sheet was open: it closes');
	await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 5000 });
	console.log('back: an open sheet closes before the page goes back');

	// --- a worldwide track: searched, streamed and downloaded through the cross-origin relay
	await page.type('input[aria-label="Search"]', 'lofi');
	await page.waitForFunction(() => document.querySelectorAll('.world [role="listitem"]').length >= 1, { timeout: 20000 });
	const row = await page.$eval(`[role="listitem"][data-id="${ID}"] .src`, (el) => el.textContent.trim());
	assert.equal(row, 'Openverse · Jamendo · CC BY 3.0');
	await page.evaluate((id) => document.querySelector(`[role="listitem"][data-id="${id}"] button.main`).click(), ID);
	await playing(ID, true);
	let s = await snap();
	assert.equal(s.source, 'stream');
	assert.equal(s.duration, BIG_SECONDS);
	assert.equal(s.error, null);
	await tap('Download 6 - Afrobeat 80 dance version');
	await page.waitForFunction((id) => window.__aura.state('library').downloads.some((d) => d.id === id), { timeout: 60000 }, ID);
	const saved = (await snap('library')).downloads.find((d) => d.id === ID);
	assert.equal(saved.bytes, big.length, 'every relayed range was stitched back together');
	const chunks = Math.ceil(big.length / (2 * 1024 * 1024));
	assert.ok(relayed >= chunks + 1, `relay reads: ${relayed} (the stream and ${chunks} download ranges)`);
	console.log(`relay: streamed and downloaded ${(big.length / 1048576).toFixed(1)} MB through ${apiOrigin}/api/proxy in ${chunks} cross-origin ranges`);

	// --- the downloaded copy plays with the network down
	await page.setOfflineMode(true);
	const started = await page.evaluate((id) => window.__aura.playTrack(id), ID);
	assert.equal(started, true);
	await playing(ID, false);
	s = await snap();
	assert.equal(s.source, 'offline');
	await page.setOfflineMode(false);
	console.log('offline: the downloaded track plays from this device');

	// --- the library reaches the API (a cross-origin POST with a JSON body)
	await page.evaluate(() => window.__aura.flushSync());
	const sync = await snap('sync');
	assert.equal(sync.state, 'synced', JSON.stringify(sync));
	await shot('apk-origin');
	assert.deepEqual(problems, []);
	console.log('APK ORIGIN E2E: PASS');
} catch (err) {
	exitCode = 1;
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | '));
	console.log('notes:', notes.join(' | '));
	await shot('apk-origin-failed').catch(() => {});
} finally {
	await browser.close();
	api.kill();
	upstream.close();
	app.close();
}
process.exit(exitCode);
