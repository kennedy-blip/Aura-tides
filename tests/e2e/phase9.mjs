// Phase 9: the premium features — full-length sources (Heritage, "find a full-length version"),
// background downloads through the native bridge, the media notification, offline mode and the
// offline library.  The Android plugins (TideDownloads, TideMedia, TideHaptics) are answered by
// an in-page stand-in that behaves like the real service (jobs kept across reloads, files read
// back in base64 chunks, events), so the page's side of the contract is exercised for real.
// The third-party catalogs are answered from fixtures; nothing outside this run is contacted.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { launch } from './harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const small = readFileSync(join(root, 'public/catalog/audio/t09.mp3'));
const SMALL_SECONDS = 44.036;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// ------------------------------------------------------------------ catalog fixtures
const HERITAGE_DOC = { identifier: 'MamieSmithHerJazzHounds', title: 'Crazy Blues', creator: 'Mamie Smith & Her Jazz Hounds', date: '1920-01-01T00:00:00Z', downloads: 57299, subject: ['Blues'] };
const HERITAGE_META = {
	metadata: { identifier: 'MamieSmithHerJazzHounds', title: 'Crazy Blues', creator: 'Mamie Smith & Her Jazz Hounds', date: '1920-00-00 00:00:00', collection: ['78rpm'], subject: ['Blues', 'Acoustic Era'] },
	files: [{ name: 'MamieSmithHerJazzHounds-CrazyBlues.mp3', source: 'original', format: 'VBR MP3', creator: 'Mamie Smith & Her Jazz Hounds', album: 'Okeh-4169', title: 'Crazy Blues (1920)', length: '03:30', size: String(small.length), track: '1/1' }],
	d1: 'dn801204.us.archive.org',
	dir: '/0/items/MamieSmithHerJazzHounds'
};
const OPENVERSE = {
	id: 'ov-full-1',
	title: 'Crazy Blues (1920 Recording)',
	foreign_landing_url: 'https://www.jamendo.com/track/1',
	url: 'https://cdn.example/ov-full.mp3',
	creator: 'Mamie Smith & Her Jazz Hounds',
	license: 'by',
	license_version: '3.0',
	license_url: 'https://creativecommons.org/licenses/by/3.0/',
	source: 'freesound',
	category: 'music',
	genres: ['blues'],
	filetype: 'mp3',
	tags: [],
	duration: SMALL_SECONDS * 1000,
	filesize: small.length,
	thumbnail: 'https://api.openverse.org/v1/audio/ov-full-1/thumb/'
};
const UNRELATED = { ...OPENVERSE, id: 'ov-other-1', title: 'Sunny Side Up', url: 'https://cdn.example/ov-other.mp3' };
const ITUNES_SONG = {
	trackId: 1440857781,
	artistName: 'Mamie Smith & Her Jazz Hounds',
	collectionName: 'Crazy Blues (Remastered)',
	trackName: 'Crazy Blues',
	previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview/crazy.m4a',
	artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/crazy.jpg/100x100bb.jpg',
	releaseDate: '1995-07-10T07:00:00Z',
	trackExplicitness: 'notExplicit',
	trackTimeMillis: 210000,
	primaryGenreName: 'Blues',
	trackViewUrl: 'https://music.apple.com/us/album/crazy-blues/1440857781'
};

const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
const png = () => ({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PNG });
const ranged = (req, buffer) => {
	const range = req.headers().range;
	const head = { 'access-control-allow-origin': '*', 'accept-ranges': 'bytes' };
	if (!range) return { status: 200, contentType: 'audio/mpeg', headers: { ...head, 'content-length': String(buffer.length) }, body: buffer };
	const m = /bytes=(\d+)-(\d*)/.exec(range);
	const start = Number(m[1]);
	const end = m[2] ? Math.min(Number(m[2]), buffer.length - 1) : buffer.length - 1;
	const part = buffer.subarray(start, end + 1);
	return { status: 206, contentType: 'audio/mpeg', headers: { ...head, 'content-range': `bytes ${start}-${end}/${buffer.length}`, 'content-length': String(part.length) }, body: part };
};

