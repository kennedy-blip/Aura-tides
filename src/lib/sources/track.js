// AURA-TIDES · the track shape every worldwide source is mapped to.
//
// A worldwide track is a normal catalog track (the player, queue, rooms and downloads all
// understand it) plus provenance: where it came from, under which licence, and how its bytes
// are reached (`via`: 'direct' or 'proxy').

const PALETTES = [
	['#1b2333', '#27344d', '#35486a', '#4a6391'],
	['#2a1b33', '#40274d', '#5a356a', '#7a4a91'],
	['#1b2f33', '#27454d', '#35606a', '#4a8791'],
	['#33261b', '#4d3a27', '#6a5235', '#91704a'],
	['#1b3326', '#274d39', '#356a4e', '#4a9169'],
	['#331b24', '#4d2735', '#6a3548', '#914a62'],
	['#1b1f33', '#272c4d', '#353e6a', '#4a5791'],
	['#2f331b', '#454d27', '#5f6a35', '#86914a']
];

/** FNV-1a, base 36: a short stable id for anything that only has a name or a URL. */
export function hashId(text) {
	let h = 2166136261;
	const s = String(text || '');
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0).toString(36);
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text) {
	return String(text || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
		const lower = code.toLowerCase();
		if (lower[0] === '#') {
			const n = lower[1] === 'x' ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
			return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
		}
		return NAMED_ENTITIES[lower] ?? whole;
	});
}

/** Tags out, entities decoded, whitespace collapsed, length capped. */
export function cleanText(text, max = 240) {
	const out = decodeEntities(String(text || '').replace(/<[^>]*>/g, ' '))
		.replace(/\s+/g, ' ')
		.trim();
	return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

/** Seconds from a number, "509.22", "4:43" or "1:02:03". */
export function parseDuration(value) {
	if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0;
	const text = String(value || '').trim();
	if (!text) return 0;
	if (/^\d+(\.\d+)?$/.test(text)) return parseFloat(text);
	const parts = text.split(':').map(Number);
	if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
	return parts.reduce((total, n) => total * 60 + n, 0);
}

/** Bytes from a number or a human string such as " (10.80MB)". */
export function parseSize(value) {
	if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
	const match = String(value || '').match(/([\d.]+)\s*(GB|MB|KB|B)?/i);
	if (!match) return 0;
	const scale = { B: 1, KB: 1024, MB: 1048576, GB: 1073741824 }[(match[2] || 'B').toUpperCase()];
	return Math.round(parseFloat(match[1]) * scale);
}

export function yearOf(value) {
	const year = Number(String(value || '').slice(0, 4));
	return year >= 1900 && year <= 2100 ? year : 0;
}

/** Openverse licence slugs → the short label shown on the row. */
export function licenseLabel(license, version) {
	const slug = String(license || '').trim().toLowerCase();
	if (!slug) return 'Rights reserved by the source';
	if (slug === 'cc0' || slug === 'zero') return `CC0${version ? ` ${version}` : ''}`;
	if (slug === 'pdm') return 'Public Domain Mark';
	if (/^(by|sampling)/.test(slug)) return `CC ${slug.toUpperCase()}${version ? ` ${version}` : ''}`;
	return slug.toUpperCase();
}

export function paletteFor(seed) {
	return PALETTES[parseInt(hashId(seed), 36) % PALETTES.length];
}

export function estimateBytes(seconds, bitrateKbps) {
	const rate = Number(bitrateKbps) > 0 ? Number(bitrateKbps) : 192;
	return Math.round((Number(seconds) || 0) * rate * 125);
}

const MIME_BY_EXTENSION = {
	mp3: 'audio/mpeg',
	mp32: 'audio/mpeg',
	mp31: 'audio/mpeg',
	ogg: 'audio/ogg',
	oga: 'audio/ogg',
	opus: 'audio/ogg',
	flac: 'audio/flac',
	wav: 'audio/wav',
	m4a: 'audio/mp4',
	aac: 'audio/aac',
	mp4: 'audio/mp4',
	webm: 'audio/webm'
};

export function mimeFor(name, fallback = 'audio/mpeg') {
	const ext = String(name || '').split('?')[0].split('.').pop().toLowerCase();
	return MIME_BY_EXTENSION[ext] || fallback;
}

/**
 * Build a worldwide track.
 * @param {object} f
 * @param {string} f.id          namespaced id (`ov-…`, `ia-…`, `cc-…`, `it-…`, `pod-…`, `rb-…`)
 * @param {string} f.src         the URL to play (direct, or already a proxy URL)
 * @param {string} [f.upstream]  the upstream URL when `via` is 'proxy'
 */
export function worldTrack(f) {
	const artist = cleanText(f.artist, 120) || 'Unknown artist';
	const title = cleanText(f.title, 160) || 'Untitled';
	const file = {
		src: f.src,
		mime: f.mime || 'audio/mpeg',
		codec: f.codec || 'Audio',
		bytes: Number(f.bytes) || 0,
		via: f.via === 'proxy' ? 'proxy' : 'direct'
	};
	if (f.upstream) file.upstream = f.upstream;
	return {
		id: f.id,
		title,
		artist,
		album: cleanText(f.album, 160) || 'Single',
		albumId: `world:${f.albumKey || f.id}`,
		artistId: `world:${hashId(artist)}`,
		genre: cleanText(f.genre, 60) || 'Worldwide',
		year: Number(f.year) || 0,
		moods: [],
		explicit: Boolean(f.explicit),
		duration: Math.round((Number(f.duration) || 0) * 1000) / 1000,
		bpm: Number(f.bpm) || 0,
		tempoConfidence: 0,
		firstBeat: 0,
		key: -1,
		mode: false,
		keyConfidence: 0,
		vocalScore: 0,
		lufs: -14,
		features: null,
		files: { lossy: file },
		hasLyrics: false,
		vocal: false,
		license: f.license || 'Rights reserved by the source',
		licenseUrl: f.licenseUrl || '',
		source: 'world',
		provider: f.provider || 'world',
		providerLabel: f.providerLabel || 'Worldwide',
		sourceUrl: f.sourceUrl || '',
		attribution: f.attribution || '',
		artwork: f.artwork || '',
		palette: paletteFor(f.id),
		kind: f.kind || 'song', // song | episode | radio | sound
		live: Boolean(f.live),
		preview: Boolean(f.preview),
		downloadable: f.downloadable !== false && !f.live && !f.preview,
		tags: (f.tags || []).map((t) => cleanText(t, 40)).filter(Boolean).slice(0, 12),
		publishedAt: f.publishedAt || ''
	};
}

export function isWorldTrack(track) {
	return Boolean(track && track.source === 'world');
}
