// Phase 7: device integration — boot-time service worker, real-device offline boot, media
// session (lock-screen controls), wake lock and the Capacitor static config.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { launch } from './harness.mjs';

const { browser, page, problems, open, shot, sleep } = await launch();
const failedRequests = [];
page.on('requestfailed', (r) => failedRequests.push(`${new URL(r.url()).pathname} ${r.failure() ? r.failure().errorText : ''}`));
const SW_TIMEOUT = 20000;
const waitForSw = () =>
	page.evaluate(
		(timeout) =>
			Promise.race([
				navigator.serviceWorker.ready.then((reg) => {
					if (navigator.serviceWorker.controller || !reg.active) return { ok: true, scope: reg.scope, state: reg.active.state, controlled: !!navigator.serviceWorker.controller };
					return new Promise((resolve) => {
						navigator.serviceWorker.addEventListener('controllerchange', () => resolve({ ok: true, scope: reg.scope, state: 'active', controlled: true }), { once: true });
						setTimeout(() => resolve({ ok: false, reason: 'controller did not arrive', state: reg.active.state }), 4000);
					});
				}),
				new Promise((resolve) => setTimeout(() => resolve({ ok: false, reason: 'serviceWorker.ready timed out' }), timeout))
			]),
		SW_TIMEOUT
	);