const { browser, page, problems, open, snap, serve, shot } = await launch({ serviceWorker: false });
serve((req) => {
	const raw = req.url();
	const u = new URL(raw);
	const host = u.hostname;
	const q = u.searchParams;
	if (raw.includes('/api/proxy')) return q.get('kind') === 'json' ? json([]) : ranged(req, small);
	if (host === 'api.openverse.org') {
		if (u.pathname.endsWith('/thumb/')) return png();
		// The first worldwide search for "crazy blues" has no full-length match; the dedicated
		// look-ups ("mamie smith crazy blues" and "crazy blues") find the recording.
		const term = q.get('q');
		if (/mamie smith crazy blues/.test(term)) return json({ result_count: 2, page_count: 1, results: [OPENVERSE, UNRELATED] });
		return json({ result_count: 0, page_count: 1, results: [] });
	}
	if (host === 'archive.org') {
		if (u.pathname === '/advancedsearch.php') return /collection:78rpm/.test(q.get('q') || '') ? json({ response: { numFound: 1, start: 0, docs: [HERITAGE_DOC] } }) : json({ response: { numFound: 0, start: 0, docs: [] } });
		if (u.pathname.startsWith('/metadata/')) return json(HERITAGE_META);
		if (u.pathname.startsWith('/services/img/')) return png();
		return null;
	}
	if (host.endsWith('.archive.org') || host === 'cdn.example' || host === 'audio-ssl.itunes.apple.com') return ranged(req, small);
	if (host === 'itunes.apple.com') return json(q.get('media') === 'podcast' ? { resultCount: 0, results: [] } : { resultCount: 1, results: [ITUNES_SONG] });
	if (host.endsWith('radio-browser.info')) return json([]);
	if (host === 'is1-ssl.mzstatic.com') return png();
	return null;
});

// ------------------------------------------------------------------ the native bridge, stood in
await page.evaluateOnNewDocument(() => {
	const listeners = { TideDownloads: {}, TideMedia: {} };
	const calls = [];
	const KEY = 'aura_fake_jobs';
	const load = () => {
		try {
			return JSON.parse(localStorage.getItem(KEY) || '{}');
		} catch {
			return {};
		}
	};
	const save = (jobs) => localStorage.setItem(KEY, JSON.stringify(jobs));
	const emit = (plugin, event, data) => {
		for (const fn of listeners[plugin][event] || []) fn(data);
	};
	const b64 = (bytes) => {
		let out = '';
		for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
		return btoa(out);
	};
	const fake = {
		TideHaptics: {
			addListener() {
				return { remove() {} };
			},
			async impact(options) {
				calls.push(['haptic', options.style]);
				return { vibrated: true };
			}
		},
		TideDownloads: {
			addListener(event, fn) {
				(listeners.TideDownloads[event] = listeners.TideDownloads[event] || []).push(fn);
				return { remove() {} };
			},
			async enqueue(job) {
				calls.push(['enqueue', job.id, job.urls, job.wifiOnly]);
				const res = await fetch(job.urls[0]);
				const bytes = new Uint8Array(await res.arrayBuffer());
				const jobs = load();
				jobs[job.id] = { id: job.id, state: 'running', received: 0, total: bytes.length, bytes: bytes.length, path: `/data/user/0/app.auratides.player/files/downloads/${job.id}.mp3`, mime: job.mime, title: job.title, artist: job.artist, track: job.track, tier: job.tier, data: b64(bytes), error: '' };
				save(jobs);
				setTimeout(() => emit('TideDownloads', 'progress', { id: job.id, received: Math.floor(bytes.length / 2), total: bytes.length, fraction: 0.5, state: 'running', title: job.title }), 10);
				// auto: the service finishes by itself; otherwise the test decides when.
				if (window.__fake.auto) setTimeout(() => window.__fake.finish(job.id), 40);
				return { id: job.id, queued: true };
			},
			async list() {
				return { jobs: Object.values(load()) };
			},
			async readChunk({ path, offset, length }) {
				const job = Object.values(load()).find((j) => j.path === path);
				if (!job) throw new Error('no such file');
				const binary = atob(job.data);
				const part = binary.slice(offset, offset + length);
				calls.push(['readChunk', offset, part.length]);
				return { data: btoa(part), offset, length: part.length, total: binary.length, eof: offset + part.length >= binary.length };
			},
			async removeFile({ path }) {
				calls.push(['removeFile', path]);
				return { removed: true };
			},
			async forget({ id }) {
				const jobs = load();
				delete jobs[id];
				save(jobs);
				calls.push(['forget', id]);
				return { removed: true };
			},
			async cancel({ id }) {
				const jobs = load();
				const had = Boolean(jobs[id]);
				delete jobs[id];
				save(jobs);
				calls.push(['cancel', id]);
				return { removed: had };
			},
			async requestNotifications() {
				calls.push(['requestNotifications']);
				return { granted: true };
			}
		},
		TideMedia: {
			addListener(event, fn) {
				(listeners.TideMedia[event] = listeners.TideMedia[event] || []).push(fn);
				return { remove() {} };
			},
			async start(meta) {
				calls.push(['mediaStart', meta.title, meta.artist, meta.playing, meta.artwork]);
				window.__fake.media = { ...meta };
				return { running: true };
			},
			async update(meta) {
				calls.push(['mediaUpdate', meta.playing === undefined ? 'position' : meta.playing]);
				if (window.__fake.media) Object.assign(window.__fake.media, meta);
				return { running: true };
			},
			async stop() {
				calls.push(['mediaStop']);
				window.__fake.media = null;
				return { running: false };
			},
			async requestNotifications() {
				calls.push(['requestNotifications']);
				return { granted: true };
			}
		}
	};
	window.__fake = { calls, auto: true, media: null, emit };
	window.__fake.finish = (id, { silent = false } = {}) => {
		const jobs = load();
		const job = jobs[id];
		if (!job) return false;
		job.state = 'done';
		job.received = job.bytes;
		job.total = job.bytes;
		save(jobs);
		if (!silent) emit('TideDownloads', 'done', { id, path: job.path, bytes: job.bytes, mime: job.mime });
		return true;
	};
	window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: fake };
});

