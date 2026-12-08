// Phase 3: Browse / Search / Library — discovery, offline downloads, playlists, local import.
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { launch } from './harness.mjs';

const { browser, page, problems, open, snap, shot, sleep } = await launch();
const tapText = (text, scope = 'body') =>
	page.evaluate(
		(t, sc) => {
			const el = [...document.querySelectorAll(`${sc} button`)].find((b) => b.textContent.trim() === t);
			if (!el) throw new Error(`button "${t}" not found in ${sc}`);
			el.click();
		},
		text,
		scope
	);
const tap = async (label) => {
	const selector = `button[aria-label="${label}"]`;
	assert.ok(await page.$(selector), `button "${label}" exists`);
	await page.click(selector);
};
try {
	await open('/browse');
	await page.waitForFunction(() => window.__aura && window.__aura.state('catalog').tracks.length > 0, { timeout: 15000 });
	const counts = await page.evaluate(() => ({
		rail: document.querySelectorAll('.rail .card').length,
		grid: document.querySelectorAll('.grid .card').length,
		chips: document.querySelectorAll('.chips .chip').length,
		rows: document.querySelectorAll('[role="listitem"]').length
	}));
	assert.deepEqual(counts, { rail: 4, grid: 14, chips: 34, rows: 24 });
	await shot('phase3-browse');

	// --- play an album from the grid
	await page.click('.grid .card');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.3, { timeout: 10000 });
	let s = await snap();
	assert.equal(s.context.kind, 'album');
	console.log(`browse: ${counts.rail} playlists, ${counts.grid} albums, ${counts.rows} tracks; playing album "${s.context.title}" (${s.queue.length} tracks)`);

	// --- like + download the first track
	await tap('Add Undertow Drive to Liked');
	await page.waitForFunction(() => window.__aura.state('library').likes.length === 1, { timeout: 5000 });
	await tap('Download Undertow Drive');
	await page.waitForFunction(() => window.__aura.state('library').downloads.length === 1, { timeout: 20000 });
	const dl = await snap('library');
	const catalog = await snap('catalog');
	const t03 = catalog.tracks.find((t) => t.id === 't03');
	assert.equal(dl.downloads[0].bytes, t03.files.lossless.bytes, 'downloads the FLAC file');
	assert.equal(dl.downloads[0].tier, 'lossless');
	console.log(`library: liked 1, downloaded ${dl.downloads[0].bytes} bytes (${dl.downloads[0].tier})`);

	// --- search
	await page.click('a[href="/search"]');
	await page.waitForSelector('input[aria-label="Search"]');
	await page.type('input[aria-label="Search"]', 'neon undertow');
	await page.waitForFunction(() => document.querySelectorAll('[role="listitem"]').length > 0, { timeout: 5000 });
	const first = await page.$eval('[role="listitem"] .main b', (el) => el.textContent);
	const album = await page.$eval('h2 + .result b', (el) => el.textContent);
	assert.equal(first, 'Undertow Drive');
	assert.equal(album, 'Neon Undertow');
	await shot('phase3-search');
	await page.click('button[aria-label="Clear search"]');
	await page.type('input[aria-label="Search"]', 'sodim lights');
	await page.waitForFunction(() => document.querySelector('[role="listitem"] .main b') && document.querySelector('[role="listitem"] .main b').textContent === 'Sodium Lights', { timeout: 5000 });
	await page.click('button[aria-label="Clear search"]');
	await page.type('input[aria-label="Search"]', 'tide');
	await page.waitForFunction(() => document.querySelectorAll('[role="listitem"]').length > 1, { timeout: 5000 });
	const unfiltered = await page.$$eval('[role="listitem"]', (els) => els.map((e) => e.dataset.id));
