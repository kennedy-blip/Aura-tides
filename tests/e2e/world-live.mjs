// Live check of the worldwide sources against a deployment, in a real browser with the real
// catalogs — run it from a machine that can reach them (the "World live check" workflow).
//   node tests/e2e/world-live.mjs https://<deployment> [query]
//   E2E_MODULES=/path/to/node_modules  CHROMIUM_PATH=/path/to/chrome
//
// It searches, follows a related search, plays a full track, a podcast episode and a live
// station, and reports what the Home Beacon house client shows.  A third party being down is
// reported, not hidden; the run fails when fewer than two sources answer or no song can be played.
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

const base = (process.argv[2] || process.env.AURA_URL || '').replace(/\/$/, '');
const query = process.argv[3] || 'lofi';
if (!base) {
	console.error('usage: node tests/e2e/world-live.mjs https://<deployment> [query]');
	process.exit(2);
}
process.env.URL = `${base}/`;
process.env.WORLD_MODE = 'live';

const { browser, page, problems, notes, open, snap, shot } = await launch();
const warnings = [];

async function search(text) {
	await open('/search');
	await page.waitForSelector('input[aria-label="Search"]');
	await page.type('input[aria-label="Search"]', text);
	await page.waitForFunction(() => document.querySelectorAll('.world .status').length >= 6 && !/Searching/.test(document.querySelector('.world .count').textContent), { timeout: 60000 });
}

async function tryPlay(row) {
	await page.evaluate((id) => document.querySelector(`[role="listitem"][data-id="${id}"] button.main`).click(), row.id);
	try {
		await page.waitForFunction(
			() => {
				const e = window.__aura.engine;
				return e.playing && e.position > 0.5;
			},
			{ timeout: 30000 }
		);
		const s = await snap();
		const path = await page.evaluate(() => window.__aura.engine.streamPath);
		return { ok: true, id: s.trackId, title: row.title, source: row.source, how: s.source, path, error: s.error };
	} catch {
		const s = await snap();
		return { ok: false, id: row.id, title: row.title, error: s.error || 'did not start' };
	}
}

const rows = () =>
	page.$$eval('.world [role="listitem"]', (els) =>
		els.map((el) => ({
			id: el.dataset.id,
			title: el.querySelector('b').textContent.trim(),
			source: (el.querySelector('.src') || {}).textContent || '',
			download: !!el.querySelector('button[aria-label^="Download "]')
		}))
	);

const describe = (r) => `${r.ok ? 'plays' : 'FAILED'} — ${r.title} · ${r.source}${r.ok ? ` (${r.how}${r.path === 'direct' ? ', straight to the output: the host refuses CORS' : ''})` : ` — ${r.error}`}`;