// ------------------------------------------------------------------ helpers
const playRow = (title) =>
	page.evaluate((t) => {
		const row = [...document.querySelectorAll('[role="listitem"]')].find((el) => el.querySelector('b') && el.querySelector('b').textContent.trim() === t);
		if (!row) throw new Error(`row "${t}" not found`);
		row.querySelector('button.main').click();
	}, title);
const tap = async (label) => {
	const selector = `button[aria-label="${label}"]`;
	assert.ok(await page.$(selector), `button "${label}" exists`);
	await page.click(selector);
};
const clickText = (selector, text) =>
	page.evaluate(
		(sel, t) => {
			const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim() === t);
			if (!el) throw new Error(`"${t}" not found among ${sel}`);
			el.click();
		},
		selector,
		text
	);
const playing = (id, streaming, timeout = 20000) =>
	page.waitForFunction(
		(trackId, stream) => {
			const e = window.__aura.engine;
			return e.playing && e.position > 0.5 && e.streaming === stream && (!trackId || e.current.track.id === trackId);
		},
		{ timeout },
		id,
		streaming
	);
const worldSearch = async (text) => {
	await page.$eval('input[aria-label="Search"]', (el) => {
		el.value = '';
		el.dispatchEvent(new Event('input', { bubbles: true }));
	});
	await page.type('input[aria-label="Search"]', text);
	// The box pauses before it asks the worldwide sources: wait for the answer to *this* text.
	await page.waitForFunction(
		(t) => {
			const count = document.querySelector('.world .count');
			return Boolean(count) && count.textContent.includes(`“${t}”`) && !/Searching/.test(count.textContent);
		},
		{ timeout: 20000 },
		text
	);
};
const calls = (name) => page.evaluate((n) => window.__fake.calls.filter((c) => c[0] === n), name);
const OPENVERSE_ID = 'ov-ov-full-1';
const PREVIEW_ID = 'it-1440857781';
let hid = null; // the Heritage track's id, read from its row

