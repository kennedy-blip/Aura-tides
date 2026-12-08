// AURA-TIDES · "find a full-length version".
//
// A commercial song can only be played here as a 30-second preview.  The open catalogs often
// hold the same song in full — a cover, a live take, a public-domain original — so the preview
// is used as a query: the title alone (many recordings) and artist + title (the likely match),
// and the answers are ranked by how well title and artist agree.

const NOISE = /\b(feat|ft|featuring|with|remaster|remastered|remix|version|edit|mix|mono|stereo|live|explicit|clean|bonus|track|album|single|radio|original|extended|deluxe|anniversary|edition|vol|pt|part)\b/g;

/** Lower case, accents and punctuation removed, "(Remastered)" and the like dropped. */
export function normalizeTitle(text) {
	return String(text || '')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/\(.*?\)|\[.*?\]/g, ' ')
		.replace(/['’`]/g, '')
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, ' ')
		.replace(NOISE, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function tokens(text) {
	return normalizeTitle(text)
		.split(' ')
		.filter((word) => word.length > 1);
}

function firstArtist(artist) {
	return String(artist || '')
		.split(/,|&|\bfeat\.?\b|\bft\.?\b|\band\b|\bwith\b/i)[0]
		.replace(/\s+/g, ' ')
		.trim();
}

function short(text, max = 6) {
	return tokens(text).slice(0, max).join(' ');
}

/** The searches run for one preview: [artist + title, title]. */
export function fullVersionQueries(preview) {
	const title = short(preview && preview.title);
	const artist = short(firstArtist(preview && preview.artist), 3);
	if (!title) return artist ? [artist] : [];
	return [...new Set([artist ? `${artist} ${title}` : '', title].filter(Boolean))];
}

/** How well a candidate recording answers the preview: 0…1 (title 70 %, artist 30 %). */
export function matchScore(preview, candidate) {
	const a = tokens(preview && preview.title);
	const b = tokens(candidate && candidate.title);
	if (!a.length || !b.length) return 0;
	const shared = a.filter((word) => b.includes(word)).length;
	const title = shared / Math.max(a.length, b.length);
	const pa = tokens(preview && preview.artist);
	const pb = tokens(candidate && candidate.artist);
	const artist = pa.length && pb.length ? pa.filter((word) => pb.includes(word)).length / Math.max(pa.length, pb.length) : 0;
	return title * 0.7 + artist * 0.3;
}

/** Full-length candidates, best match first, without duplicates or previews. */
export function rankFullVersions(preview, tracks, { min = 0.5, limit = 24 } = {}) {
	const seen = new Set();
	const scored = [];
	for (const track of tracks || []) {
		if (!track || !track.id || seen.has(track.id) || track.preview || track.live || track.kind === 'radio' || track.kind === 'episode') continue;
		seen.add(track.id);
		const score = matchScore(preview, track);
		if (score >= min) scored.push({ track, score });
	}
	return scored.sort((x, y) => y.score - x.score).slice(0, limit).map((entry) => entry.track);
}
