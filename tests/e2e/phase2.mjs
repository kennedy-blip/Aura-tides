// Phase 2: Now Playing UX — karaoke lyrics, share codes + QR, sleep timer.
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

const { browser, page, problems, open, snap, shot, sleep } = await launch();
try {
	await open('/');
	await page.waitForSelector('.now', { timeout: 15000 });
	await page.waitForFunction(() => window.__aura.state('player').queue.length > 0, { timeout: 10000 });
	await page.click('.play');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.3, { timeout: 10000 });

	// --- lyrics
	await page.click('button[aria-label="Lyrics"]');
	await page.waitForSelector('.lyrics .line', { timeout: 8000 });
	const before = await snap();
	await page.click('.lyrics .line');
	await page.waitForFunction((t) => window.__aura.engine.position >= t + 0.03, { timeout: 5000 }, 8.89);
	const lines = await page.$$eval('.lyrics .line', (els) => els.map((e) => ({ text: e.textContent.trim(), active: e.classList.contains('active') })));
	assert.ok(lines.length >= 5, `lines ${lines.length}`);
	assert.equal(lines[0].active, true);
	const karaoke = await page.$eval('.lyrics .line.active .w', (el) => ({ text: el.textContent.trim(), p: Number(el.style.getPropertyValue('--p')) }));
	console.log(`lyrics: ${lines.length} lines, active "${lines[0].text}", word "${karaoke.text}" progress ${karaoke.p.toFixed(2)} (seeked from ${before.position.toFixed(2)}s)`);
	assert.equal(karaoke.text, 'Undertow');
	await sleep(600);
	const karaoke2 = await page.$eval('.lyrics .line.active .w', (el) => Number(el.style.getPropertyValue('--p')));
	assert.ok(karaoke2 > karaoke.p, 'word progress advances with playback');
	await shot('phase2-lyrics');

	// --- share code + QR
	await page.click('button[aria-label="Share"]');
	await page.waitForSelector('#share-code', { timeout: 5000 });
	const code = await page.$eval('#share-code', (el) => el.value);
	assert.ok(code.startsWith('AURA-PLAYLIST://v1/'), code.slice(0, 30));
	const qrBox = await page.$eval('.qr svg', (el) => ({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, paths: el.querySelectorAll('path').length }));
	assert.ok(qrBox.w > 150 && qrBox.w <= 390 && qrBox.paths === 1, JSON.stringify(qrBox));
	await shot('phase2-share');
	// import the same code as a new playlist
	await page.type('textarea', code);
	const importBtn = await page.evaluateHandle(() => [...document.querySelectorAll('.sheet .btn')].find((b) => b.textContent.includes('Import')));
	await importBtn.click();
	await page.waitForFunction(() => window.__aura.state('library').playlists.length === 1, { timeout: 8000 });
	const lib = await snap('library');
	console.log(`share: ${code.length} chars, QR ${Math.round(qrBox.w)}px; imported playlist "${lib.playlists[0].title}" with ${lib.playlists[0].trackIds.length} tracks`);
	assert.equal(lib.playlists[0].title, 'Tide Essentials');
	assert.equal(lib.playlists[0].trackIds.length, 8);
	assert.equal(await page.$('.sheet .error'), null);
	assert.equal(await page.$('.sheet'), null, 'share sheet closes after a successful import');

	// --- sleep timer
	await page.evaluate(() => window.__aura.setSleepTimer(15));
	let s = await snap();
	assert.equal(s.sleep.mode, 'minutes');
	assert.ok(s.sleep.remaining >= 899 && s.sleep.remaining <= 900);
	await page.evaluate(() => window.__aura.setSleepTimer('track'));
	s = await snap();
	assert.equal(s.sleep.mode, 'track');
	await page.evaluate(() => window.__aura.seek(window.__aura.engine.current.buffer.duration - 1.0));
	await page.waitForFunction(() => !window.__aura.engine.playing, { timeout: 8000 });
	s = await snap();
	assert.equal(s.isPlaying, false);
	assert.equal(s.sleep.mode, 'off');
	console.log('sleep timer: stopped at the end of the track');

	if (problems.length) console.log('PROBLEMS:\n' + problems.join('\n'));
	assert.deepEqual(problems, []);
	console.log('PHASE 2 E2E: PASS');
} catch (err) {
	console.log('FAILED:', err.message);
	if (problems.length) console.log('PROBLEMS:\n' + problems.join('\n'));
	await shot('phase2-fail').catch(() => {});
	process.exitCode = 1;
} finally {
	await browser.close();
}
