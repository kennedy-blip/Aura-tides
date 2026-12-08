// The full-length source (Heritage), "find a full-length version", the offline rules and the
// addresses handed to the Android download service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { heritageQuery, isHeritageDate, searchHeritage, HERITAGE_LAST_YEAR, HERITAGE_LICENSE } from '../../src/lib/sources/heritage.js';
import { pickAudioFiles } from '../../src/lib/sources/archive.js';
import { normalizeTitle, fullVersionQueries, matchScore, rankFullVersions } from '../../src/lib/sources/fullversion.js';
import { offlineBlocked } from '../../src/lib/stores/offline.js';
import { downloadUrls } from '../../src/lib/stores/downloads.js';
import { settings } from '../../src/lib/stores/settings.js';

const HERITAGE_DOC = { identifier: 'MamieSmithHerJazzHounds', title: 'Crazy Blues', creator: 'Mamie Smith & Her Jazz Hounds', date: '1920-01-01T00:00:00Z', downloads: 57299, subject: ['Blues'] };
const HERITAGE_META = {
	metadata: { identifier: 'MamieSmithHerJazzHounds', title: 'Crazy Blues', creator: 'Mamie Smith & Her Jazz Hounds', date: '1920-00-00 00:00:00', collection: ['78rpm', 'audio_music'], subject: ['Blues', 'Acoustic Era'] },
	files: [
		{ name: 'MamieSmithHerJazzHounds-CrazyBlues.mp3', source: 'original', format: 'VBR MP3', creator: 'Mamie Smith & Her Jazz Hounds', album: 'Okeh-4169', title: 'Crazy Blues (1920)', length: '03:30', size: '3376778', track: '1/1' },
		{ name: 'MamieSmithHerJazzHounds-CrazyBlues_64kb.mp3', source: 'derivative', format: '64Kbps MP3', original: 'MamieSmithHerJazzHounds-CrazyBlues.mp3', length: '03:30', size: '1687846' },
		{ name: '__ia_thumb.jpg', source: 'original', format: 'Item Tile', size: '3287' }
	],
	d1: 'dn801204.us.archive.org',
	dir: '/0/items/MamieSmithHerJazzHounds'
};

test('Heritage: only recordings published before 1926 are public domain in the US', () => {
	assert.equal(HERITAGE_LAST_YEAR, 1925);
	assert.equal(isHeritageDate('1925-12-31'), true);
	assert.equal(isHeritageDate('1920-01-01T00:00:00Z'), true);
	assert.equal(isHeritageDate('1899'), true);
	assert.equal(isHeritageDate('1926-01-01'), false);
	assert.equal(isHeritageDate(''), false);
	assert.equal(isHeritageDate('not a date'), false);
	const query = heritageQuery('crazy blues');
	assert.match(query, /collection:78rpm/);
	assert.match(query, /date:\[1880-01-01 TO 1925-12-31\]/);
	assert.match(query, /title:\("crazy" AND "blues"\)/);
	assert.match(heritageQuery(''), /^mediatype:audio AND collection:78rpm AND date:/);
});

test('Heritage: full-length tracks, labelled public domain; an item dated too late is left out', async () => {
	const calls = [];
	const original = globalThis.fetch;
	globalThis.fetch = async (url) => {
		const text = String(url);
		calls.push(text);
		const json = (body) => ({ ok: true, status: 200, json: async () => body, headers: new Map() });
		if (/advancedsearch\.php/.test(text)) {
			return json({ response: { numFound: 2, docs: [HERITAGE_DOC, { identifier: 'too-new', date: '1926-03-01T00:00:00Z' }] } });
		}
		if (/archive\.org\/metadata\/MamieSmithHerJazzHounds/.test(text)) return json(HERITAGE_META);
		throw new Error(`unexpected request ${text}`);
	};
	try {
		const out = await searchHeritage('crazy blues', { limit: 6, items: 5 });
		assert.equal(out.total, 2);
		assert.equal(out.tracks.length, 1, 'one file per recording: the best format');
		const track = out.tracks[0];
		assert.match(track.id, /^ia-MamieSmithHerJazzHounds-/);
		assert.equal(track.title, 'Crazy Blues (1920)');
		assert.equal(track.artist, 'Mamie Smith & Her Jazz Hounds');
		assert.equal(track.duration, 210);
		assert.equal(track.license, HERITAGE_LICENSE);
		assert.equal(track.providerLabel, 'Internet Archive · 78 rpm');
		assert.equal(track.preview, false);
		assert.equal(track.downloadable, true);
		assert.ok(track.tags.includes('heritage'));
		assert.equal(track.files.lossy.src, 'https://dn801204.us.archive.org/0/items/MamieSmithHerJazzHounds/MamieSmithHerJazzHounds-CrazyBlues.mp3');
		assert.deepEqual(track.files.lossy.alternates, ['https://archive.org/download/MamieSmithHerJazzHounds/MamieSmithHerJazzHounds-CrazyBlues.mp3']);
		assert.equal(calls.filter((c) => /metadata/.test(c)).length, 1, 'the item dated 1926 is never opened');
		assert.ok(calls[0].includes('collection%3A78rpm'), 'the search is scoped to the 78 rpm collection');
	} finally {
		globalThis.fetch = original;
	}
});

