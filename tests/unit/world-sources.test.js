// Worldwide sources: every upstream payload is mapped to the track shape the player
// understands, related searches come from the results, and one failing source never hides
// the others.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, parseDuration, parseSize, licenseLabel, worldTrack, hashId } from '../../src/lib/sources/track.js';
import { fileUrl, proxyUrl, regionCode } from '../../src/lib/sources/net.js';
import { openverseToTrack } from '../../src/lib/sources/openverse.js';
import { archiveQuery, archiveFileToTrack, pickAudioFiles, licenseFromUrl, licenseAllowsCommercialUse } from '../../src/lib/sources/archive.js';
import { ccmixterToTrack } from '../../src/lib/sources/ccmixter.js';
import { itunesToTrack, itunesToShow } from '../../src/lib/sources/itunes.js';
import { parseRss, episodeToTrack, tagText, attrValue } from '../../src/lib/sources/podcasts.js';
import { stationToTrack } from '../../src/lib/sources/radio.js';
import { relatedSearches, timeAgo } from '../../src/lib/sources/related.js';
import { searchWorld, SOURCES } from '../../src/lib/sources/index.js';

const OPENVERSE = {
	id: '8602ee05-e218-4056-b694-fb25a51548f7',
	title: '6 - Afrobeat 80 dance version',
	foreign_landing_url: 'https://www.jamendo.com/track/1542666',
	url: 'https://prod-1.storage.jamendo.com/?trackid=1542666&format=mp32',
	creator: 'LELE RAMBELLI',
	license: 'by-nc-nd',
	license_version: '3.0',
	license_url: 'https://creativecommons.org/licenses/by-nc-nd/3.0/',
	provider: 'jamendo',
	source: 'jamendo',
	category: 'music',
	genres: ['african', 'ambient', 'dance'],
	filesize: null,
	filetype: 'mp32',
	tags: [{ name: 'groovepop' }, { name: 'happy' }],
	attribution: '"6 - Afrobeat 80 dance version" by LELE RAMBELLI is licensed under CC BY-NC-ND 3.0.',
	mature: false,
	audio_set: { title: 'Poor People in the World - Lele Rambelli', foreign_landing_url: 'https://www.jamendo.com/album/176477' },
	duration: 252000,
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
	filesize: 190000,
	filetype: 'mp3',
	genres: [],
	tags: []
};

const ARCHIVE_FILES = [
	{ name: 'cover.jpg', source: 'original', format: 'JPEG', size: '231569' },
	{ name: '01-Lullaby.mp3', source: 'original', format: 'VBR MP3', title: '01 Lullaby', artist: 'Riding Alone', album: 'Brick City Ghosts', track: '1/8', length: '509.22', size: '20368851' },
	{ name: '01-Lullaby.ogg', source: 'derivative', format: 'Ogg Vorbis', original: '01-Lullaby.mp3', length: '496.11', size: '5547883' },
	{ name: '02-Prayer.mp3', source: 'original', format: 'VBR MP3', title: '02 Prayer', artist: 'Riding Alone', album: 'Brick City Ghosts', track: '2/8', length: '10:01', size: '24068854' },
	{ name: 'notes.txt', source: 'original', format: 'Text', size: '12' }
];

