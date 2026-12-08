// Phase 8: the worldwide sources — search, related searches, streaming, relayed files, live
// radio, podcasts and offline playback.  The third-party catalogs are answered from fixtures
// (this run never touches them); relayed bytes go through the real /api/proxy against a
// loopback fixture server, so range stitching and the relay itself are exercised for real.
//   Needs port 8787 free (it starts its own API) and the preview on :4173.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { launch } from './harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ fixture audio
const small = readFileSync(join(root, 'public/catalog/audio/t09.mp3'));
const big = Buffer.concat(Array.from({ length: 12 }, () => small)); // 8.4 MB: more than one relay chunk
const SMALL_SECONDS = 44.036;
const BIG_SECONDS = Math.round(SMALL_SECONDS * 12 * 100) / 100;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const upstream = createServer((req, res) => {
	const path = req.url.split('?')[0];
	const body = { '/audio/small.mp3': small, '/audio/big.mp3': big, '/content/cc.mp3': big, '/audio/nocors1.mp3': small, '/audio/nocors2.mp3': small }[path];
	if (!body) {
		res.writeHead(404, { 'content-type': 'text/plain' });
		res.end('missing');
		return;
	}
	const head = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes' };
	if (!path.startsWith('/audio/nocors')) head['access-control-allow-origin'] = '*'; // a host that refuses the cross-origin read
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

// ------------------------------------------------------------------ the API (relay) under test
const health = async () => {
	try {
		const res = await fetch('http://127.0.0.1:8787/api/health');
		return res.ok;
	} catch {
		return false;
	}
};
if (await health()) throw new Error('port 8787 is already in use: stop the other API first');
const api = spawn('python3', ['api/aura_tides.py', '--port', '8787', '--state', ''], { cwd: root, env: { ...process.env, AURA_PROXY_ALLOW_LOOPBACK: '1' }, stdio: 'ignore' });
for (let i = 0; i < 60 && !(await health()); i++) await sleep(250);
if (!(await health())) throw new Error('the API did not start');

// ------------------------------------------------------------------ catalog fixtures
const OPENVERSE = {
	id: '8602ee05-e218-4056-b694-fb25a51548f7',
	title: '6 - Afrobeat 80 dance version',
	foreign_landing_url: 'https://www.jamendo.com/track/1542666',
	url: up('/audio/small.mp3'), // relayed like every Jamendo file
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
	duration: SMALL_SECONDS * 1000,
	thumbnail: 'https://api.openverse.org/v1/audio/8602ee05-e218-4056-b694-fb25a51548f7/thumb/'
};
const FREESOUND = {
	id: 'f1',
	title: 'Kalimba loop',
	url: 'https://cdn.freesound.org/previews/1/100_1-hq.mp3',
	creator: 'Someone',
	license: 'cc0',
	license_version: '1.0',
	source: 'freesound',
	category: 'sound',
	duration: 12000,
	filesize: small.length,
	filetype: 'mp3',
	genres: [],
	tags: []
};
const NOCORS = (n) => ({
	id: `nocors-${n}`,
	title: `No CORS ${n}`,
	url: up(`/audio/nocors${n}.mp3`),
	creator: 'Loopback',
	license: 'cc0',
	license_version: '1.0',
	source: 'freesound',
	category: 'music',
	duration: SMALL_SECONDS * 1000,
	filesize: small.length,
	filetype: 'mp3',
	genres: [],
	tags: []
});
const LONG = (n) => ({
	...NOCORS(n),
	id: `8602ee05-e218-4056-b694-fb25a51548${String(n).padStart(2, '0')}`,
	title: `Long queue ${n}`,
	url: up('/audio/small.mp3')
});
const ARCHIVE_DOC = { identifier: 'badpanda018', title: 'Brick City Ghosts', creator: 'Riding Alone for Thousands of Miles', licenseurl: 'https://creativecommons.org/licenses/by/4.0/', downloads: 12345, date: '2011-06-13', subject: ['chillhop', 'lofi'] };
const ARCHIVE_META = {
	metadata: { identifier: 'badpanda018', title: 'Brick City Ghosts', creator: 'Riding Alone for Thousands of Miles', licenseurl: 'https://creativecommons.org/licenses/by/4.0/', date: '2011-06-13', subject: ['chillhop', 'lofi'] },
	files: [
		{ name: 'cover.jpg', source: 'original', format: 'JPEG', size: '231569' },
		{ name: '01-Lullaby.mp3', source: 'original', format: 'VBR MP3', title: '01 Lullaby', artist: 'Riding Alone', album: 'Brick City Ghosts', track: '1/2', length: String(BIG_SECONDS), size: String(big.length) },
		{ name: '02-Prayer.mp3', source: 'original', format: 'VBR MP3', title: '02 Prayer', artist: 'Riding Alone', album: 'Brick City Ghosts', track: '2/2', length: String(BIG_SECONDS), size: String(big.length) }
	],
	d1: 'dn790002.ca.archive.org',
	dir: '/0/items/badpanda018'
};
const CCMIXTER = {
	upload_id: 47990,
	upload_name: 'Jazz Shuffle Blues',
	upload_extra: { usertags: 'male_vocals,drums,guitar,bass,jazz,shuffle,blues', bpm: 163, nsfw: false },
	user_name: 'texasradiofish',
	user_real_name: 'texasradiofish',
	file_page_url: 'https://ccmixter.org/files/texasradiofish/47990',
	license_url: 'http://creativecommons.org/licenses/by/3.0/',
	license_name: 'Attribution (3.0)',
	files: [{ file_name: 'texasradiofish_-_Jazz_Shuffle_Blues.mp3', file_format_info: { mime_type: 'audio/mpeg', ps: `${Math.floor(BIG_SECONDS / 60)}:${String(Math.round(BIG_SECONDS % 60)).padStart(2, '0')}`, br: 'CBR' }, file_filesize: ` (${(big.length / 1048576).toFixed(2)}MB)`, file_rawsize: big.length, download_url: up('/content/cc.mp3') }]
};
const ITUNES_SONG = {
	trackId: 1440857781,
	artistName: 'Coldplay',
	collectionName: 'Parachutes',
	trackName: 'Yellow',
	previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview/yellow.m4a',
	artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/yellow.jpg/100x100bb.jpg',
	releaseDate: '2000-07-10T07:00:00Z',
	trackExplicitness: 'notExplicit',
	trackTimeMillis: 269000,
	primaryGenreName: 'Alternative',
	trackViewUrl: 'https://music.apple.com/us/album/yellow/1440857781'
};
const ITUNES_SHOW = {
	collectionId: 1200361736,
	artistName: 'The New York Times',
	collectionName: 'The Daily',
	trackName: 'The Daily',
	feedUrl: 'https://feeds.simplecast.com/Sl5CSM3S',
	artworkUrl600: 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts/daily.jpg/600x600bb.jpg',
	genres: ['Daily News', 'Podcasts', 'News'],
	trackCount: 2805,
	collectionViewUrl: 'https://podcasts.apple.com/us/podcast/the-daily/id1200361736'
};
const CHART = {
	feed: {
		entry: [
			{ 'im:name': { label: 'The Daily' }, 'im:image': [{ label: 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts/daily.jpg/100x100bb.jpg' }], summary: { label: 'This is how the news should sound.' }, id: { attributes: { 'im:id': '1200361736' } }, 'im:artist': { label: 'The New York Times' }, category: { attributes: { label: 'Daily News' } }, link: { attributes: { href: 'https://podcasts.apple.com/us/podcast/the-daily/id1200361736' } } },
			{ 'im:name': { label: 'Stuff You Should Know' }, 'im:image': [{ label: 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts/sysk.jpg/100x100bb.jpg' }], summary: { label: "If you have ever wanted to know about champagne, caviar or the history of the Fed, this is the place to go." }, id: { attributes: { 'im:id': '278981407' } }, 'im:artist': { label: 'iHeartPodcasts' }, category: { attributes: { label: 'Education' } }, link: { attributes: { href: 'https://podcasts.apple.com/us/podcast/stuff-you-should-know/id278981407' } } }
		]
	}
};
// The podcast publisher: an https host that answers no cross-origin read (the relay cannot be
// pointed at the loopback fixture here, because it only relays https addresses).
const PUBLISHER = 'https://publisher.example';
const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
<channel>
	<title>The Daily</title>
	<itunes:author>The New York Times</itunes:author>
	<itunes:image href="https://is1-ssl.mzstatic.com/image/thumb/Podcasts/daily.jpg/600x600bb.jpg"/>
	<item>
		<title><![CDATA[An Episode &amp; More]]></title>
		<guid isPermaLink="false">ep-1</guid>
		<pubDate>Mon, 07 Dec 2026 10:00:00 +0000</pubDate>
		<itunes:duration>${SMALL_SECONDS}</itunes:duration>
		<itunes:summary><![CDATA[<p>Notes</p>]]></itunes:summary>
		<itunes:explicit>no</itunes:explicit>
		<enclosure url="${PUBLISHER}/ep1.mp3" type="audio/mpeg" length="${small.length}"/>
	</item>
	<item>
		<title>Second</title>
		<pubDate>Tue, 08 Dec 2026 10:00:00 +0000</pubDate>
		<itunes:duration>${SMALL_SECONDS}</itunes:duration>
		<enclosure url="${PUBLISHER}/ep2.mp3" type="audio/mpeg" length="${small.length}"/>
	</item>
</channel>
</rss>`;
const STATION = {
	stationuuid: 'd271b4e8-a298-4862-9f4b-025c110cedd9',
	name: 'IBIZA CHILLOUT LOUNGE',
	url: 'https://live.example/stream',
	url_resolved: 'https://live.example/stream',
	homepage: 'https://0nlineradio.com/',
	favicon: 'https://i.ibb.co/rb.png',
	tags: 'ambient,lounge',
	country: 'Germany',
	countrycode: 'DE',
	codec: 'MP3',
	bitrate: 192,
	hls: 0,
	lastcheckok: 1,
	ssl_error: 0
};
const COUNTRIES = [
	{ name: 'Germany', iso_3166_1: 'DE', stationcount: 100 },
	{ name: 'United States', iso_3166_1: 'US', stationcount: 80 },
	{ name: 'Kenya', iso_3166_1: 'KE', stationcount: 50 }
];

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

const { browser, page, problems, notes, open, snap, serve, shot } = await launch({ serviceWorker: false });
let relayedEpisodes = 0;
let directEpisodes = 0;
serve((req) => {
	const raw = req.url();
	const u = new URL(raw);
	const host = u.hostname;
	const q = u.searchParams;
	if (raw.includes('/api/proxy')) {
		const kind = q.get('kind');
		const target = q.get('url') || '';
		if (kind === 'json' && target.startsWith('https://ccmixter.org/api/query')) return json([CCMIXTER]);
		if (kind === 'feed') return { status: 200, contentType: 'text/xml', body: RSS };
		if (kind === 'image') return png(); // a station logo
		if (kind === 'audio' && target.startsWith(`${PUBLISHER}/`)) {
			relayedEpisodes += 1;
			return ranged(req, small);
		}
		return 'pass'; // audio: the real relay reads the loopback fixture
	}
	if (host === 'publisher.example') directEpisodes += 1; // the browser must never ask the publisher itself
	if (host === 'api.openverse.org') {
		if (u.pathname.endsWith('/thumb/')) return png();
		if (q.get('q') === 'nocors') return json({ result_count: 2, page_count: 1, results: [NOCORS(1), NOCORS(2)] });
		if (q.get('q') === 'longqueue') return json({ result_count: 20, page_count: 1, results: Array.from({ length: 20 }, (_, i) => LONG(i + 1)) });
		return json({ result_count: 2, page_count: 1, results: [OPENVERSE, FREESOUND] });
	}
	if (host === 'archive.org' && u.pathname === '/advancedsearch.php') return json({ response: { numFound: 1, start: 0, docs: [ARCHIVE_DOC] } });
	if (host === 'archive.org' && u.pathname.startsWith('/metadata/')) return json(ARCHIVE_META);
	if (host === 'archive.org' && u.pathname.startsWith('/services/img/')) return png();
	if (host.endsWith('.archive.org') && (u.pathname.startsWith('/0/items/') || u.pathname.startsWith('/download/'))) return ranged(req, big);
	if (host === 'itunes.apple.com') {
		if (u.pathname === '/search') return json(q.get('media') === 'podcast' ? { resultCount: 1, results: [ITUNES_SHOW] } : { resultCount: 1, results: [ITUNES_SONG] });
		if (u.pathname === '/lookup') return json({ resultCount: 1, results: [ITUNES_SHOW] });
		if (u.pathname.includes('/rss/toppodcasts/')) return json(CHART);
		return null;
	}
	if (host === 'audio-ssl.itunes.apple.com') return ranged(req, small);
	if (host === 'cdn.freesound.org') return ranged(req, small);
	if (host.endsWith('radio-browser.info')) {
		if (u.pathname === '/json/countries') return json(COUNTRIES);
		if (u.pathname.startsWith('/json/url/')) return json({});
		return json([STATION]);
	}
	if (host === 'live.example') return { status: 200, contentType: 'audio/mpeg', headers: { 'access-control-allow-origin': '*' }, body: small };
	if (host === 'is1-ssl.mzstatic.com' || host === 'i.ibb.co') return png();
	return null;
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
	await page.type('input[aria-label="Search"]', text);
	try {
		await page.waitForFunction(() => document.querySelectorAll('.world [role="listitem"]').length >= 7, { timeout: 20000 });
	} catch (err) {
		const seen = await page.evaluate(() => ({ rows: document.querySelectorAll('.world [role="listitem"]').length, status: [...document.querySelectorAll('.world .status')].map((e) => e.title), text: (document.querySelector('.world') || {}).innerText }));
		console.log('world search did not fill in:', JSON.stringify(seen));
		throw err;
	}
};

let exitCode = 0;
try {
	// --- search: every source answers, results fill in, provenance is on every row
	await open('/search');
	await page.waitForSelector('input[aria-label="Search"]');
	await worldSearch('lofi');
	const status = await page.$$eval('.world .status', (els) => els.map((e) => e.textContent.trim()));
	// Heritage finds nothing for a 2011 release: it only holds recordings published before 1926.
	assert.deepEqual(status, ['Openverse · 2', 'Internet Archive · 2', 'ccMixter · 1', 'Heritage · 0', 'Previews · 1', 'Podcasts · 1', 'Radio · 1']);
	const sources = await page.$$eval('.world [role="listitem"] .src', (els) => els.map((e) => e.textContent.trim()));
	assert.ok(sources.includes('Openverse · Jamendo · CC BY 3.0'), sources.join(' | '));
	assert.ok(sources.includes('Internet Archive · CC BY 4.0'));
	assert.ok(sources.includes('ccMixter · Attribution (3.0)'));
	assert.ok(sources.includes('iTunes preview · Preview provided courtesy of iTunes'));
	assert.ok(sources.includes('Radio · Germany · Live stream · © its broadcaster'));
	const previewRow = await page.$eval('[role="listitem"][data-id="it-1440857781"]', (el) => ({ sub: el.querySelector('.info .muted').textContent.trim(), download: !!el.querySelector('button[aria-label^="Download "]') }));
	assert.equal(previewRow.sub, 'Coldplay · 0:30 preview');
	assert.equal(previewRow.download, false, 'a preview is never downloadable');
	assert.equal(await page.$eval('[role="listitem"][data-id^="rb-"]', (el) => !!el.querySelector('button[aria-label^="Download "]')), false, 'a live stream is never downloadable');
	console.log(`search: ${status.join(', ')}`);

	// --- related searches come from the results; one tap runs the next search
	const related = await page.$$eval('.related .chip', (els) => els.map((e) => e.textContent.trim()));
	assert.ok(related.length >= 4 && !related.includes('lofi'), related.join(', '));
	assert.equal(related[0], 'Riding Alone');
	await page.evaluate(() => [...document.querySelectorAll('.related .chip')].find((b) => b.textContent.trim() === 'Riding Alone').click());
	await page.waitForFunction(() => /Riding Alone/.test(document.querySelector('.world .count').textContent) && !/Searching/.test(document.querySelector('.world .count').textContent) && document.querySelectorAll('.world [role="listitem"]').length >= 7, { timeout: 15000 });
	assert.equal(await page.$eval('input[aria-label="Search"]', (el) => el.value), 'Riding Alone', 'the search box follows the related search');
	console.log(`related: ${related.join(', ')}`);

	// --- a large file streams straight from the Internet Archive; Now Playing shows provenance
	await playRow('01 Lullaby');
	await playing(null, true);
	let s = await snap();
	const archiveId = s.trackId;
	assert.match(archiveId, /^ia-badpanda018-/);
	assert.equal(s.isPlaying, true);
	assert.equal(s.source, 'stream');
	assert.equal(s.duration, BIG_SECONDS);
	assert.equal(s.buffering, false);
	assert.equal(s.error, null);
	await page.click('a[aria-label="Open Now Playing"]');
	await page.waitForSelector('.now .aura');
	assert.equal(await page.$eval('.now .aura', (el) => el.textContent.trim()), 'Internet Archive · CC BY 4.0');
	assert.equal(await page.$eval('.now .tier', (el) => el.textContent.trim()), 'MP3');
	assert.equal(await page.$eval('.now input[aria-label="Seek"]', (el) => el.disabled), false);
	await tap('Add to Liked');
	await page.waitForFunction((id) => window.__aura.state('library').likes.some((l) => l.refId === id), { timeout: 5000 }, archiveId);
	await page.waitForFunction((id) => window.__aura.state('library').world.some((t) => t.id === id), { timeout: 5000 }, archiveId);
	console.log(`stream: ${archiveId} plays (${s.duration}s), liked and kept`);

	// --- download the same track for offline listening (read straight from the host)
	await open('/search');
	await page.waitForSelector('input[aria-label="Search"]');
	await worldSearch('lofi');
	await tap('Download 01 Lullaby');
	await page.waitForFunction((id) => window.__aura.state('library').downloads.some((d) => d.id === id), { timeout: 30000 }, archiveId);
	let lib = await snap('library');
	assert.equal(lib.downloads.find((d) => d.id === archiveId).bytes, big.length);

	// --- a relayed file (Jamendo) streams through /api/proxy and downloads in ranges
	await playRow('6 - Afrobeat 80 dance version');
	await playing('ov-8602ee05-e218-4056-b694-fb25a51548f7', true);
	await tap('Download 6 - Afrobeat 80 dance version');
	await page.waitForFunction(() => window.__aura.state('library').downloads.some((d) => d.id === 'ov-8602ee05-e218-4056-b694-fb25a51548f7'), { timeout: 30000 });
	lib = await snap('library');
	assert.equal(lib.downloads.find((d) => d.id === 'ov-8602ee05-e218-4056-b694-fb25a51548f7').bytes, small.length);
	console.log('relay: Jamendo stream + download through /api/proxy');

	// --- everything kept survives a reload, and the downloaded copy plays with the network down
	await open('/search');
	await page.waitForFunction(() => window.__aura && window.__aura.state('library').ready, { timeout: 15000 });
	lib = await snap('library');
	assert.ok(lib.likes.some((l) => l.refId === archiveId), 'the like is still there');
	assert.equal(lib.world.length, 2, 'both worldwide tracks are remembered');
	assert.equal(lib.downloads.length, 2);
	assert.equal(lib.world.find((t) => t.id === 'ov-8602ee05-e218-4056-b694-fb25a51548f7').files.lossy.upstream, up('/audio/small.mp3'), 'a relayed file keeps its upstream address');
	await page.setOfflineMode(true);
	const started = await page.evaluate(() => window.__aura.playTrack('ov-8602ee05-e218-4056-b694-fb25a51548f7'));
	assert.equal(started, true);
	await playing('ov-8602ee05-e218-4056-b694-fb25a51548f7', false);
	s = await snap();
	assert.equal(s.source, 'offline');
	assert.equal(s.tier, 'lossy');
	await page.setOfflineMode(false);
	console.log('offline: the downloaded track plays from this device (network down)');

	// --- a second relayed file: five relay chunks are stitched back into one download
	await worldSearch('lofi');
	await playRow('Jazz Shuffle Blues');
	await playing('cc-47990', true);
	await tap('Download Jazz Shuffle Blues');
	await page.waitForFunction(() => window.__aura.state('library').downloads.some((d) => d.id === 'cc-47990'), { timeout: 40000 });
	lib = await snap('library');
	assert.equal(lib.downloads.find((d) => d.id === 'cc-47990').bytes, big.length);
	console.log(`relay: ccMixter download stitched from ${Math.ceil(big.length / (2 * 1024 * 1024))} ranges`);

	// --- a commercial song: 30-second preview, decoded like any small file, never downloadable
	await playRow('Yellow');
	await playing('it-1440857781', false);
	await tap('More actions for Yellow');
	await page.waitForSelector('.sheet');
	const sheetText = await page.$eval('.sheet', (el) => el.textContent);
	assert.match(sheetText, /Only a 30-second preview is licensed for this song/);
	assert.equal(await page.$$eval('.sheet button', (els) => els.some((b) => /Find a full-length version/.test(b.textContent))), true);
	assert.match(sheetText, /iTunes preview · Preview provided courtesy of iTunes/);
	assert.equal(await page.$eval('.sheet a[href="https://music.apple.com/us/album/yellow/1440857781"]', (el) => el.textContent.trim()), 'Open the source page');
	assert.equal(await page.$$eval('.sheet button', (els) => els.some((b) => /Download for offline/.test(b.textContent))), false);
	await tap('Close Track actions');
	await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 5000 });
	console.log('preview: iTunes preview plays; the menu offers the store page, not a download');

	// --- a podcast: the show's own feed, read through the relay; its audio too (the publisher
	// refuses a cross-origin read, so the browser must not even ask)
	await page.click('.show .head');
	await page.waitForFunction(() => document.querySelectorAll('.show [role="listitem"]').length === 2, { timeout: 15000 });
	await playRow('An Episode & More');
	await playing(null, true);
	s = await snap();
	assert.match(s.trackId, /^pod-/);
	assert.equal(s.context.title, 'The Daily');
	assert.ok(relayedEpisodes > 0, 'the episode is read through /api/proxy');
	assert.equal(directEpisodes, 0, 'the publisher is never asked for the audio directly');
	assert.equal(await page.evaluate(() => window.__aura.engine.streamPath), 'bus', 'through the relay the mix bus still applies');
	await tap('Download An Episode & More');
	await page.waitForFunction(() => window.__aura.state('library').downloads.some((d) => /^pod-/.test(d.id)), { timeout: 30000 });
	lib = await snap('library');
	assert.equal(lib.downloads.find((d) => /^pod-/.test(d.id)).bytes, small.length);
	console.log(`podcast: episode ${s.trackId} streams and saves through the relay, never from the publisher`);

	// --- live radio: streams, no timeline, nothing to save
	await playRow('IBIZA CHILLOUT LOUNGE');
	await playing('rb-d271b4e8-a298-4862-9f4b-025c110cedd9', true);
	await page.click('a[aria-label="Open Now Playing"]');
	await page.waitForSelector('.now .aura');
	assert.equal(await page.$eval('.now .tier', (el) => el.textContent.trim()), 'Live stream');
	assert.equal(await page.$eval('.now .times span', (el) => el.textContent.trim()), 'LIVE');
	assert.equal(await page.$eval('.now input[aria-label="Seek"]', (el) => el.disabled), true);
	assert.equal(await page.$eval('.now .aura', (el) => el.textContent.trim()), 'Radio · Germany · Live stream · © its broadcaster');
	console.log('radio: live stream plays; seeking and saving are off');

	// --- the World page: open music by current, the podcast chart, stations by country
	await open('/world');
	await page.waitForFunction(() => document.querySelectorAll('.world [role="listitem"]').length >= 5, { timeout: 20000 });
	assert.equal(await page.$eval('.world h2', (el) => el.textContent.trim()), 'Afrobeats · open music');
	await page.evaluate(() => [...document.querySelectorAll('button[role="tab"]')].find((b) => /Podcasts/.test(b.textContent)).click());
	await page.waitForFunction(() => document.querySelectorAll('.show').length === 2, { timeout: 15000 });
	await page.click('.show .head');
	await page.waitForFunction(() => document.querySelectorAll('.show [role="listitem"]').length === 2, { timeout: 15000 });
	await page.evaluate(() => [...document.querySelectorAll('button[role="tab"]')].find((b) => /Radio/.test(b.textContent)).click());
	await page.waitForFunction(() => document.querySelectorAll('[role="listitem"][data-id^="rb-"]').length === 1, { timeout: 15000 });
	const options = await page.$$eval('.region select option', (els) => els.map((o) => o.textContent.trim()));
	assert.deepEqual(options, ['Germany · 100', 'United States · 80', 'Kenya · 50']);
	await page.select('.region select', 'KE');
	await page.waitForFunction(() => document.querySelectorAll('[role="listitem"][data-id^="rb-"]').length === 1, { timeout: 15000 });
	console.log('world: music, podcast chart and radio by country');

	// --- a long queue: the share sheet offers the code, not a QR symbol that cannot hold it
	await open('/search');
	await page.waitForSelector('input[aria-label="Search"]');
	await worldSearch('longqueue');
	await playRow('Long queue 1');
	await playing('ov-8602ee05-e218-4056-b694-fb25a5154801', false);
	await page.click('a[aria-label="Open Now Playing"]');
	await page.waitForSelector('.now .aura');
	await tap('Share');
	await page.waitForSelector('.sheet');
	assert.match(await page.$eval('.sheet', (el) => el.textContent), /too long for a QR symbol/);
	assert.equal(await page.$('.sheet svg[aria-label="QR code"]'), null);
	await page.evaluate(() => [...document.querySelectorAll('.sheet button')].find((b) => b.textContent.trim() === 'Track').click());
	await page.waitForSelector('.sheet svg[aria-label="QR code"]');
	await tap('Close Share');
	await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 5000 });
	console.log('share: a long queue is offered as a code; a single track still gets its QR symbol');

	// --- a host without CORS headers: the fetch is refused once, then the relay plays it through the mix bus
	await open('/search');
	await page.waitForSelector('input[aria-label="Search"]');
	await worldSearch('nocors');
	await playRow('No CORS 1');
	await playing('ov-nocors-1', true);
	assert.equal(await page.evaluate(() => window.__aura.engine.streamPath), 'bus');
	assert.equal(notes.length, 1, `one refused cross-origin read: ${notes.join(' | ')}`);
	await playRow('No CORS 2');
	await playing('ov-nocors-2', true);
	assert.equal(await page.evaluate(() => window.__aura.engine.streamPath), 'bus');
	assert.equal(notes.length, 1, 'the second file went straight to the relay');
	await page.evaluate(() => localStorage.removeItem('aura_tides_nocors'));
	console.log('relay: a host without CORS is played through /api/proxy — refused once, then remembered');

	// --- the library kept in step with the API
	await page.evaluate(() => window.__aura.flushSync());
	const sync = await snap('sync');
	assert.equal(sync.state, 'synced', JSON.stringify(sync));
	await shot('phase8-world');
	assert.deepEqual(problems, []);
	console.log('PHASE 8 E2E: PASS');
} catch (err) {
	exitCode = 1;
	console.log('FAILED:', err.message);
	console.log('problems:', problems.join(' | '));
	console.log('notes:', notes.join(' | '));
	console.log('state:', JSON.stringify(await page.evaluate(() => ({ library: { likes: window.__aura.state('library').likes.map((l) => l.refId), world: window.__aura.state('library').world.map((t) => t.id), downloads: window.__aura.state('library').downloads.map((d) => d.id) }, player: { trackId: window.__aura.state('player').trackId, error: window.__aura.state('player').error, source: window.__aura.state('player').source }, downloads: window.__aura.state('downloads') })).catch((e) => String(e))));
	await shot('phase8-failed').catch(() => {});
} finally {
	await browser.close();
	api.kill();
	upstream.close();
}
process.exit(exitCode);