test('Internet Archive: a 64 kbps MP3 derivative is used when it is the only MP3', () => {
	const picked = pickAudioFiles([{ name: 'a.ogg', format: 'Ogg Vorbis', size: '10' }, { name: 'a_64kb.mp3', format: '64Kbps MP3', original: 'a.ogg', size: '20' }]);
	assert.equal(picked.length, 1);
	assert.equal(picked[0].file.name, 'a_64kb.mp3');
	assert.equal(picked[0].spec.codec, 'MP3');
});

test('find a full-length version: queries and ranking', () => {
	assert.equal(normalizeTitle('Yellow (Remastered 2011)'), 'yellow');
	assert.equal(normalizeTitle('Café del Mar — Live [2020]'), 'cafe del mar');
	assert.deepEqual(fullVersionQueries({ title: 'Crazy Blues (Remastered)', artist: 'Mamie Smith & Her Jazz Hounds' }), ['mamie smith crazy blues', 'crazy blues']);
	assert.deepEqual(fullVersionQueries({ title: 'Yellow', artist: 'Coldplay' }), ['coldplay yellow', 'yellow']);
	assert.deepEqual(fullVersionQueries({ title: '', artist: 'Coldplay' }), ['coldplay']);

	const preview = { title: 'Crazy Blues', artist: 'Mamie Smith & Her Jazz Hounds', preview: true };
	const same = { id: 'a', title: 'Crazy Blues (1920)', artist: 'Mamie Smith & Her Jazz Hounds' };
	const cover = { id: 'b', title: 'Crazy Blues', artist: 'Someone Else' };
	const other = { id: 'c', title: 'Sunny Side Up', artist: 'Mamie Smith' };
	assert.equal(matchScore(preview, same), 1);
	assert.equal(matchScore(preview, cover), 0.7);
	assert.ok(matchScore(preview, other) < 0.5, 'the same artist alone is not a match');
	assert.equal(matchScore(preview, { title: '', artist: '' }), 0);

	const ranked = rankFullVersions(preview, [other, cover, { ...preview, id: 'p' }, { ...same, id: 'a' }, { ...same, id: 'a' }, { ...same, id: 'e', kind: 'episode' }, { ...same, id: 'r', live: true, kind: 'radio' }]);
	assert.deepEqual(ranked.map((t) => t.id), ['a', 'b'], 'the exact match first, then the cover; no previews, episodes, radio or duplicates');
});

test('offline: what may play without a connection', () => {
	const world = { source: 'world' };
	const catalog = { source: 'catalog' };
	const imported = { source: 'import' };
	assert.equal(offlineBlocked(world, { stored: true, offlineMode: true, native: true }), false, 'a downloaded track always plays');
	assert.equal(offlineBlocked(world, { offlineMode: true, native: true }), true, 'offline mode: a worldwide track needs its download');
	assert.equal(offlineBlocked(catalog, { offlineMode: true, native: true }), false, 'the bundled catalog is inside the app');
	assert.equal(offlineBlocked(catalog, { offlineMode: true, native: false }), true, 'on the web only downloads are guaranteed');
	assert.equal(offlineBlocked(imported, { offlineMode: true, native: false }), false, 'the player explains a missing import itself');
	assert.equal(offlineBlocked(world, { online: false, native: false }), true, 'no connection: a worldwide track cannot stream');
	assert.equal(offlineBlocked(catalog, { online: false, native: false }), false, 'no connection: a catalog track may still be cached');
	assert.equal(offlineBlocked(world, {}), false);
	assert.equal(offlineBlocked(null, { offlineMode: true }), false);
});

test('the native downloader gets every address a file can be read from', () => {
	// Inside the app the API lives on another origin (the APK bakes its address in).
	settings.update((s) => ({ ...s, apiBase: 'https://api.example' }));
	try {
		const direct = downloadUrls({ source: 'world', kind: 'song' }, { src: 'https://host.example/a.mp3', via: 'direct', alternates: ['https://host.example/download/a.mp3'] });
		assert.equal(direct.length, 3);
		assert.equal(direct[0], 'https://host.example/a.mp3');
		assert.equal(direct[1], 'https://host.example/download/a.mp3');
		assert.match(direct[2], /^https:\/\/api\.example\/api\/proxy\?kind=audio&url=/, 'the relay is the last resort');

		const relayed = downloadUrls({ source: 'world' }, { src: 'https://api.example/api/proxy?kind=audio&url=https%3A%2F%2Fhost.example%2Fb.mp3', via: 'proxy', upstream: 'https://host.example/b.mp3' });
		assert.equal(relayed.length, 1, 'a relayed file is read through the relay once');
		assert.match(relayed[0], /^https:\/\/api\.example\/api\/proxy\?kind=audio&url=/);

		assert.deepEqual(downloadUrls({ source: 'catalog' }, { src: 'catalog/audio/t01.mp3', via: 'direct' }), [], 'a bundled file is not downloaded');
		assert.deepEqual(downloadUrls({ source: 'world' }, { src: 'http://plain.example/c.mp3', via: 'direct' }), ['http://plain.example/c.mp3'], 'plain http is left to the service, which has no CORS to respect');
	} finally {
		settings.update((s) => ({ ...s, apiBase: '' }));
	}
	// On the web the relay is same-origin (a relative address the service cannot use).
	assert.equal(downloadUrls({ source: 'world' }, { src: 'https://host.example/a.mp3', via: 'direct' }).length, 1);
});