let exitCode = 0;
try {
	// --- the app finds its native plugins
	await open('/search');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 20000 });
	await page.waitForFunction(() => window.__aura.state('downloads').native === true, { timeout: 5000 });
	assert.equal(await page.evaluate(() => window.__aura.state('downloads').native), true);
	// As in the APK, the API is on another origin: the relay addresses handed to the service are absolute.
	await page.evaluate(() => window.__aura.setSetting('apiBase', 'https://api.example'));
	console.log('native: TideDownloads, TideMedia and TideHaptics are bound');

	// --- Heritage: a full-length public-domain recording, kept apart from the 30-second preview
	await worldSearch('crazy blues');
	await page.waitForFunction((id) => document.querySelector('[role="listitem"][data-id^="ia-"]') && document.querySelector(`[role="listitem"][data-id="${id}"]`), { timeout: 20000 }, PREVIEW_ID);
	hid = await page.$eval('[role="listitem"][data-id^="ia-"]', (el) => el.dataset.id);
	const headings = await page.$$eval('.world h3', (els) => els.map((e) => e.textContent.trim()));
	assert.deepEqual(headings, ['Full-length songs', '30-second previews']);
	const status = await page.$$eval('.world .status', (els) => els.map((e) => e.textContent.trim()));
	assert.ok(status.includes('Heritage · 1'), status.join(', '));
	assert.equal(await page.$eval(`[role="listitem"][data-id="${hid}"] .src`, (el) => el.textContent.trim()), 'Internet Archive · 78 rpm · Public domain (US, pre-1926)');
	assert.equal(await page.$eval(`[role="listitem"][data-id="${hid}"] .info .muted`, (el) => el.textContent.trim()), 'Mamie Smith & Her Jazz Hounds · 3:30');
	assert.equal(await page.$eval(`[role="listitem"][data-id="${PREVIEW_ID}"] .info .muted`, (el) => el.textContent.trim()), 'Mamie Smith & Her Jazz Hounds · 0:30 preview');
	const order = await page.$$eval('.world [role="listitem"]', (els) => els.map((el) => el.dataset.id));
	assert.ok(order.indexOf(hid) < order.indexOf(PREVIEW_ID), 'full-length recordings come first');
	console.log(`heritage: ${hid} (3:30, public domain) ahead of the 0:30 preview`);

	// --- "Full-length only" hides the previews; a hint says how many
	await clickText('.world header .chip', 'Full-length only');
	await page.waitForFunction((id) => !document.querySelector(`[role="listitem"][data-id="${id}"]`), { timeout: 5000 }, PREVIEW_ID);
	assert.match(await page.$eval('.world', (el) => el.textContent), /1 commercial song is hidden/);
	await clickText('.world header .chip', 'Full-length only');
	await page.waitForFunction((id) => document.querySelector(`[role="listitem"][data-id="${id}"]`), { timeout: 5000 }, PREVIEW_ID);
	console.log('filter: full-length only hides and restores the previews');

	// --- a preview offers the full-length recordings of the same song
	await clickText('.world .btn', 'Find full versions');
	await page.waitForSelector('.sheet');
	await page.waitForFunction((id) => document.querySelector(`.sheet [role="listitem"][data-id="${id}"]`), { timeout: 20000 }, OPENVERSE_ID);
	const found = await page.$$eval('.sheet [role="listitem"]', (els) => els.map((el) => el.dataset.id));
	// Both full-length recordings of the song: the Creative Commons one and the public-domain
	// original from 1920.  The unrelated song by the same artist is not a match.
	assert.deepEqual(found, [OPENVERSE_ID, hid]);
	assert.match(await page.$eval('.sheet', (el) => el.textContent), /2 full-length recordings, best match first/);
	assert.equal(await page.$eval(`.sheet [role="listitem"][data-id="${OPENVERSE_ID}"] .src`, (el) => el.textContent.trim()), 'Openverse · Freesound · CC BY 3.0');
	await tap('Close Full-length versions');
	await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 5000 });
	console.log('full version: the preview led to the full-length recording');

	// --- background download: queued on the service, progress, finished, imported from the file
	await tap(`Download Crazy Blues (1920)`);
	const enqueued = await calls('enqueue');
	assert.equal(enqueued.length, 1);
	assert.equal(enqueued[0][1], hid);
	assert.match(enqueued[0][2][0], /^https:\/\/dn801204\.us\.archive\.org\//);
	assert.equal(enqueued[0][2].length, 3, 'the file, its archive.org alternate and the relay');
	assert.equal(enqueued[0][3], false);
	await page.waitForFunction((id) => window.__aura.state('library').downloads.some((d) => d.id === id), { timeout: 20000 }, hid);
	const saved = (await snap('library')).downloads.find((d) => d.id === hid);
	assert.equal(saved.bytes, small.length, 'every byte read back from the service was stored');
	assert.equal(saved.tier, 'lossy');
	assert.equal((await calls('forget')).length, 1, 'the service is told the file was imported');
	assert.equal((await calls('removeFile')).length, 1);
	assert.ok((await calls('readChunk')).length >= 1);
	let dl = await snap('downloads');
	assert.deepEqual(dl.active, {}, 'nothing is left running');
	assert.deepEqual(dl.queue, {});
	assert.equal(await page.evaluate((id) => JSON.parse(localStorage.getItem('aura_fake_jobs') || '{}')[id] === undefined, hid), true, 'the job is gone from the service');
	console.log(`download: ${hid} queued on the service, read back in ${(await calls('readChunk')).length} chunk(s), stored (${small.length} bytes)`);

	// --- the media notification follows the player, and its buttons drive it
	await playRow('Crazy Blues (1920)');
	await playing(hid, false);
	await page.waitForFunction(() => window.__fake.calls.some((c) => c[0] === 'mediaStart'), { timeout: 5000 });
	const started = (await calls('mediaStart'))[0];
	assert.deepEqual(started.slice(1, 4), ['Crazy Blues (1920)', 'Mamie Smith & Her Jazz Hounds', true]);
	assert.match(started[4], /^https:\/\/archive\.org\/services\/img\//, 'the artwork is a remote address the service can load');
	assert.equal((await calls('requestNotifications')).length, 1, 'notifications are requested once, at the first track');
	const settled = (timeout = 5000) => page.waitForFunction(() => window.__aura.engine.position > 1.2 && !window.__aura.engine.seeking, { timeout });
	await settled();
	const positionAt = () => page.evaluate(() => window.__aura.state('player').position);
	const emitAction = async (action, extra = {}) => {
		await page.evaluate((a, e) => window.__fake.emit('TideMedia', 'action', { action: a, ...e }), action, extra);
	};
	await emitAction('pause');
	await page.waitForFunction(() => !window.__aura.engine.playing, { timeout: 5000 });
	assert.equal((await snap('mediaNotification')).lastAction, 'pause');
	await emitAction('play');
	await settled();
	const before = await positionAt();
	await emitAction('seek', { position: 12 });
	await page.waitForFunction(() => window.__aura.state('player').position >= 12, { timeout: 5000 });
	await settled();
	const after = await positionAt();
	assert.ok(after >= 12 && after < 14, `the notification's seek was applied (was ${before.toFixed(2)}, now ${after.toFixed(2)})`);
	await emitAction('pause');
	await page.waitForFunction(() => !window.__aura.engine.playing, { timeout: 5000 });
	console.log(`media notification: start with title, artist and artwork; pause, play and seek (${before.toFixed(1)}s → ${after.toFixed(1)}s) come back`);
	await page.evaluate(() => window.__aura.stop());
	await page.waitForFunction(() => window.__fake.calls.some((c) => c[0] === 'mediaStop'), { timeout: 5000 });
	console.log('media notification: stopping the player closes the notification');

	// --- offline: the downloaded track plays with the network down; offline mode refuses the rest
	await page.setOfflineMode(true);
	const startedOffline = await page.evaluate((id) => window.__aura.playTrack(id), hid);
	assert.equal(startedOffline, true);
	await playing(hid, false);
	assert.equal(await page.evaluate(() => window.__aura.engine.current.meta.source), 'offline', 'played from the stored copy');
	await page.setOfflineMode(false);
	await page.evaluate(() => window.__aura.setSetting('offlineMode', true));
	await worldSearch('crazy');
	assert.match(await page.$eval('.world .count', (el) => el.textContent), /Offline mode · 1 downloaded track for “crazy”/);
	assert.equal(await page.$$eval('.world [role="listitem"]', (els) => els.length), 1);
	const refused = await page.evaluate((id) => window.__aura.playTrack(id), OPENVERSE_ID);
	assert.equal(refused, false, 'a worldwide track that is not downloaded cannot play in offline mode');
	assert.match((await snap()).error, /is not downloaded for offline listening/);
	const catalogId = await page.evaluate(() => window.__aura.state('catalog').tracks[0].id);
	assert.equal(await page.evaluate((id) => window.__aura.playTrack(id), catalogId), true, 'the bundled catalog is inside the app');
	await page.evaluate(() => window.__aura.setSetting('offlineMode', false));
	console.log('offline: the download plays with the network down; offline mode refuses what is not on the device');

	// --- a download can be cancelled while it runs
	await page.evaluate(() => (window.__fake.auto = false));
	await worldSearch('mamie smith crazy blues');
	await page.waitForFunction((id) => document.querySelector(`[role="listitem"][data-id="${id}"]`), { timeout: 20000 }, OPENVERSE_ID);
	await tap('Download Crazy Blues (1920 Recording)');
	await page.waitForFunction((id) => window.__aura.state('downloads').queue[id] && window.__aura.state('downloads').queue[id].fraction > 0, { timeout: 10000 }, OPENVERSE_ID);
	await tap('Cancel download of Crazy Blues (1920 Recording)');
	await page.waitForFunction((id) => !window.__aura.state('downloads').queue[id], { timeout: 5000 }, OPENVERSE_ID);
	assert.equal((await calls('cancel')).length, 1);
	assert.equal(await page.evaluate((id) => window.__aura.state('library').downloads.some((d) => d.id === id), OPENVERSE_ID), false);
	console.log('cancel: the running download was stopped and dropped');

	// --- a download the service finished while the app was closed is imported at the next start
	await tap('Download Crazy Blues (1920 Recording)');
	await page.waitForFunction((id) => JSON.parse(localStorage.getItem('aura_fake_jobs') || '{}')[id], { timeout: 10000 }, OPENVERSE_ID);
	assert.equal(await page.evaluate((id) => window.__fake.finish(id, { silent: true }), OPENVERSE_ID), true);
	await open('/search');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 20000 });
	await page.waitForFunction((id) => window.__aura.state('library').downloads.some((d) => d.id === id), { timeout: 20000 }, OPENVERSE_ID);
	assert.equal((await snap('library')).downloads.find((d) => d.id === OPENVERSE_ID).bytes, small.length);
	assert.equal(await page.evaluate((id) => JSON.parse(localStorage.getItem('aura_fake_jobs') || '{}')[id] === undefined, OPENVERSE_ID), true);
	console.log('resume: a finished background download was imported after the app restarted');

	// --- the offline library: what is stored, the queue, remove all
	await open('/library');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 20000 });
	await clickText('button[role="tab"]', 'Offline');
	await page.waitForFunction(() => document.querySelectorAll('[role="listitem"]').length === 2, { timeout: 5000 });
	assert.match(await page.$eval('.page .row .muted', (el) => el.textContent), /2 tracks · /);
	await clickText('.page .btn', 'Remove all');
	await page.waitForFunction(() => window.__aura.state('library').downloads.length === 0, { timeout: 10000 });
	console.log('library: the Offline tab lists the downloads and removes them');

	// --- liked tracks download themselves (on Wi-Fi) when the setting is on
	await page.evaluate(() => {
		window.__fake.auto = true;
		window.__aura.setSetting('autoDownloadLikes', true);
	});
	await new Promise((r) => setTimeout(r, 400)); // the setting is written shortly after it changes
	await open('/search');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 20000 });
	await worldSearch('crazy blues');
	await page.waitForFunction((id) => document.querySelector(`[role="listitem"][data-id="${id}"]`), { timeout: 20000 }, hid);
	await tap('Add Crazy Blues (1920) to Liked');
	await page.waitForFunction((id) => window.__aura.state('library').downloads.some((d) => d.id === id), { timeout: 20000 }, hid);
	const auto = (await calls('enqueue')).filter((c) => c[1] === hid).pop();
	assert.equal(auto[3], true, 'the service is asked to wait for Wi-Fi');
	assert.ok((await calls('haptic')).some((c) => c[1] === 'like'), 'the like is felt through TideHaptics');
	await page.evaluate(() => window.__aura.setSetting('autoDownloadLikes', false));
	console.log('auto-download: a new like was queued for Wi-Fi and stored; the like used the native haptics');

	// --- the Time Machine: full-length recordings before 1926, by style
	await open('/world');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 20000 });
	await clickText('button[role="tab"]', 'Time Machine');
	await page.waitForFunction(() => document.querySelector('[role="listitem"][data-id^="ia-"]'), { timeout: 20000 });
	assert.equal(await page.$eval('.world h2', (el) => el.textContent.trim()), 'Blues · before 1926');
	await clickText('.page .chip', 'Jazz');
	await page.waitForFunction(() => /Jazz · before 1926/.test(document.querySelector('.world h2').textContent) && !/Searching/.test(document.querySelector('.world .count').textContent), { timeout: 20000 });
	assert.equal(await page.$$eval('.world .status', (els) => els.map((e) => e.textContent.trim())).then((s) => s.length), 1, 'only Heritage is asked');
	console.log('time machine: public-domain recordings by style');

	await shot('phase9-premium');
	assert.deepEqual(problems, []);
	console.log('PHASE 9 E2E: PASS');
} catch (err) {
	exitCode = 1;
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | '));
	console.log(
		'state:',
		JSON.stringify(
			await page
				.evaluate(() => ({
					downloads: window.__aura.state('downloads'),
					library: window.__aura.state('library').downloads.map((d) => d.id),
					player: { trackId: window.__aura.state('player').trackId, error: window.__aura.state('player').error },
					calls: window.__fake.calls.map((c) => c[0]),
					rows: [...document.querySelectorAll('[role="listitem"]')].map((el) => el.dataset.id)
				}))
				.catch((e) => String(e))
		)
	);
	await shot('phase9-failed').catch(() => {});
} finally {
	await browser.close();
}
process.exit(exitCode);