const genres = Object.fromEntries(catalog.tracks.map((t) => [t.id, t.genre]));
const genre = genres[unfiltered[0]];
await tapText(genre, '.chips');
await page.waitForFunction((g) => document.querySelector('.count').textContent.includes(` in ${g}`), { timeout: 5000 }, genre);
const filtered = await page.$$eval('[role="listitem"]', (els) => els.map((e) => e.dataset.id));
assert.ok(filtered.length > 0 && filtered.every((id) => genres[id] === genre), filtered.join(','));
assert.ok(filtered.every((id) => unfiltered.includes(id)), 'genre filter narrows the same result set');
await tapText('All genres', '.chips');
	await page.click('button[aria-label="Clear search"]');
	await page.type('input[aria-label="Search"]', 'zzzz');
	await page.waitForSelector('.empty', { timeout: 5000 });
	console.log(`search: exact + typo + genre filter (${unfiltered.length} → ${filtered.length} ${genre}) + empty state`);

	// --- library: liked + downloads
	await page.click('a[href="/library"]');
	await page.waitForFunction(() => document.querySelectorAll('[role="listitem"]').length === 1, { timeout: 5000 });
	await tapText('Downloads', '.tabs');
	await page.waitForFunction(() => document.querySelector('[role="listitem"]') && document.querySelector('[role="listitem"]').dataset.id === 't03', { timeout: 5000 });
	await shot('phase3-downloads');

	// --- playlists through the track menu
	await tap('More actions for Undertow Drive');
	await page.waitForSelector('.sheet input[aria-label="New playlist name"]');
	await page.type('.sheet input[aria-label="New playlist name"]', 'Road trip');
	await tapText('Create', '.sheet');
	await page.waitForFunction(() => window.__aura.state('library').playlists.length === 1, { timeout: 5000 });
	s = await snap('library');
	assert.deepEqual(s.playlists[0].trackIds, ['t03']);
	await tap('Close Track actions');
	await tapText('Playlists', '.tabs');
	await page.waitForFunction(() => document.querySelector('.playlist b') && document.querySelector('.playlist b').textContent === 'Road trip', { timeout: 5000 });
	await shot('phase3-playlists');

	// --- local import (analysed on the device)
	copyFileSync('public/catalog/audio/t01.mp3', '/tmp/aura-import-test.mp3');
	await tapText('Imports', '.tabs');
	const input = await page.$('input[type="file"]');
	await input.uploadFile('/tmp/aura-import-test.mp3');
	await page.waitForFunction(() => window.__aura.state('library').imports.length === 1, { timeout: 30000 });
	s = await snap('library');
	const imp = s.imports[0];
	const t01 = catalog.tracks.find((t) => t.id === 't01');
	assert.equal(imp.title, 'aura import test');
	assert.ok(Math.abs(imp.bpm - t01.bpm) < 0.01, `import bpm ${imp.bpm} vs catalog ${t01.bpm}`);
	// The catalog value is measured on the FLAC; the 128 kbps MP3 encodes ~0.44 dB quieter.
assert.ok(Math.abs(imp.lufs - t01.lufs) < 0.6, `import lufs ${imp.lufs} vs catalog ${t01.lufs}`);
	await tapText('Play latest import');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.3 && window.__aura.engine.current.track.id.startsWith('imp-'), { timeout: 10000 });
	const impMeta = await page.evaluate(() => ({ id: window.__aura.engine.current.track.id, meta: window.__aura.engine.current.meta }));
	assert.ok(impMeta.id.startsWith('imp-'));
	assert.equal(impMeta.meta.source, 'import');
	await shot('phase3-imports');
	console.log(`import: "${imp.title}" → ${imp.bpm.toFixed(2)} BPM, ${imp.lufs.toFixed(2)} LUFS (catalog t01: ${t01.bpm} BPM, ${t01.lufs} LUFS), playing from ${impMeta.meta.source}`);

	// --- persistence across a reload
	await open('/library');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 15000 });
	s = await snap('library');
	assert.equal(s.likes.length, 1);
	assert.equal(s.downloads.length, 1);
	assert.equal(s.playlists.length, 1);
	assert.equal(s.imports.length, 1);
	console.log('persistence: likes, downloads, playlists and imports survive a reload');

	// --- offline: the service-worker shell boots and the downloaded track plays from IndexedDB
	const sw = await page.evaluate(async () => {
		const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((resolve) => setTimeout(() => resolve(null), 15000))]);
		if (!reg) return { active: false, cached: 0, controller: Boolean(navigator.serviceWorker.controller) };
		const cached = await caches.open('aura-shell-v1').then((c) => c.keys());
		return { active: Boolean(reg.active), cached: cached.length, controller: Boolean(navigator.serviceWorker.controller) };
	});
	assert.ok(sw.active && sw.controller, JSON.stringify(sw));
	assert.ok(sw.cached >= 50, `precached entries: ${sw.cached}`);
	await page.setOfflineMode(true);
	for (const target of browser.targets()) {
		if (target.type() !== 'service_worker') continue;
		const cdp = await target.createCDPSession();
		await cdp.send('Network.enable');
		await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
	}
	const before = problems.length;
	await open('/library');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 15000 });
	assert.equal(await page.evaluate(() => navigator.onLine), false);
	s = await snap('library');
	assert.equal(s.likes.length, 1);
	assert.equal(s.downloads.length, 1);
	await tapText('Downloads', '.tabs');
	await page.waitForFunction(() => document.querySelector('[role="listitem"]') && document.querySelector('[role="listitem"]').dataset.id === 't03', { timeout: 5000 });
	await page.click('[role="listitem"] .main');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.3, { timeout: 10000 });
	const meta = await page.evaluate(() => window.__aura.engine.current.meta);
	assert.equal(meta.source, 'offline');
	assert.equal(meta.tier, 'lossless');
	await shot('phase3-offline');
	console.log(`offline: ${sw.cached} precached shell entries; app boots with the network down and the downloaded track plays (source=${meta.source}, tier=${meta.tier})`);
	assert.equal(problems.length, before, `offline errors: ${problems.slice(before).join(' | ')}`);
	assert.deepEqual(problems, [], problems.join(' | '));
	console.log('PHASE 3 E2E: PASS');
} catch (err) {
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | ') || 'none');
	await shot('phase3-fail').catch(() => {});
	process.exitCode = 1;
} finally {
	await browser.close();
}
