// Phase 1 end-to-end check: playback, tap→audible, gapless + crossfade hand-over, Inspector.
//   E2E_MODULES=/path/to/node_modules (puppeteer-core)  CHROMIUM_PATH=/path/to/chromium  URL=http://127.0.0.1:4173/
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { stubBeacon } from './beacon.mjs';

const require = createRequire(process.env.E2E_MODULES || '/tmp/pw2/node_modules/');
const puppeteer = require('puppeteer-core');
const url = process.env.URL || 'http://127.0.0.1:4173/';

const browser = await puppeteer.launch({
	executablePath: process.env.CHROMIUM_PATH || '/tmp/chromium',
	headless: true,
	env: { ...process.env },
	args: ['--no-sandbox', '--disable-dev-shm-usage', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader']
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
// Home Beacon (the third-party script in the page): answered from a stub, never contacted.
await stubBeacon(page);
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
	if (m.type() !== 'error') return;
	// The Python API is optional (static hosting, airplane mode): its failed requests are expected.
	const url = (m.location() && m.location().url) || '';
	if (/\/api\//.test(url) && /Failed to load resource/.test(m.text())) return;
	problems.push(`console: ${m.text()}`);
});

const snap = () =>
	page.evaluate(() => {
		const a = window.__aura;
		return new Promise((resolve) => {
			let s;
			a.player.subscribe((v) => (s = v))();
			resolve({ ...s, now: performance.now() });
		});
	});

try {
	await page.goto(url, { waitUntil: 'networkidle0', timeout: 30000 });
	await page.waitForSelector('.now', { timeout: 15000 });

	const t0 = Date.now();
	await page.click('.play');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.4, { timeout: 15000 });
	const first = await snap();
	console.log(`play: track=${first.trackId} ctx=${first.contextState} sr=${await page.evaluate(() => window.__aura.engine.context.sampleRate)} tap→audible=${first.metrics.tapToAudibleMs.toFixed(1)}ms load=${first.metrics.loadMs.toFixed(1)}ms (${Date.now() - t0}ms wall)`);
	assert.ok(first.isPlaying);
	assert.ok(first.metrics.tapToAudibleMs < 300, `tap→audible ${first.metrics.tapToAudibleMs}`);

	await new Promise((r) => setTimeout(r, 1200));
	const later = await snap();
	assert.ok(later.position > first.position + 0.8, 'position advances in real time');
	assert.equal(later.duration > 40 && later.duration < 60, true);

	// Inspector: parity + live measurements
	const report = await page.evaluate(() => window.__aura.runInspector());
	const brief = (r) => JSON.stringify({ pass: r.pass, parity: [r.parity.features.ok, r.parity.features.maxDelta, r.parity.recommendation.ok, r.parity.recommendation.maxDelta], xfade: r.crossfade.mid, eq: r.eq, gapless: [r.gapless.maxError, r.gapless.gapSamples], loud: r.loudness, idb: [r.idb.p50, r.idb.p95], play: r.playback.tapToAudibleMs });
	console.log('inspector:', brief(report));
	assert.equal(report.pass, true);
	await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/phase1-now.png` : '/tmp/phase1-now.png' });

	// gapless hand-over
	await page.evaluate(() => window.__aura.setCrossfade({ mode: 'gapless' }));
	await page.evaluate(() => window.__aura.seek(window.__aura.engine.current.buffer.duration - 1.2));
	await page.waitForFunction(() => window.__aura.engine.metrics.transitions >= 1, { timeout: 8000 });
	const g = await snap();
	console.log(`gapless: now=${g.trackId} handover=${JSON.stringify(g.metrics.lastHandover)}`);
	assert.equal(g.trackId, 't07');
	assert.equal(g.metrics.lastHandover.reason, 'gapless');
	assert.equal(g.metrics.lastHandover.fadeSeconds, 0);
	assert.ok(g.metrics.lastHandover.startDriftMs < 120);

	// fixed crossfade hand-over
	await page.evaluate(() => window.__aura.setCrossfade({ mode: 'fixed', seconds: 3, beatAlign: false }));
	await page.evaluate(() => window.__aura.seek(window.__aura.engine.current.buffer.duration - 5));
	await page.waitForFunction(() => window.__aura.engine.metrics.transitions >= 2, { timeout: 10000 });
	const x = await snap();
	console.log(`crossfade: now=${x.trackId} handover=${JSON.stringify(x.metrics.lastHandover)}`);
	assert.equal(x.metrics.lastHandover.reason, 'fixed');
	assert.ok(Math.abs(x.metrics.lastHandover.fadeSeconds - 3) < 0.01, `fade ${x.metrics.lastHandover.fadeSeconds}`);
	// the lossless upgrade swapped buffers under the playing track
	const tier = await page.evaluate(() => window.__aura.engine.current.meta.tier);
	console.log(`playing tier: ${tier}`);
	assert.equal(tier, 'lossless');

	// skip + previous + pause/resume
	await page.click('button[aria-label="Next"]');
	await page.waitForFunction(() => window.__aura.engine.metrics.transitions >= 3, { timeout: 8000 });
	await page.click('.play');
	const paused = await snap();
	assert.equal(paused.isPlaying, false);
	await page.click('.play');
	await page.waitForFunction(() => window.__aura.engine.playing, { timeout: 5000 });

	// offline store + queue sheet UI
	await page.click('button[aria-label="Queue"]');
	await page.waitForSelector('.sheet');
	await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/phase1-queue.png` : '/tmp/phase1-queue.png' });
	await page.click('.sheet button[aria-label^="Close"]');

	if (problems.length) console.log('PROBLEMS:\n' + problems.join('\n'));
	assert.deepEqual(problems, []);
	console.log('PHASE 1 E2E: PASS');
} catch (err) {
	console.log('FAILED:', err.message);
	if (problems.length) console.log('PROBLEMS:\n' + problems.join('\n'));
	await page.screenshot({ path: '/tmp/phase1-fail.png' }).catch(() => {});
	process.exitCode = 1;
} finally {
	await browser.close();
}