let exitCode = 0;
try {
	await search(query);

	// --- the house client the page shell loads (Home Beacon): what a visitor sees of it
	const house = await page.evaluate(() => ({
		launcher: document.querySelector('.hb-launcher')?.textContent.trim() || '',
		notice: document.querySelector('.hb-notice')?.textContent.trim() || '',
		maintenance: !!document.querySelector('.hb-maintenance')
	}));
	console.log(`house   ${house.launcher ? `launcher “${house.launcher}”` : 'no launcher'}${house.notice ? `, announcement “${house.notice.slice(0, 90)}”` : ', no announcement'}${house.maintenance ? ', maintenance overlay covering the page' : ''}`);
	if (house.maintenance) warnings.push('house client: the maintenance overlay covers the page');

	const status = await page.$$eval('.world .status', (els) => els.map((e) => ({ label: e.textContent.trim(), bad: e.classList.contains('bad'), title: e.title })));
	for (const s of status) console.log(`source  ${s.label}${s.bad ? ` — ${s.title}` : ''}`);
	const answered = status.filter((s) => !s.bad && !/· 0$/.test(s.label)).length;
	const found = await rows();
	const related = await page.$$eval('.related .chip', (els) => els.map((e) => e.textContent.trim()));
	console.log(`results ${found.length} rows, ${related.length} related searches (${related.join(', ')})`);
	await shot('world-live-search');
	assert.ok(answered >= 2, `only ${answered} source(s) answered`);
	assert.ok(found.length >= 1, 'no result at all');
	assert.ok(related.length >= 1, 'no related searches');

	// --- a full track (anything that may be saved; a preview is the fallback)
	const songs = found.filter((r) => !r.id.startsWith('rb-'));
	let song = null;
	for (const row of [...songs.filter((r) => r.download), ...songs].slice(0, 4)) {
		song = await tryPlay(row);
		console.log(`song    ${describe(song)}`);
		if (song.ok) break;
	}
	assert.ok(song && song.ok, 'no song could be played');

	// --- the same track is saved for offline listening and plays with the network down
	const saved = await page.evaluate((id) => {
		const button = document.querySelector(`[role="listitem"][data-id="${id}"] button[aria-label^="Download "]`);
		if (!button) return false;
		button.click();
		return true;
	}, song.id);
	if (!saved) {
		warnings.push(`no download offered for ${song.title}`);
	} else {
		try {
			await page.waitForFunction((id) => window.__aura.state('library').downloads.some((d) => d.id === id), { timeout: 180000 }, song.id);
			const bytes = await page.evaluate((id) => window.__aura.state('library').downloads.find((d) => d.id === id).bytes, song.id);
			await page.setOfflineMode(true);
			await page.evaluate((id) => window.__aura.playTrack(id), song.id);
			await page.waitForFunction(() => { const e = window.__aura.engine; return e.playing && e.position > 0.5 && !e.streaming; }, { timeout: 30000 });
			const offline = await snap();
			await page.setOfflineMode(false);
			assert.equal(offline.source, 'offline');
			console.log(`offline plays from this device with the network down — ${(bytes / 1048576).toFixed(1)} MB saved`);
		} catch (err) {
			await page.setOfflineMode(false);
			console.log(`offline FAILED — ${err.message}`);
			warnings.push(`offline playback: ${err.message}`);
		}
	}

	// --- Now Playing shows where the track comes from
	await page.click('a[aria-label="Open Now Playing"]');
	await page.waitForSelector('.now .aura');
	console.log(`now     ${await page.$eval('.now .aura', (el) => el.textContent.trim())}`);
	await shot('world-live-now');

	// --- a related search runs the next search
	await search(query);
	const chip = await page.$$eval('.related .chip', (els) => els.map((e) => e.textContent.trim()));
	if (chip.length) {
		await page.evaluate((text) => [...document.querySelectorAll('.related .chip')].find((b) => b.textContent.trim() === text).click(), chip[0]);
		await new Promise((resolve) => setTimeout(resolve, 700)); // the worldwide search starts after a pause in typing
		await page.waitForFunction(() => !/Searching/.test(document.querySelector('.world .count').textContent), { timeout: 60000 });
		const asked = await page.$eval('input[aria-label="Search"]', (el) => el.value);
		const count = await page.$eval('.world .count', (el) => el.textContent.trim());
		const next = await page.$$eval('.world [role="listitem"] b', (els) => els.map((e) => e.textContent.trim()));
		console.log(`related “${asked}” → ${count} (${next.slice(0, 4).join(', ')})`);
	} else warnings.push('no related searches on the second search');

	// --- a podcast episode from the publisher's feed
	await search(query);
	if (await page.$('.show .head')) {
		await page.click('.show .head');
		try {
			await page.waitForFunction(() => document.querySelectorAll('.show [role="listitem"]').length > 0, { timeout: 30000 });
			const first = await page.$eval('.show [role="listitem"]', (el) => ({ id: el.dataset.id, title: el.querySelector('b').textContent.trim(), source: 'podcast episode' }));
			const episode = await tryPlay(first);
			console.log(`podcast ${describe(episode)}`);
			if (!episode.ok) warnings.push(`podcast episode: ${episode.error}`);
		} catch {
			const why = await page.$eval('.show', (el) => el.textContent.trim().slice(0, 160));
			console.log(`podcast FAILED — ${why}`);
			warnings.push(`podcast feed: ${why}`);
		}
	} else warnings.push('no podcast show in the results');

	// --- a live station
	const station = found.find((r) => r.id.startsWith('rb-'));
	if (station) {
		const live = await tryPlay(station);
		console.log(`radio   ${describe(live)}`);
		if (!live.ok) warnings.push(`radio: ${live.error}`);
	} else warnings.push('no station in the results');

	// --- the World page: open music by current, the podcast chart, stations by country
	try {
		await open('/world');
		await page.waitForFunction(() => document.querySelectorAll('.world [role="listitem"]').length > 0, { timeout: 60000 });
		const heading = await page.$eval('.world h2', (el) => el.textContent.trim());
		const music = await page.$$eval('.world [role="listitem"] .src', (els) => els.map((e) => e.textContent.trim()));
		console.log(`world   ${heading}: ${music.length} tracks (${[...new Set(music.map((label) => label.split(' · ')[0]))].join(', ')})`);
		await page.evaluate(() => [...document.querySelectorAll('button[role="tab"]')].find((b) => /Podcasts/.test(b.textContent)).click());
		await page.waitForFunction(() => document.querySelectorAll('.show').length > 0, { timeout: 60000 });
		const shows = await page.$$eval('.show .head b', (els) => els.map((e) => e.textContent.trim()));
		console.log(`world   podcast chart: ${shows.length} shows (${shows.slice(0, 3).join(', ')})`);
		await page.evaluate(() => [...document.querySelectorAll('button[role="tab"]')].find((b) => /Radio/.test(b.textContent)).click());
		await page.waitForFunction(() => document.querySelectorAll('[role="listitem"][data-id^="rb-"]').length > 0, { timeout: 60000 });
		const stations = await page.$$eval('[role="listitem"][data-id^="rb-"] b', (els) => els.map((e) => e.textContent.trim()));
		console.log(`world   radio: ${stations.length} stations (${stations.slice(0, 3).join(', ')})`);
	} catch (err) {
		console.log(`world   FAILED — ${err.message}`);
		warnings.push(`World page: ${err.message}`);
	}

	for (const n of notes) {
		console.log(`note    ${n}`);
		if (n.startsWith('house client:')) warnings.push(n);
	}
	assert.deepEqual(problems, []);
	for (const w of warnings) console.log(`warn    ${w}`);
	console.log(warnings.length ? 'WORLD LIVE CHECK: PASS (with warnings)' : 'WORLD LIVE CHECK: PASS');
} catch (err) {
	exitCode = 1;
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | '));
	console.log('notes:', notes.join(' | '));
	await shot('world-live-failed').catch(() => {});
} finally {
	await browser.close();
}
process.exit(exitCode);
