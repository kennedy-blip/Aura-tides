// Phase 6: visuals — the audio-reactive backdrop follows the analyser, presets, reduced motion.
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

const { browser, page, problems, open, snap, shot, sleep } = await launch();
const checksum = () =>
	page.evaluate(() => {
		const c = document.querySelector('canvas.viz');
		if (!c) return null;
		const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
		let sum = 0;
		let count = 0;
		for (let i = 3; i < d.length; i += 4) {
			if (d[i]) {
				count += 1;
				sum = (sum + d[i] * ((i >> 2) % 251)) >>> 0;
			}
		}
		return { count, sum, w: c.width, h: c.height };
	});
const tapSetting = (label, text) =>
	page.evaluate(
		(l, t) => {
			const row = [...document.querySelectorAll('.sheet .row')].find((r) => r.textContent.includes(l));
			if (!row) throw new Error(`settings row "${l}" not found`);
			const b = [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === t);
			if (!b) throw new Error(`button "${t}" not found in row "${l}"`);
			b.click();
		},
		label,
		text
	);
const openSettings = async () => {
	await page.click('button[aria-label="Settings"]');
	await page.waitForSelector('.sheet .row');
};
const closeSettings = () => page.click('button[aria-label="Close Settings"]');
try {
	await open('/');
	await page.waitForSelector('.now');
	await page.waitForFunction(() => window.__aura.state('player').queue.length > 0, { timeout: 10000 });
	const idle = await checksum();
	assert.ok(idle && idle.count > 2000, `idle backdrop is drawn: ${JSON.stringify(idle)}`);

	await page.click('.play');
	await page.waitForFunction(() => window.__aura.engine.playing && window.__aura.engine.position > 0.6, { timeout: 10000 });
	const peak = await page.evaluate(() => {
		const an = window.__aura.engine.analyser;
		const bins = new Uint8Array(an.frequencyBinCount);
		an.getByteFrequencyData(bins);
		let max = 0;
		for (const v of bins) if (v > max) max = v;
		return { max, fft: an.fftSize, sr: an.context.sampleRate };
	});
	assert.ok(peak.max > 20, `analyser sees the music: ${JSON.stringify(peak)}`);
	const a = await checksum();
	await sleep(350);
	const b = await checksum();
	assert.notEqual(a.sum, b.sum, 'backdrop animates while playing');
	await shot('phase6-tide');
	console.log(`tide: analyser peak ${peak.max}/255 at ${peak.sr} Hz, ${a.count} lit pixels of ${a.w}×${a.h}, frame checksum ${a.sum} → ${b.sum}`);

	// --- presets
	await openSettings();
	await tapSetting('Preset', 'Bars');
	await page.waitForFunction(() => window.__aura.state('settings').visualizerPreset === 'bars', { timeout: 5000 });
	await closeSettings();
	await sleep(250);
	const barsA = await checksum();
	await sleep(350);
	const barsB = await checksum();
	assert.notEqual(barsA.sum, barsB.sum, 'bars preset animates');
	await shot('phase6-bars');
	await openSettings();
	await tapSetting('Preset', 'Orb');
	await page.waitForFunction(() => window.__aura.state('settings').visualizerPreset === 'orb', { timeout: 5000 });
	await closeSettings();
	await sleep(300);
	await shot('phase6-orb');
	const orb = await checksum();
	assert.ok(orb.count > 1000, `orb preset draws: ${JSON.stringify(orb)}`);
	console.log(`presets: bars (${barsA.count} lit px), orb (${orb.count} lit px)`);

	// --- reduced motion: one still frame
	await openSettings();
	await tapSetting('Reduce motion', 'Off');
	await page.waitForFunction(() => window.__aura.state('settings').reducedMotion === true, { timeout: 5000 });
	await closeSettings();
	await sleep(200);
	const stillA = await checksum();
	await sleep(400);
	const stillB = await checksum();
	assert.deepEqual(stillA, stillB, 'reduced motion holds the frame instead of animating it');
	await openSettings();
	await tapSetting('Reduce motion', 'On');
	await page.waitForFunction(() => window.__aura.state('settings').reducedMotion === false, { timeout: 5000 });

	// --- custom colour is Pro; turning the backdrop off removes the canvas
	await page.evaluate(() => window.__aura.setRole('Standard'));
	await page.waitForFunction(() => !document.querySelector('.sheet input[aria-label="Visualizer colour"]'), { timeout: 5000 });
	assert.equal(await page.$('.sheet input[aria-label="Visualizer colour"]'), null);
	assert.ok(await page.$('.sheet .row button'), 'a Pro upgrade button replaces the colour picker');
	await tapSetting('Audio-reactive backdrop', 'On');
	await page.waitForFunction(() => window.__aura.state('settings').visualizer === false, { timeout: 5000 });
	await closeSettings();
	await page.waitForFunction(() => !document.querySelector('canvas.viz'), { timeout: 5000 });
	assert.equal(await checksum(), null);
	await openSettings();
	await tapSetting('Audio-reactive backdrop', 'Off');
	await page.waitForFunction(() => document.querySelector('canvas.viz'), { timeout: 5000 });
	await closeSettings();
	const s = await snap('settings');
	assert.equal(s.visualizerPreset, 'orb');
	console.log('reduced motion, Pro colour gate and on/off verified');
	assert.deepEqual(problems, [], problems.join(' | '));
	console.log('PHASE 6 E2E: PASS');
} catch (err) {
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | ') || 'none');
	await shot('phase6-fail').catch(() => {});
	process.exitCode = 1;
} finally {
	await browser.close();
}