try {
	// --- boot-time registration (no test-only registration here)
	await open('/');
	await page.waitForFunction(() => window.__aura && window.__aura.state('player').queue.length > 0, { timeout: 10000 });
	const sw = await waitForSw();
	assert.ok(sw.ok, `service worker registered on boot: ${JSON.stringify(sw)}`);
	assert.ok(sw.controlled, 'the page is controlled by the service worker');
	assert.equal(sw.scope, `${page.url().split('/').slice(0, 3).join('/')}/`);
	console.log(`service worker: registered on boot, scope ${sw.scope}, ${sw.state}, page controlled`);

	// --- media session metadata + action handlers
	await page.click('.play');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.4, { timeout: 10000 });
	await sleep(200);
	const meta = await page.evaluate(() => {
		const m = navigator.mediaSession.metadata;
		return { title: m.title, artist: m.artist, album: m.album, art: m.artwork.map((a) => a.sizes), state: navigator.mediaSession.playbackState, handlers: ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'].filter((a) => typeof window.__aura.mediaSession[a] === 'function') };
	});
	const np = await page.evaluate(() => {
		const p = window.__aura.state('player');
		const t = window.__aura.state('catalog').tracks.find((x) => x.id === p.trackId);
		return { title: t.title, artist: t.artist };
	});
	assert.equal(meta.title, np.title);
	assert.equal(meta.artist, np.artist);
	assert.ok(meta.art.length > 0, 'artwork is exposed to the lock screen');
	assert.equal(meta.state, 'playing');
	assert.deepEqual(meta.handlers, ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto']);
	// the handlers must drive the real player
	await page.evaluate(() => window.__aura.mediaSession.pause());
	await page.waitForFunction(() => window.__aura.state('player').isPlaying === false, { timeout: 5000 });
	await page.evaluate(() => window.__aura.mediaSession.play());
	await page.waitForFunction(() => window.__aura.engine.playing, { timeout: 5000 });
	const before = await page.evaluate(() => window.__aura.engine.current.track.id);
	await page.evaluate(() => window.__aura.mediaSession.nexttrack());
	await page.waitForFunction((id) => window.__aura.engine.current.track.id !== id, { timeout: 10000 }, before);
	await page.evaluate(() => window.__aura.mediaSession.seekto({ seekTime: 9, fastSeek: false }));
	await page.waitForFunction(() => Math.abs(window.__aura.engine.position - 9) < 1.2, { timeout: 5000 });
	const after = await page.evaluate(() => ({ pos: window.__aura.engine.position, state: navigator.mediaSession.playbackState }));
	assert.equal(after.state, 'playing');
	console.log(`media session: "${meta.title}" by ${meta.artist} (${meta.art[0]} art), 5 actions wired to the player, pause/play/next/seek verified (${after.pos.toFixed(1)}s)`);

	// --- wake lock while playing
	const wake = await page.evaluate(() => window.__aura.wakeLock());
	assert.ok(wake === null || typeof wake === 'object', `wake lock status: ${JSON.stringify(wake)}`);
	console.log(`wake lock: ${wake === null ? 'not available in this browser' : `held while playing (${wake.mode})`}`);

	// --- second visit: the worker now handles the boot-time preload, so the first track is retained
	await open('/');
	await page.waitForFunction(() => window.__aura && window.__aura.state('player').queue.length > 0, { timeout: 10000 });
	assert.ok((await waitForSw()).ok, 'worker still active after a reload');
	const media = await page.evaluate(async () => {
		const cache = await caches.open('aura-media-v1');
		return (await cache.keys()).map((r) => new URL(r.url).pathname);
	});
	const first = await page.evaluate(() => {
		const p = window.__aura.state('player');
		const t = window.__aura.state('catalog').tracks.find((x) => x.id === p.queue[0]);
		return { id: t.id, path: `/${(t.files.lossless || t.files.lossy).src}` };
	});
	assert.ok(media.includes(first.path), `media cache holds the preloaded ${first.path}: ${JSON.stringify(media)}`);
	console.log(`media cache: ${media.length} files retained, including the preloaded ${first.path}`);

	// --- cut the network at the browser level (page and worker), then reload and play
	const onlineProblems = problems.length;
	const onlineFailures = failedRequests.length;
	await page.setOfflineMode(true);
	let swTargets = 0;
	for (const target of browser.targets()) {
		if (target.type() !== 'service_worker') continue;
		const swCdp = await target.createCDPSession();
		await swCdp.send('Network.enable');
		await swCdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
		swTargets += 1;
	}
	assert.ok(swTargets > 0, 'service worker target exists');
	const nav = page.goto(page.url(), { waitUntil: 'domcontentloaded', timeout: 20000 });
	const loaded = await Promise.race([nav.then(() => true).catch(() => false), sleep(15000).then(() => false)]);
	assert.ok(loaded, 'navigation completed with the network down');
	await page.waitForFunction(() => window.__aura && window.__aura.state('player').queue.length > 0, { timeout: 15000 });
	const offline = await page.evaluate(() => ({ controlled: !!navigator.serviceWorker.controller, tracks: window.__aura.state('catalog').tracks.length, online: navigator.onLine }));
	assert.ok(offline.controlled, 'offline page is controlled by the worker');
	assert.ok(offline.tracks >= 24, `catalog hydrated offline: ${offline.tracks} tracks`);
	assert.equal(offline.online, false, 'the browser reports the network as down');
	// an uncached audio file must fail …
	const uncached = await page.evaluate(async () => {
		try {
			const res = await fetch('/catalog/audio/t24.mp3', { cache: 'no-store' });
			return `HTTP ${res.status}`;
		} catch (err) {
			return String(err);
		}
	});
	assert.match(uncached, /Failed to fetch|NetworkError|ERR_/, `uncached audio cannot be fetched offline: ${uncached}`);
	// … while the retained track plays
	await page.evaluate((id) => window.__aura.playTrack(id), first.id);
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.3, { timeout: 10000 });
	const played = await page.evaluate(() => {
		const m = window.__aura.engine.current.meta;
		return { source: m.source, tier: m.tier };
	});
	assert.equal(played.tier, 'lossless');
	await shot('phase7-offline');
	console.log(`offline boot: reload with the network down served from the shell cache (${offline.tracks} tracks); uncached audio fails (${uncached}) while the retained track plays (tier=${played.tier})`);

	// --- Capacitor configuration is present and consistent
	const cap = JSON.parse(readFileSync(new URL('../../capacitor.config.json', import.meta.url), 'utf8'));
	assert.equal(cap.webDir, 'capacitor/www');
	const svelteConfig = readFileSync(new URL('../../svelte.config.js', import.meta.url), 'utf8');
	assert.ok(svelteConfig.includes("pages: 'capacitor/www'") && svelteConfig.includes("assets: 'capacitor/www'"), 'adapter-static writes to capacitor/www');
	const apk = (process.env.AURA_APK || '').trim();
	if (apk) {
		const { statSync } = await import('node:fs');
		const size = statSync(apk).size;
		assert.ok(size > 1024 * 1024, `APK looks too small: ${size} bytes`);
		console.log(`apk: ${apk} (${(size / 1048576).toFixed(1)} MB)`);
	}
	const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
	assert.ok(pkg.devDependencies['@capacitor/cli'] && pkg.devDependencies['@capacitor/android'], 'Capacitor CLI + Android platform installed');
	assert.equal(pkg.scripts['build:capacitor'], 'BUILD_TARGET=capacitor vite build');
	console.log(`capacitor: ${cap.appId} · webDir ${cap.webDir} · Android ${cap.android ? 'configured' : 'default'} · static bundle built by \`${pkg.scripts['build:capacitor']}\``);

	// Offline, failed requests are legitimate — but only for audio that was never retained.
	const offlineFailures = failedRequests.slice(onlineFailures).map((entry) => entry.split(' ')[0]);
	for (const path of offlineFailures) assert.ok(path.startsWith('/catalog/audio/'), `precached asset failed offline: ${path}`);
	assert.ok(!offlineFailures.includes(first.path), 'the retained track did not fail');
	const offlineProblems = problems.splice(onlineProblems);
	for (const message of offlineProblems) assert.match(message, /net::ERR_FAILED/, `unexpected offline console error: ${message}`);
	assert.deepEqual(problems, [], problems.join(' | '));
	console.log('PHASE 7 E2E: PASS');
} catch (err) {
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | ') || 'none');
	console.log('failed requests:', failedRequests.join(', ') || 'none');
	console.log('player:', JSON.stringify(await page.evaluate(() => ({ error: window.__aura.state('player').error, loading: window.__aura.state('player').loading, playing: window.__aura.engine.playing, position: window.__aura.engine.position, context: window.__aura.engine.context && window.__aura.engine.context.state, sw: window.__aura.state('sync').state })).catch(() => null)));
	await shot('phase7-fail').catch(() => {});
	process.exitCode = 1;
} finally {
	await browser.close();
}
