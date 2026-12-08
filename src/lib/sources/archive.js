// AURA-TIDES · Internet Archive — full-length, openly licensed audio (netlabels, CC releases,
// public-domain recordings).  One search finds the items, one metadata call per item lists
// its audio files; the bytes are read straight from the item's data node.
import { getJson } from './net.js';
import { worldTrack, cleanText, parseDuration, yearOf, hashId } from './track.js';

const SEARCH = 'https://archive.org/advancedsearch.php';
const METADATA = 'https://archive.org/metadata/';

// Best format first: a small file that every browser decodes, then the open codecs.
const FORMATS = [
	{ format: 'VBR MP3', mime: 'audio/mpeg', codec: 'MP3', rank: 0 },
	{ format: 'MP3', mime: 'audio/mpeg', codec: 'MP3', rank: 1 },
	{ format: '64Kbps MP3', mime: 'audio/mpeg', codec: 'MP3', rank: 1.5 },
	{ format: 'Ogg Vorbis', mime: 'audio/ogg', codec: 'Vorbis', rank: 2 },
	{ format: 'Flac', mime: 'audio/flac', codec: 'FLAC', rank: 3 },
	{ format: '24bit Flac', mime: 'audio/flac', codec: 'FLAC 24-bit', rank: 4 },
	{ format: 'WAVE', mime: 'audio/wav', codec: 'WAV', rank: 5 },
	{ format: 'Apple Lossless Audio', mime: 'audio/mp4', codec: 'ALAC', rank: 6 },
	{ format: 'AIFF', mime: 'audio/aiff', codec: 'AIFF', rank: 7 }
];

const first = (value) => (Array.isArray(value) ? value[0] : value);
const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);

