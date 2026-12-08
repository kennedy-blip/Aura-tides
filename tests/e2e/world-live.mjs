// Live check of the worldwide sources against a deployment, in a real browser with the real
// catalogs — run it from a machine that can reach them (the "World live check" workflow).
//   node tests/e2e/world-live.mjs https://<deployment> [query]
//   E2E_MODULES=/path/to/node_modules  CHROMIUM_PATH=/path/to/chrome
//
// It searches, follows a related search, plays a full track, a podcast episode and a live
// station.  A third party being down is reported, not hidden; the run fails when fewer than two
// sources answer or no song can be played.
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

const { browser, page, problems, open, snap, shot, sleep } = await launch();
const warnings = [];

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
		return { ok: true, id: s.trackId, title: row.title, source: s.source, streaming: await page.evaluate(() => window.__aura.engine.streaming), error: s.error };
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

let exitCode = 0;
try {
	await open('/search');
	await page.waitForSelector('input[aria-label="Search"]');
	await page.type('input[aria-label="Search"]', query);
	await page.waitForFunction(() => document.querySelectorAll('.world .status').length >= 6 && !/Searching/.test(document.querySelector('.world .count').textContent), { timeout: 60000 });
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
		console.log(`song    ${song.ok ? 'plays' : 'FAILED'} — ${row.title} · ${row.source}${song.ok ? ` (${song.streaming ? 'streamed' : 'decoded'}, ${song.source})` : ` — ${song.error}`}`);
		if (song.ok) break;
	}
	assert.ok(song && song.ok, 'no song could be played');
	await page.click('a[aria-label="Open Now Playing"]');
	await page.waitForSelector('.now .aura');
	console.log(`now     ${await page.$eval('.now .aura', (el) => el.textContent.trim())}`);
	await shot('world-live-now');
	await page.goBack();
	await page.waitForSelector('.world .status');

	// --- a podcast episode from the publisher's feed
	if (await page.$('.show .head')) {
		await page.click('.show .head');
		try {
			await page.waitForFunction(() => document.querySelectorAll('.show [role="listitem"]').length > 0, { timeout: 30000 });
			const episode = await tryPlay(await rows().then((r) => r[0]));
			console.log(`podcast ${episode.ok ? 'plays' : 'FAILED'} — ${episode.title}${episode.ok ? '' : ` — ${episode.error}`}`);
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
		console.log(`radio   ${live.ok ? 'plays' : 'FAILED'} — ${station.title}${live.ok ? '' : ` — ${live.error}`}`);
		if (!live.ok) warnings.push(`radio: ${live.error}`);
	} else warnings.push('no station in the results');

	assert.deepEqual(problems, []);
	for (const w of warnings) console.log(`warn    ${w}`);
	console.log(warnings.length ? 'WORLD LIVE CHECK: PASS (with warnings)' : 'WORLD LIVE CHECK: PASS');
} catch (err) {
	exitCode = 1;
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | '));
	await shot('world-live-failed').catch(() => {});
} finally {
	await browser.close();
}
process.exit(exitCode);