const CCMIXTER = {
	upload_id: 47990,
	upload_name: 'Jazz Shuffle Blues',
	upload_extra: { usertags: 'male_vocals,drums,guitar,bass,jazz,shuffle,blues', bpm: 163, nsfw: false },
	user_name: 'texasradiofish',
	user_real_name: 'texasradiofish',
	file_page_url: 'https://ccmixter.org/files/texasradiofish/47990',
	license_url: 'http://creativecommons.org/licenses/by-nc/3.0/',
	license_name: 'Attribution Noncommercial  (3.0)',
	files: [
		{ file_name: 'texasradiofish_-_Jazz_Shuffle_Blues.mp3', file_format_info: { mime_type: 'audio/mpeg', ps: '4:43', br: 'CBR' }, file_filesize: ' (10.80MB)', file_rawsize: 11321513, download_url: 'https://ccmixter.org/content/texasradiofish/texasradiofish_-_Jazz_Shuffle_Blues.mp3' }
	]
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

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
<channel>
	<title>The Daily</title>
	<itunes:author>The New York Times</itunes:author>
	<itunes:image href="https://example.com/daily.jpg"/>
	<item>
		<title><![CDATA[An Episode &amp; More]]></title>
		<guid isPermaLink="false">ep-1</guid>
		<pubDate>Mon, 07 Dec 2026 10:00:00 +0000</pubDate>
		<itunes:duration>24:30</itunes:duration>
		<itunes:summary><![CDATA[<p>Notes</p>]]></itunes:summary>
		<itunes:explicit>no</itunes:explicit>
		<enclosure url="https://host.example/ep1.mp3" type="audio/mpeg" length="27948249"/>
	</item>
	<item>
		<title>Second</title>
		<pubDate>Tue, 08 Dec 2026 10:00:00 +0000</pubDate>
		<itunes:duration>1500</itunes:duration>
		<enclosure url="https://host.example/ep2.mp3" type="audio/mpeg" length="14000000"/>
	</item>
	<item>
		<title>No audio</title>
		<enclosure url="" type="audio/mpeg" length="0"/>
	</item>
</channel>
</rss>`;

const STATION = {
	stationuuid: 'd271b4e8-a298-4862-9f4b-025c110cedd9',
	name: 'IBIZA CHILLOUT LOUNGE - Ambient, Deep House, Balearic',
	url: 'https://0nlineradio.radioho.st/lounge',
	url_resolved: 'https://0nlineradio.radioho.st/lounge?ref=rb26',
	homepage: 'https://0nlineradio.com/',
	favicon: 'https://i.ibb.co/rb.png',
	tags: 'ambient,deep house,lounge',
	country: 'Germany',
	countrycode: 'DE',
	codec: 'MP3',
	bitrate: 192,
	hls: 0,
	lastcheckok: 1,
	ssl_error: 0
};

test('text helpers: tags, entities, durations, sizes, licences', () => {
	assert.equal(cleanText('<b>Rock &amp; Roll</b>\n  live'), 'Rock & Roll live');
	assert.equal(cleanText('caf&#233;'), 'café');
	assert.equal(cleanText('x'.repeat(300)).length, 240);
	assert.equal(parseDuration(509.22), 509.22);
	assert.equal(parseDuration('4:43'), 283);
	assert.equal(parseDuration('1:02:03'), 3723);
	assert.equal(parseDuration('nope'), 0);
	assert.equal(parseSize(' (10.80MB)'), Math.round(10.8 * 1048576));
	assert.equal(parseSize(42), 42);
	assert.equal(licenseLabel('by-nc-nd', '3.0'), 'CC BY-NC-ND 3.0');
	assert.equal(licenseLabel('cc0', '1.0'), 'CC0 1.0');
	assert.equal(licenseLabel(''), 'Rights reserved by the source');
});

test('a worldwide track has the catalog shape plus provenance', () => {
	const t = worldTrack({ id: 'x-1', title: 'Song', artist: 'A', src: 'https://h/s.mp3', duration: 12.3456, tags: ['a', 'b'] });
	assert.equal(t.source, 'world');
	assert.equal(t.duration, 12.346);
	assert.equal(t.key, -1);
	assert.equal(t.lufs, -14);
	assert.equal(t.features, null);
	assert.deepEqual(Object.keys(t.files), ['lossy']);
	assert.equal(t.downloadable, true);
	assert.equal(t.live, false);
	assert.equal(t.palette.length, 4);
	assert.equal(worldTrack({ id: 'x-2', src: 'u', live: true }).downloadable, false);
	assert.equal(worldTrack({ id: 'x-3', src: 'u', preview: true }).downloadable, false);
	assert.equal(hashId('abc'), hashId('abc'));
	assert.notEqual(hashId('abc'), hashId('abd'));
});

test('Openverse: Jamendo is relayed, everything else is read directly', () => {
	const jamendo = openverseToTrack(OPENVERSE);
	assert.equal(jamendo.id, 'ov-8602ee05-e218-4056-b694-fb25a51548f7');
	assert.equal(jamendo.duration, 252);
	assert.equal(jamendo.album, 'Poor People in the World - Lele Rambelli');
	assert.equal(jamendo.license, 'CC BY-NC-ND 3.0');
	assert.equal(jamendo.files.lossy.via, 'proxy');
	assert.equal(jamendo.files.lossy.upstream, OPENVERSE.url);
	assert.ok(jamendo.files.lossy.src.startsWith('/api/proxy?kind=audio&url='));
	assert.equal(jamendo.files.lossy.mime, 'audio/mpeg');
	assert.ok(jamendo.files.lossy.bytes > 0, 'bytes are estimated when the index has none');
	assert.deepEqual(jamendo.tags, ['groovepop', 'happy']);
	assert.equal(jamendo.artwork, OPENVERSE.thumbnail);
	assert.equal(jamendo.kind, 'song');

	const sound = openverseToTrack(FREESOUND);
	assert.equal(sound.files.lossy.via, 'direct');
	assert.equal(sound.files.lossy.src, FREESOUND.url);
	assert.equal(sound.files.lossy.bytes, 190000);
	assert.equal(sound.kind, 'sound');
	assert.equal(sound.license, 'CC0 1.0');
	assert.equal(openverseToTrack({ id: 'no-url' }), null);
});

test('the relay URL is rebuilt for the device that plays the track', () => {
	const file = { src: '/api/proxy?kind=audio&url=https%3A%2F%2Fh%2Fs.mp3', upstream: 'https://h/s.mp3', via: 'proxy' };
	assert.equal(fileUrl(file), proxyUrl('https://h/s.mp3', 'audio'));
	assert.equal(fileUrl({ src: 'https://h/a.mp3', via: 'direct' }), 'https://h/a.mp3');
	assert.equal(fileUrl(null), '');
	assert.equal(regionCode('ke'), 'KE');
	assert.equal(regionCode(''), 'US');
	assert.equal(regionCode('USA'), 'US');
});

test('Internet Archive: one file per recording, best format, licence from the URL', () => {
	assert.match(archiveQuery('lofi beats'), /^mediatype:audio AND licenseurl:\* AND NOT collection:\(librivoxaudio OR oldtimeradio OR podcasts\) AND \(title:\("lofi" AND "beats"\) OR creator:\("lofi" AND "beats"\) OR subject:\("lofi" AND "beats"\)\)$/);
	assert.equal(archiveQuery('AC/DC "live"'), 'mediatype:audio AND licenseurl:* AND NOT collection:(librivoxaudio OR oldtimeradio OR podcasts) AND (title:("AC/DC" AND "live") OR creator:("AC/DC" AND "live") OR subject:("AC/DC" AND "live"))');
	const picked = pickAudioFiles(ARCHIVE_FILES);
	assert.equal(picked.length, 2);
	assert.deepEqual(picked.map((p) => p.file.name), ['01-Lullaby.mp3', '02-Prayer.mp3']);
	const info = { identifier: 'badpanda018', title: 'Brick City Ghosts', creator: 'Riding Alone for Thousands of Miles', licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/', date: '2011-06-13', subjects: ['chillhop', 'lofi'], server: 'dn790002.ca.archive.org', dir: '/0/items/badpanda018' };
	const track = archiveFileToTrack(info, picked[0]);
	assert.equal(track.id, `ia-badpanda018-${hashId('01-Lullaby.mp3')}`);
	assert.equal(track.duration, 509.22);
	assert.equal(track.files.lossy.src, 'https://dn790002.ca.archive.org/0/items/badpanda018/01-Lullaby.mp3');
	assert.deepEqual(track.files.lossy.alternates, ['https://archive.org/download/badpanda018/01-Lullaby.mp3']);
	assert.equal(track.license, 'CC BY-NC 4.0');
	assert.equal(track.artwork, 'https://archive.org/services/img/badpanda018');
	assert.equal(track.files.lossy.bytes, 20368851);
	assert.equal(parseDuration(ARCHIVE_FILES[3].length), 601);
	assert.equal(licenseFromUrl('https://creativecommons.org/publicdomain/zero/1.0/'), 'CC0');
	assert.equal(licenseAllowsCommercialUse('https://creativecommons.org/licenses/by-sa/4.0/'), true);
	assert.equal(licenseAllowsCommercialUse('http://creativecommons.org/licenses/by-nc/3.0/'), false);
	assert.equal(licenseAllowsCommercialUse('https://creativecommons.org/publicdomain/mark/1.0/'), true);
	assert.equal(licenseAllowsCommercialUse(''), false);
});

test('ccMixter: duration, size and licence come from the upload; bytes are relayed', () => {
	const t = ccmixterToTrack(CCMIXTER);
	assert.equal(t.id, 'cc-47990');
	assert.equal(t.duration, 283);
	assert.equal(t.bpm, 163);
	assert.equal(t.files.lossy.bytes, 11321513);
	assert.equal(t.files.lossy.via, 'proxy');
	assert.equal(t.files.lossy.upstream, CCMIXTER.files[0].download_url);
	assert.equal(t.license, 'Attribution Noncommercial (3.0)');
	assert.equal(t.genre, 'male vocals');
	assert.deepEqual(t.tags.slice(0, 3), ['male vocals', 'drums', 'guitar']);
	assert.equal(ccmixterToTrack({ upload_id: 1, files: [] }), null);
});

test('iTunes: previews are 30 s, stream only, with a store link', () => {
	const t = itunesToTrack(ITUNES_SONG);
	assert.equal(t.id, 'it-1440857781');
	assert.equal(t.duration, 30);
	assert.equal(t.preview, true);
	assert.equal(t.downloadable, false);
	assert.equal(t.files.lossy.src, ITUNES_SONG.previewUrl);
	assert.equal(t.artwork, 'https://is1-ssl.mzstatic.com/image/thumb/Music/yellow.jpg/300x300bb.jpg');
	assert.equal(t.sourceUrl, ITUNES_SONG.trackViewUrl);
	assert.equal(t.year, 2000);
	assert.equal(itunesToTrack({ trackId: 1 }), null);
	const show = itunesToShow(ITUNES_SHOW);
	assert.equal(show.id, 'show-1200361736');
	assert.equal(show.feedUrl, 'https://feeds.simplecast.com/Sl5CSM3S');
	assert.deepEqual(show.genres, ['Daily News', 'News']);
	assert.equal(show.episodes, 2805);
});

test('podcast RSS: CDATA, durations, enclosures; episodes become tracks', () => {
	assert.equal(tagText('<title><![CDATA[A & B]]></title>', 'title'), 'A & B');
	assert.equal(attrValue('<enclosure url="https://h/a.mp3" type="audio/mpeg"/>', 'url'), 'https://h/a.mp3');
	const feed = parseRss(RSS);
	assert.equal(feed.title, 'The Daily');
	assert.equal(feed.author, 'The New York Times');
	assert.equal(feed.artwork, 'https://example.com/daily.jpg');
	assert.equal(feed.items.length, 2, 'an item without an enclosure is skipped');
	assert.equal(feed.items[0].title, 'An Episode & More');
	assert.equal(feed.items[0].duration, 1470);
	assert.equal(feed.items[0].bytes, 27948249);
	assert.equal(feed.items[0].published, '2026-12-07T10:00:00.000Z');
	assert.equal(feed.items[0].description, 'Notes');
	assert.equal(feed.items[1].duration, 1500);
	const show = { id: 'show-1', title: 'The Daily', author: 'NYT', artwork: 'https://a/d.jpg', genres: ['News'], url: 'https://podcasts.example' };
	const t = episodeToTrack(show, feed, feed.items[0]);
	assert.equal(t.id, `pod-${hashId('https://host.example/ep1.mp3')}`);
	assert.equal(t.kind, 'episode');
	assert.equal(t.album, 'The Daily');
	assert.equal(t.files.lossy.src, 'https://host.example/ep1.mp3');
	assert.equal(t.files.lossy.bytes, 27948249);
	assert.equal(t.downloadable, true);
	assert.equal(t.artwork, 'https://a/d.jpg');
});

test('radio: only secure, working, non-HLS streams become live tracks', () => {
	const t = stationToTrack(STATION);
	assert.equal(t.id, 'rb-d271b4e8-a298-4862-9f4b-025c110cedd9');
	assert.equal(t.live, true);
	assert.equal(t.kind, 'radio');
	assert.equal(t.downloadable, false);
	assert.equal(t.duration, 0);
	assert.ok(t.title.startsWith('IBIZA CHILLOUT LOUNGE') && t.title.length <= 70);
	assert.equal(t.files.lossy.src, STATION.url_resolved);
	// The logo goes through the relay, which answers with a tile when a station's icon is gone.
	assert.equal(t.artwork, proxyUrl(STATION.favicon, 'image'));
	assert.equal(stationToTrack({ ...STATION, favicon: 'http://plain.example/logo.png' }).artwork, '');
	assert.equal(stationToTrack({ ...STATION, favicon: '' }).artwork, '');
	assert.equal(stationToTrack({ ...STATION, url_resolved: 'http://plain.example/stream' }), null);
	assert.equal(stationToTrack({ ...STATION, hls: 1 }), null);
	assert.equal(stationToTrack({ ...STATION, ssl_error: 1 }), null);
	assert.equal(stationToTrack({ ...STATION, lastcheckok: 0 }), null);
});

test('related searches come from the results and never repeat the query', () => {
	const tracks = [
		{ artist: 'AstroShroom', album: 'B.O.T.S.', genre: 'lofi', tags: ['happy', 'instrumental'] },
		{ artist: 'AstroShroom', album: 'B.O.T.S.', genre: 'lofi', tags: ['trippy'] },
		{ artist: 'Evan Freyer', album: 'Single', genre: 'pop', tags: [] }
	];
	const related = relatedSearches('lofi', { tracks, shows: [{ title: 'Lo-Fi Thoughts' }], stations: [{ albumKey: 'DE' }] });
	const labels = related.map((r) => r.label);
	assert.ok(labels.includes('AstroShroom'));
	assert.ok(labels.includes('B.O.T.S.'));
	assert.ok(labels.includes('happy'));
	assert.ok(labels.includes('Lo-Fi Thoughts'));
	assert.ok(labels.includes('DE radio'));
	assert.ok(labels.includes('lofi podcast'));
	assert.ok(!labels.includes('lofi'));
	assert.ok(!labels.includes('Single'));
	assert.equal(new Set(labels.map((l) => l.toLowerCase())).size, labels.length);
	assert.ok(related.every((r) => r.query === r.label));
	assert.equal(relatedSearches('lofi', {}).length, 2);
	assert.equal(timeAgo('2026-12-08T10:00:00Z', Date.parse('2026-12-08T12:00:00Z')), '2 h ago');
	assert.equal(timeAgo('nope'), '');
});

test('searchWorld asks every source in parallel and survives a failing one', async () => {
	const calls = [];
	const json = (body) => ({ ok: true, status: 200, json: async () => body, headers: new Map() });
	const routes = [
		[/api\.openverse\.org/, () => json({ result_count: 1, results: [OPENVERSE] })],
		[/advancedsearch\.php/, () => json({ response: { numFound: 1, docs: [{ identifier: 'badpanda018', title: 'Brick City Ghosts', creator: 'Riding Alone', licenseurl: 'https://creativecommons.org/licenses/by/4.0/' }] } })],
		[/archive\.org\/metadata\//, () => json({ metadata: { title: 'Brick City Ghosts', creator: 'Riding Alone', licenseurl: 'https://creativecommons.org/licenses/by/4.0/', subject: ['lofi'], date: '2011-06-13' }, files: ARCHIVE_FILES, d1: 'ia903106.us.archive.org', dir: '/22/items/badpanda018' })],
		[/kind=json&url=.*ccmixter/, () => json([CCMIXTER])],
		[/itunes\.apple\.com\/search\?.*media=music/, () => json({ resultCount: 1, results: [ITUNES_SONG] })],
		[/itunes\.apple\.com\/search\?.*media=podcast/, () => json({ resultCount: 1, results: [ITUNES_SHOW] })],
		[/radio-browser\.info\/json\/stations/, () => json([STATION])]
	];
	const original = globalThis.fetch;
	globalThis.fetch = async (url) => {
		const text = String(url);
		calls.push(text);
		if (/ccmixter/.test(text) && /kind=json/.test(text)) throw new TypeError('Failed to fetch');
		for (const [pattern, reply] of routes) if (pattern.test(text)) return reply();
		throw new Error(`unexpected request ${text}`);
	};
	try {
		const updates = [];
		const out = await searchWorld('lofi', { country: 'KE', commercialOnly: true, onUpdate: (s) => updates.push(s) });
		assert.equal(out.status.openverse.state, 'done');
		assert.equal(out.status.openverse.count, 1);
		assert.equal(out.status.ccmixter.state, 'error');
		assert.match(out.status.ccmixter.error, /Failed to fetch/);
		assert.equal(out.status.archive.count, 2);
		assert.equal(out.status.itunes.count, 1);
		assert.equal(out.status.podcasts.count, 1);
		assert.equal(out.status.radio.count, 1);
		assert.equal(out.tracks.length, 4, 'openverse + 2 archive files + 1 preview');
		assert.equal(out.shows.length, 1);
		assert.equal(out.stations.length, 1);
		assert.equal(new Set(out.tracks.map((t) => t.id)).size, 4);
		assert.equal(updates.length, SOURCES.length);
		assert.ok(calls.some((c) => c.includes('country=KE')), 'the store region reaches iTunes');
		assert.ok(calls.some((c) => c.includes('license_type=commercial')), 'Openverse is asked for commercial-use licences');
		assert.ok(calls.some((c) => c.includes('lic%3Dby')), 'ccMixter is asked for CC BY (through the relay)');
	} finally {
		globalThis.fetch = original;
	}
});

test('searchWorld can be limited to some sources', async () => {
	const original = globalThis.fetch;
	globalThis.fetch = async (url) => {
		if (/api\.openverse\.org/.test(String(url))) return { ok: true, status: 200, json: async () => ({ result_count: 0, results: [] }), headers: new Map() };
		throw new Error('should not be called');
	};
	try {
		const out = await searchWorld('anything', { sources: ['openverse'] });
		assert.deepEqual(Object.keys(out.status), ['openverse']);
		assert.equal(out.tracks.length, 0);
	} finally {
		globalThis.fetch = original;
	}
});