export function archiveQuery(query) {
	const words = String(query || '')
		.replace(/["()\\:]/g, ' ')
		.split(/\s+/)
		.filter((w) => w.length > 1)
		.slice(0, 6);
	const text = words.map((w) => `"${w}"`).join(' AND ');
	const scope = text ? ` AND (title:(${text}) OR creator:(${text}) OR subject:(${text}))` : '';
	return `mediatype:audio AND licenseurl:* AND NOT collection:(librivoxaudio OR oldtimeradio OR podcasts)${scope}`;
}

/** `https://creativecommons.org/licenses/by-nc/4.0/` → "CC BY-NC 4.0". */
export function licenseFromUrl(url) {
	const text = String(url || '');
	const cc = text.match(/creativecommons\.org\/licenses\/([a-z-]+)\/([\d.]+)/i);
	if (cc) return `CC ${cc[1].toUpperCase()} ${cc[2]}`;
	if (/publicdomain\/zero/i.test(text)) return 'CC0';
	if (/publicdomain\/mark/i.test(text)) return 'Public Domain Mark';
	return text ? 'See the source page' : 'Rights reserved by the source';
}

/** True for licences that allow commercial reuse (CC BY, CC BY-SA, CC0, public domain). */
export function licenseAllowsCommercialUse(url) {
	const text = String(url || '');
	if (/\/(by-nc|by-nd|sampling)/i.test(text)) return false;
	return /creativecommons\.org\/(licenses\/(by|by-sa)\/|publicdomain\/)/i.test(text);
}

function encodePath(name) {
	return String(name)
		.split('/')
		.map(encodeURIComponent)
		.join('/');
}

/** The data node that actually serves an item's files. */
export function itemServer(meta) {
	const workable = (meta.workable && meta.workable[0]) || (meta.alternate_locations && meta.alternate_locations.workable && meta.alternate_locations.workable[0]);
	return (workable && workable.server) || meta.d1 || meta.server || 'archive.org';
}

function trackNumber(file) {
	const n = parseInt(String(file.track || '').split('/')[0], 10);
	return Number.isFinite(n) ? n : 1e9;
}

/** One playable file per recording (the best format), in track order. */
export function pickAudioFiles(files) {
	const best = new Map();
	for (const file of files) {
		const spec = FORMATS.find((f) => f.format.toLowerCase() === String(file.format || '').toLowerCase());
		if (!spec || !file.name) continue;
		const base = String(file.original || file.name).replace(/\.[^.]+$/, '');
		const current = best.get(base);
		if (!current || spec.rank < current.rank) best.set(base, { file, spec, rank: spec.rank });
	}
	return [...best.values()].sort((a, b) => trackNumber(a.file) - trackNumber(b.file) || String(a.file.name).localeCompare(String(b.file.name)));
}

export function archiveFileToTrack(info, { file, spec }) {
	const track = worldTrack({
		id: `ia-${info.identifier}-${hashId(file.name)}`,
		title: file.title || String(file.name).replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '),
		artist: file.artist || info.creator,
		album: file.album || info.title,
		albumKey: info.identifier,
		genre: info.subjects[0] || 'Internet Archive',
		year: yearOf(file.date || info.date),
		duration: parseDuration(file.length),
		src: `https://${info.server}${info.dir}/${encodePath(file.name)}`,
		mime: spec.mime,
		codec: spec.codec,
		bytes: Number(file.size) || 0,
		via: 'direct',
		license: info.licenseLabel || licenseFromUrl(info.licenseUrl),
		licenseUrl: info.licenseUrl,
		provider: 'archive',
		providerLabel: 'Internet Archive',
		sourceUrl: `https://archive.org/details/${info.identifier}`,
		artwork: `https://archive.org/services/img/${info.identifier}`,
		tags: info.subjects,
		kind: 'song'
	});
	// Second chance when a data node refuses a browser read: archive.org's own redirect.
	track.files.lossy.alternates = [`https://archive.org/download/${info.identifier}/${encodePath(file.name)}`];
	return track;
}

/** All tracks of one item (an album / release). */
export async function loadArchiveItem(identifier, { doc = null, signal, limit = 60, commercialOnly = false, license = '' } = {}) {
	const meta = await getJson(`${METADATA}${encodeURIComponent(identifier)}`, { signal, timeout: 12000 });
	const item = (meta && meta.metadata) || {};
	const licenseUrl = first(item.licenseurl) || (doc && first(doc.licenseurl)) || '';
	const info = {
		identifier,
		title: cleanText(first(item.title) || (doc && first(doc.title)) || identifier, 160),
		creator: cleanText(first(item.creator) || (doc && first(doc.creator)) || 'Unknown artist', 120),
		licenseUrl,
		licenseLabel: license,
		date: first(item.date) || first(item.publicdate) || (doc && first(doc.date)) || '',
		subjects: list(item.subject || (doc && doc.subject)).map((s) => cleanText(s, 40)).filter(Boolean).slice(0, 12),
		server: itemServer(meta || {}),
		dir: meta.dir || `/items/${identifier}`
	};
	const tracks = commercialOnly && !licenseAllowsCommercialUse(licenseUrl) ? [] : pickAudioFiles((meta && meta.files) || []).slice(0, limit).map((entry) => archiveFileToTrack(info, entry));
	return { info, tracks };
}

/** @returns {Promise<{tracks: object[], items: object[], total: number}>} */
export async function searchArchive(query, { limit = 12, items = 5, signal, commercialOnly = false } = {}) {
	const params = new URLSearchParams();
	params.set('q', archiveQuery(query));
	for (const field of ['identifier', 'title', 'creator', 'licenseurl', 'downloads', 'date', 'subject']) params.append('fl[]', field);
	params.set('rows', String(items));
	params.set('output', 'json');
	params.append('sort[]', 'downloads desc');
	const data = await getJson(`${SEARCH}?${params}`, { signal, timeout: 12000 });
	const response = (data && data.response) || {};
	const docs = (response.docs || []).filter((d) => d && d.identifier);
	const perItem = Math.max(1, Math.ceil(limit / Math.max(1, docs.length)));
	const loaded = await Promise.all(
		docs.map((doc) =>
			loadArchiveItem(doc.identifier, { doc, signal, limit: perItem, commercialOnly }).catch(() => ({ info: { identifier: doc.identifier, title: doc.identifier }, tracks: [] }))
		)
	);
	const found = loaded.filter((entry) => entry.tracks.length);
	return { tracks: found.flatMap((entry) => entry.tracks).slice(0, limit), items: found.map((entry) => entry.info), total: Number(response.numFound) || 0 };
}
