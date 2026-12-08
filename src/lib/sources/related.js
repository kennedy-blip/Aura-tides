// AURA-TIDES · related searches — what to try next, derived from what the sources returned
// (artists, genres, tags, releases, shows, countries).  No extra request, no tracking.

const GENERIC = new Set([
	'the', 'and', 'for', 'with', 'from', 'feat', 'ft', 'official', 'video', 'audio', 'music', 'song', 'track', 'full',
	'version', 'remix', 'live', 'radio', 'podcast', 'episode', 'mix', 'vol', 'part', 'single', 'sound', 'loop', 'instrumental',
	'worldwide', 'openverse', 'ccmixter', 'internet archive', 'jamendo', 'freesound', 'wikimedia commons', 'pop'
]);

const NOT_AN_ALBUM = /^(single|sound|ccmixter|live radio|podcast|internet archive|openverse)$/i;

function tally(values) {
	const counts = new Map();
	for (const value of values) {
		const text = String(value || '').trim();
		if (text) counts.set(text, (counts.get(text) || 0) + 1);
	}
	return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * @param {string} query the search that produced the results
 * @param {{tracks?: object[], shows?: object[], stations?: object[]}} results
 * @returns {{label: string, query: string, kind: string}[]}
 */
export function relatedSearches(query, results = {}, { limit = 8 } = {}) {
	const q = String(query || '').trim().toLowerCase();
	const seen = new Set([q]);
	const out = [];
	const add = (label, kind) => {
		const text = String(label || '').trim().replace(/\s+/g, ' ');
		const key = text.toLowerCase();
		if (!text || text.length < 3 || text.length > 44 || seen.has(key)) return;
		if (GENERIC.has(key)) return;
		seen.add(key);
		out.push({ label: text, query: text, kind });
	};

	const tracks = results.tracks || [];
	const artists = tally(tracks.map((t) => t.artist));
	for (const [name, count] of artists.slice(0, 4)) if (count >= 1) add(name, 'artist');
	for (const [name] of tally(tracks.map((t) => t.album).filter((a) => a && !NOT_AN_ALBUM.test(a))).slice(0, 3)) add(name, 'release');
	for (const [name] of tally(tracks.flatMap((t) => [t.genre, ...(t.tags || [])])).slice(0, 6)) add(name.replace(/_/g, ' '), 'genre');
	for (const show of (results.shows || []).slice(0, 3)) add(show.title, 'podcast');
	for (const [name] of tally((results.stations || []).map((s) => s.albumKey)).slice(0, 2)) add(`${name} radio`, 'radio');
	if (q) {
		add(`${q} podcast`, 'podcast');
		add(`${q} radio`, 'radio');
	}
	return out.slice(0, limit);
}

/** "3 days ago" for a date string; '' when unknown. */
export function timeAgo(value, now = Date.now()) {
	const ts = Date.parse(value);
	if (!Number.isFinite(ts)) return '';
	const seconds = Math.max(0, Math.round((now - ts) / 1000));
	if (seconds < 90) return 'just now';
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 36) return `${hours} h ago`;
	const days = Math.round(hours / 24);
	if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
	const months = Math.round(days / 30);
	if (months < 12) return `${months} mo ago`;
	return `${Math.round(months / 12)} yr ago`;
}
