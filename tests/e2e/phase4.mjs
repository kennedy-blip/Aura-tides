// Phase 4: AURA-DJ — daily mixes, endless radio, steering, explainability, role gating.
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

const { browser, page, problems, open, snap, shot, sleep } = await launch();
const tapText = (text, scope = 'body') =>
	page.evaluate(
		(t, sc) => {
			const el = [...document.querySelectorAll(`${sc} button`)].find((b) => b.textContent.trim().startsWith(t));
			if (!el) throw new Error(`button "${t}" not found in ${sc}`);
			el.click();
		},
		text,
		scope
	);
const playing = (id) =>
	page.waitForFunction((wanted) => window.__aura.engine.playing && window.__aura.engine.position > 0.3 && (!wanted || window.__aura.engine.current.track.id === wanted), { timeout: 12000 }, id);
const trimQueue = () =>
	page.evaluate(() => {
		const a = window.__aura;
		const p = a.state('player');
		a.player.update((s) => ({ ...s, queue: s.queue.slice(0, s.index + 1), baseQueue: s.queue.slice(0, s.index + 1) }));
		return p.queue.length;
	});
try {
	await open('/dj');
	await page.waitForFunction(() => window.__aura && window.__aura.state('catalog').tracks.length > 0, { timeout: 15000 });
	const cards = await page.$$eval('.rail .card', (els) => els.map((e) => ({ title: e.querySelector('b').textContent, sub: e.querySelector('span').textContent })));
	assert.ok(cards.filter((c) => c.title.startsWith('Daily Mix')).length >= 3, JSON.stringify(cards));
	assert.ok(cards.some((c) => c.title === 'Discover Weekly'));
	assert.equal(await page.$$eval('.bar-row', (els) => els.length), 8);
	await shot('phase4-dj');

	// --- play a daily mix
	await page.click('.rail .card');
	await playing();
	let s = await snap();
	assert.equal(s.context.kind, 'mix');
	assert.equal(s.context.title, 'Daily Mix 1');
	console.log(`daily mixes: ${cards.filter((c) => c.title.startsWith('Daily Mix')).length} mixes + Discover Weekly; playing "${s.context.title}" (${s.queue.length} tracks, starts with ${s.trackId})`);

	// --- endless track radio
	await tapText('Track radio');
	await page.waitForFunction(() => window.__aura.state('player').context && window.__aura.state('player').context.kind === 'radio', { timeout: 8000 });
	await playing();
	s = await snap();
	const station = await snap('dj');
	assert.equal(station.auto, true);
	assert.equal(station.seed.type, 'track');
	assert.ok(s.queue.length >= 10, `radio queue ${s.queue.length}`);
	assert.equal(s.queue[0], station.seed.id);
	const artists = await page.evaluate(() => {
		const ids = window.__aura.state('player').queue;
		const map = Object.fromEntries(window.__aura.state('catalog').tracks.map((t) => [t.id, t.artist]));
		return [...new Set(ids.map((id) => map[id]))];
	});
	assert.ok(artists.length >= 4, `station spans several artists: ${artists.join(', ')}`);
	console.log(`radio: ${s.queue.length} tracks from ${artists.length} artists, seeded by "${station.seed.title}"`);

	// --- the station refills the queue when it runs dry
	const before = await trimQueue();
	const previousId = s.trackId;
	await page.evaluate(() => window.__aura.next());
	await page.waitForFunction((old) => window.__aura.engine.playing && window.__aura.engine.position > 0.3 && window.__aura.engine.current.track.id !== old, { timeout: 12000 }, previousId);
	s = await snap();
	assert.ok(s.queue.length >= 6, `refilled queue ${s.queue.length}`);
	assert.notEqual(s.trackId, station.seed.id);
	console.log(`auto-extend: queue ${before} → ${s.queue.length} after the last track, now playing ${s.trackId}`);

	// --- steering rebuilds what is coming
	const upcoming = () => page.evaluate(() => window.__aura.state('player').queue.slice(window.__aura.state('player').index + 1));
	const up0 = await upcoming();
	await tapText('Chill', '.chips');
	await page.waitForFunction(() => window.__aura.state('dj').steer === 'chill', { timeout: 5000 });
	const up1 = await upcoming();
	assert.ok(up1.length >= 6 && up1.length <= 8, `steered queue ${up1.length}`);
	assert.notDeepEqual(up1, up0);
	const meanEnergy = (ids) =>
		page.evaluate((list) => {
			const map = Object.fromEntries(window.__aura.state('catalog').tracks.map((t) => [t.id, t.features.energy]));
			return list.reduce((sum, id) => sum + map[id], 0) / list.length;
		}, ids);
	const e0 = await meanEnergy(up0);
	const e1 = await meanEnergy(up1);
	assert.ok(e1 < e0, `chill lowers the energy of the upcoming queue: ${e0.toFixed(3)} → ${e1.toFixed(3)}`);
	console.log(`steer: chill replaced ${up0.length} upcoming tracks with ${up1.length}; mean energy ${e0.toFixed(2)} → ${e1.toFixed(2)}`);

	// --- explainability from Now Playing
	await page.click('a[href="/"]');
	await page.waitForSelector('.now');
	await page.click('button[aria-label="AURA-DJ"]');
	await page.waitForSelector('.sheet .why b', { timeout: 8000 });
	const why = await page.$eval('.sheet .why', (el) => ({ headline: el.querySelector('b').textContent, reason: el.querySelector('p').textContent }));
	assert.match(why.headline, /^Up next: .+ by .+$/);
	assert.ok(why.reason.length > 12, why.reason);
	await shot('phase4-why');
	console.log(`why: "${why.headline}" — ${why.reason}`);
	const api = await page.evaluate(() => {
		const a = window.__aura;
		const cur = a.state('player').trackId;
		return a.whyNext().text === a.whyNext().text && a.state('player').queue[a.state('player').index + 1] !== cur;
	});
	assert.equal(api, true);

	// --- role gating: steering is Pro
	await page.evaluate(() => window.__aura.setRole('Standard'));
	await page.waitForFunction(() => !document.querySelector('.sheet .chips'), { timeout: 5000 });
	const denied = await page.evaluate(() => window.__aura.setSteer('energy'));
	assert.equal(denied, false);
	assert.equal((await snap('dj')).steer, 'chill');
	await tapText('Switch to Pro', '.sheet');
	await page.waitForFunction(() => document.querySelector('.sheet .chips'), { timeout: 5000 });
	await tapText('Off', '.sheet .chips');
	assert.equal((await snap('dj')).steer, null);

	// --- stop the station: the queue ends normally
	await tapText('Stop station', '.sheet');
	await page.waitForFunction(() => window.__aura.state('dj').auto === false, { timeout: 5000 });
	await page.click('button[aria-label="Close AURA-DJ"]');
	await trimQueue();
	await page.evaluate(() => window.__aura.next());
	await page.waitForFunction(() => !window.__aura.engine.playing, { timeout: 8000 });
	s = await snap();
	assert.equal(s.isPlaying, false);
	console.log('stop: with the station off the queue ends after the last track');

	// --- genre station
	await open('/dj');
	await page.waitForSelector('.rail .card');
	await tapText('House');
	await page.waitForFunction(() => window.__aura.state('player').context && window.__aura.state('player').context.title === 'Radio · House', { timeout: 8000 });
	await playing();
	s = await snap();
	const genres = await page.evaluate(() => {
		const a = window.__aura;
		const map = Object.fromEntries(a.state('catalog').tracks.map((t) => [t.id, t.genre]));
		return a.state('player').queue.map((id) => map[id]);
	});
	assert.ok(genres.filter((g) => g === 'House').length >= 2, genres.join(','));
	console.log(`genre station: ${s.queue.length} tracks, ${genres.filter((g) => g === 'House').length} of them House`);
	assert.deepEqual(problems, [], problems.join(' | '));
	console.log('PHASE 4 E2E: PASS');
} catch (err) {
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | ') || 'none');
	await shot('phase4-fail').catch(() => {});
	process.exitCode = 1;
} finally {
	await browser.close();
}
