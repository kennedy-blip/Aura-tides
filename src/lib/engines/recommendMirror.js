// AURA-TIDES · recommendation / radio / search mirror  (pure ES2024, no DOM)
//
// Offline twin of python_tides/recommendation_engine.py.  The two implementations use only
// IEEE-754 basic arithmetic (+ − × ÷ and sqrt) on identically ordered inputs, so the results
// are bit-identical.  src/lib/engines/parity.js (Runtime Inspector) and
// tests/unit/recommend-parity.test.js check this mirror against the golden vectors that the
// Python engine emits with `--emit-golden`.
//
// Everything is explainable: a pick is a weighted nearest neighbour over eight transparent
// audio features, and explain() turns the winning dimension into a sentence the AURA-DJ speaks.

export const FEATURE_KEYS = [
	'energy',
	'danceability',
	'valence',
	'acousticness',
	'instrumentalness',
	'tempo',
	'loudness',
	'mode'
];
export const EXPLAIN_KEYS = ['energy', 'danceability', 'valence', 'tempo', 'acousticness', 'instrumentalness'];
export const DIMENSION_PHRASES = {
	energy: ['more energy', 'a calmer lift'],
	danceability: ['more bounce', 'a straighter pulse'],
	valence: ['a brighter mood', 'a darker turn'],
	tempo: ['a faster pulse', 'a slower pulse'],
	acousticness: ['a more organic texture', 'a more synthetic edge'],
	instrumentalness: ['more instrumental space', 'more voice up front']
};
export const FEATURE_LABELS = {
	energy: 'Energy',
	danceability: 'Danceability',
	valence: 'Valence',
	acousticness: 'Acousticness',
	instrumentalness: 'Instrumentalness',
	tempo: 'Tempo',
	loudness: 'Loudness',
	mode: 'Major / minor'
};
export const DAY_MS = 86400000.0;

// --------------------------------------------------------------------------- helpers
export function clamp01(x) {
	return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

/** Python round(x, digits) for digits >= 1: nearest decimal, ties to even (ties are not dyadic). */
export function roundDecimal(x, digits) {
	return Number(x.toFixed(digits));
}

export function trackVector(track) {
	const f = track.features || {};
	const out = new Array(FEATURE_KEYS.length);
	for (let j = 0; j < FEATURE_KEYS.length; j++) {
		const v = f[FEATURE_KEYS[j]];
		out[j] = clamp01(v === undefined || v === null ? 0.0 : Number(v));
	}
	return out;
}

export function dist2(a, b) {
	let s = 0.0;
	for (let j = 0; j < a.length; j++) {
		const d = a[j] - b[j];
		s += d * d;
	}
	return s;
}

export function distance(a, b, weights) {
	let s = 0.0;
	for (let j = 0; j < a.length; j++) {
		const d = (a[j] - b[j]) * weights[j];
		s += d * d;
	}
	return Math.sqrt(s);
}

export function similarity(a, b, weights) {
	return 1.0 / (1.0 + distance(a, b, weights));
}

export function normalizeText(s) {
	const lower = String(s).toLowerCase();
	let out = '';
	for (let i = 0; i < lower.length; i++) {
		const c = lower[i];
		out += (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ? c : ' ';
	}
	return out.split(' ').filter((w) => w.length > 0).join(' ');
}

export function levenshtein(a, b) {
	if (a === b) return 0;
	const la = a.length;
	const lb = b.length;
	if (la === 0) return lb;
	if (lb === 0) return la;
	let prev = new Array(lb + 1);
	for (let j = 0; j <= lb; j++) prev[j] = j;
	for (let i = 1; i <= la; i++) {
		const cur = new Array(lb + 1);
		cur[0] = i;
		const ca = a[i - 1];
		for (let j = 1; j <= lb; j++) {
			const cost = ca === b[j - 1] ? 0 : 1;
			cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
		}
		prev = cur;
	}
	return prev[lb];
}

/** 32-bit linear congruential generator — identical to the Python reference. */
export function* lcg(seed) {
	let state = seed & 0xffffffff;
	for (;;) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		yield state / 4294967296.0;
	}
}

// --------------------------------------------------------------------------- taste profile
/** Transparent taste profile: recency- and completion-weighted feature averages. */
export function tasteProfile(tracksById, history, likedIds, nowMs, overrides) {
	const acc = new Array(8).fill(0.0);
	let wsum = 0.0;
	const counts = {};
	const liked = new Set(likedIds || []);
	const get = (id) => (tracksById instanceof Map ? tracksById.get(id) : tracksById[id]);
	for (const h of history || []) {
		const tr = get(h.trackId);
		if (!tr) continue;
		const v = trackVector(tr);
		let durMs = Number(tr.duration || 0.0) * 1000.0;
		if (durMs < 1.0) durMs = 1.0;
		const completion = clamp01(Number(h.msPlayed || 0.0) / durMs);
		let ageDays = (nowMs - Number(h.ts === undefined || h.ts === null ? nowMs : h.ts)) / DAY_MS;
		if (ageDays < 0.0) ageDays = 0.0;
		const recency = 1.0 / (1.0 + ageDays / 30.0);
		const w = (0.25 + 0.75 * completion) * recency * (liked.has(tr.id) ? 2.0 : 1.0);
		for (let j = 0; j < 8; j++) acc[j] += v[j] * w;
		wsum += w;
		counts[tr.id] = (counts[tr.id] || 0) + 1;
	}
	const seenLiked = new Set();
	for (const tid of likedIds || []) {
		if (seenLiked.has(tid)) continue;
		seenLiked.add(tid);
		if (tid in counts) continue;
		const tr = get(tid);
		if (!tr) continue;
		const v = trackVector(tr);
		for (let j = 0; j < 8; j++) acc[j] += v[j];
		wsum += 1.0;
	}
	const target = wsum <= 0.0 ? new Array(8).fill(0.5) : acc.map((a) => a / wsum);
	const edited = [];
	if (overrides) {
		for (let j = 0; j < FEATURE_KEYS.length; j++) {
			const k = FEATURE_KEYS[j];
			if (k in overrides && overrides[k] !== null && overrides[k] !== undefined) {
				target[j] = clamp01(Number(overrides[k]));
				edited.push(k);
			}
		}
	}
	return {
		target,
		weights: new Array(8).fill(1.0),
		plays: (history || []).length,
		liked: liked.size,
		edited,
		counts
	};
}

/** Apply one-tap steering chips ('energy', 'chill', 'bright', 'dance') to the profile target. */
export function steeredTarget(profile, steer) {
	const t = profile.target.slice();
	if (!steer) return t;
	const deltas = { energy: 0.0, danceability: 0.0, valence: 0.0, tempo: 0.0 };
	if (steer === 'energy') {
		deltas.energy = 0.35;
		deltas.tempo = 0.08;
	} else if (steer === 'chill') {
		deltas.energy = -0.35;
		deltas.tempo = -0.1;
		deltas.valence = 0.05;
	} else if (steer === 'bright') {
		deltas.valence = 0.35;
	} else if (steer === 'dance') {
		deltas.danceability = 0.35;
	}
	for (let j = 0; j < FEATURE_KEYS.length; j++) {
		const k = FEATURE_KEYS[j];
		if (k in deltas) t[j] = clamp01(t[j] + deltas[k]);
	}
	return t;
}

// --------------------------------------------------------------------------- recommend / radio
/** k-NN over audio features: 60 % nearest seed, 40 % taste profile. */
export function recommend(tracks, seedIds, profile, k = 12, excludeIds = [], steer = null) {
	const byId = new Map(tracks.map((t) => [t.id, t]));
	const seeds = [];
	for (const s of seedIds || []) if (byId.has(s)) seeds.push(trackVector(byId.get(s)));
	const exclude = new Set(excludeIds || []);
	const target = steeredTarget(profile, steer);
	const out = [];
	for (const tr of tracks) {
		const tid = tr.id;
		if (exclude.has(tid)) continue;
		const v = trackVector(tr);
		const prof = similarity(v, target, profile.weights);
		let score;
		if (seeds.length) {
			let seedSim = 0.0;
			for (const sv of seeds) {
				const s = similarity(v, sv, profile.weights);
				if (s > seedSim) seedSim = s;
			}
			score = 0.6 * seedSim + 0.4 * prof;
		} else {
			score = prof;
		}
		out.push([score, tid]);
	}
	out.sort((p, q) => (p[0] !== q[0] ? q[0] - p[0] : p[1] < q[1] ? -1 : p[1] > q[1] ? 1 : 0));
	return out.slice(0, k).map(([score, id]) => ({ id, score }));
}

/** Infinite station seeded by a track / artist / playlist.  Recycles when exhausted. */
export function radio(tracks, seed, profile, playedIds = [], count = 10, steer = null) {
	const byId = new Map(tracks.map((t) => [t.id, t]));
	const kind = seed.type;
	const sid = seed.id;
	let seedIds;
	if (kind === 'track') {
		seedIds = byId.has(sid) ? [sid] : [];
	} else if (kind === 'artist') {
		seedIds = tracks.filter((t) => t.artistId === sid).map((t) => t.id);
	} else if (kind === 'playlist') {
		seedIds = (seed.trackIds || []).filter((i) => byId.has(i));
	} else {
		seedIds = [];
	}
	if (!seedIds.length) seedIds = tracks.length ? [tracks[0].id] : [];
	const seedVecs = seedIds.map((s) => trackVector(byId.get(s)));
	const played = new Set(playedIds || []);
	const playedArtists = new Set();
	for (const p of played) if (byId.has(p)) playedArtists.add(byId.get(p).artistId);
	const target = steeredTarget(profile, steer);
	const picks = [];
	const seen = new Set();
	let cycles = 0;
	while (picks.length < count && tracks.length) {
		let cands = tracks.filter((t) => !seen.has(t.id));
		if (!cands.length) {
			cycles += 1;
			const recent = new Set(picks.slice(-Math.max(3, Math.floor(picks.length / 2))).map((p) => p.id));
			for (const s of seedIds) recent.add(s);
			cands = tracks.filter((t) => !recent.has(t.id));
			if (!cands.length) cands = tracks.slice();
		}
		let best = null;
		for (const tr of cands) {
			const v = trackVector(tr);
			let seedSim = 0.0;
			for (const sv of seedVecs) {
				const s = similarity(v, sv, profile.weights);
				if (s > seedSim) seedSim = s;
			}
			const prof = similarity(v, target, profile.weights);
			const novel = playedArtists.has(tr.artistId) ? 0.0 : 0.05;
			const score = 0.55 * seedSim + 0.35 * prof + novel - 0.08 * cycles;
			if (best === null || score > best.score || (score === best.score && tr.id < best.tr.id)) {
				best = { tr, score };
			}
		}
		picks.push({ id: best.tr.id, score: best.score, cycle: cycles });
		seen.add(best.tr.id);
	}
	return picks;
}

// --------------------------------------------------------------------------- daily mixes / discovery
/** Deterministic k-means (mean-nearest init, farthest-point seeding, index tie-breaks). */
export function kmeans(vectors, k, iters = 12) {
	const n = vectors.length;
	const dim = vectors[0].length;
	let mean = new Array(dim).fill(0.0);
	for (const v of vectors) for (let j = 0; j < dim; j++) mean[j] += v[j];
	mean = mean.map((m) => m / n);
	let first = 0;
	let best = null;
	for (let i = 0; i < n; i++) {
		const d = dist2(vectors[i], mean);
		if (best === null || d < best[0] || (d === best[0] && i < best[1])) best = [d, i];
	}
	first = best[1];
	const centroids = [vectors[first].slice()];
	while (centroids.length < k) {
		let far = 0;
		let farKey = null;
		for (let i = 0; i < n; i++) {
			let d = null;
			for (const c of centroids) {
				const dc = dist2(vectors[i], c);
				if (d === null || dc < d) d = dc;
			}
			if (farKey === null || -d < farKey[0] || (-d === farKey[0] && i < farKey[1])) {
				farKey = [-d, i];
				far = i;
			}
		}
		centroids.push(vectors[far].slice());
	}
	const assign = new Array(n).fill(0);
	for (let it = 0; it < iters; it++) {
		let changed = false;
		for (let i = 0; i < n; i++) {
			const v = vectors[i];
			let bestC = 0;
			let bestKey = null;
			for (let c = 0; c < k; c++) {
				const d = dist2(v, centroids[c]);
				if (bestKey === null || d < bestKey[0] || (d === bestKey[0] && c < bestKey[1])) {
					bestKey = [d, c];
					bestC = c;
				}
			}
			if (bestC !== assign[i]) {
				assign[i] = bestC;
				changed = true;
			}
		}
		for (let c = 0; c < k; c++) {
			const members = [];
			for (let i = 0; i < n; i++) if (assign[i] === c) members.push(vectors[i]);
			if (members.length) {
				const cen = new Array(dim).fill(0.0);
				for (const m of members) for (let j = 0; j < dim; j++) cen[j] += m[j];
				centroids[c] = cen.map((x) => x / members.length);
			}
		}
		if (!changed) break;
	}
	return { assign, centroids };
}

export function vibeWord(energy, valence) {
	if (energy >= 0.6) return valence < 0.5 ? 'late-night drive' : 'euphoric lift';
	return valence < 0.5 ? 'after-hours haze' : 'slow-morning calm';
}

/** Cluster the engaged pool into 3–6 mixes; the day seed jitters the running order. */
export function dailyMixes(tracks, profile, engagedIds = [], daySeed = 20261208, size = 8, maxMixes = 6) {
	const engaged = new Set(engagedIds || []);
	let pool = tracks.filter((t) => engaged.has(t.id));
	if (pool.length < 12) pool = tracks.slice();
	if (pool.length < 3) return [];
	let k = Math.floor(pool.length / 4);
	if (k < 3) k = 3;
	if (k > maxMixes) k = maxMixes;
	const vectors = pool.map((t) => trackVector(t));
	const { assign, centroids } = kmeans(vectors, k);
	const rng = lcg(daySeed);
	const mixes = [];
	for (let c = 0; c < k; c++) {
		const members = [];
		for (let i = 0; i < pool.length; i++) if (assign[i] === c) members.push(pool[i]);
		if (members.length < 3) continue;
		const genres = {};
		for (const t of members) {
			const g = t.genre === undefined || t.genre === null ? '' : t.genre;
			genres[g] = (genres[g] || 0) + 1;
		}
		const genre = Object.keys(genres)
			.sort((a, b) => (genres[b] !== genres[a] ? genres[b] - genres[a] : a < b ? -1 : a > b ? 1 : 0))[0];
		const scored = [];
		for (const t of members) {
			const jitter = rng.next().value * 0.15;
			const s = similarity(trackVector(t), profile.target, profile.weights) + jitter;
			scored.push([s, t.id]);
		}
		scored.sort((p, q) => (p[0] !== q[0] ? q[0] - p[0] : p[1] < q[1] ? -1 : p[1] > q[1] ? 1 : 0));
		mixes.push({
			id: `daily-${mixes.length + 1}`,
			title: `Daily Mix ${mixes.length + 1}`,
			subtitle: `${genre} · ${vibeWord(centroids[c][0], centroids[c][2])}`,
			genre,
			trackIds: scored.slice(0, size).map(([, tid]) => tid),
			centroid: centroids[c].map((x) => roundDecimal(x, 4))
		});
	}
	return mixes;
}

/** Fresh picks: unplayed tracks near the taste profile, new artists first. */
export function discoverWeekly(tracks, profile, playedIds = [], daySeed = 20261208, size = 12) {
	const played = new Set(playedIds || []);
	const byId = new Map(tracks.map((t) => [t.id, t]));
	const playedArtists = new Set();
	for (const p of played) if (byId.has(p)) playedArtists.add(byId.get(p).artistId);
	const rng = lcg((daySeed ^ 0x5deece66) >>> 0);
	const scored = [];
	for (const t of tracks) {
		if (played.has(t.id)) continue;
		let s = similarity(trackVector(t), profile.target, profile.weights);
		if (!playedArtists.has(t.artistId)) s += 0.1;
		s += rng.next().value * 0.12;
		scored.push([s, t.id]);
	}
	scored.sort((p, q) => (p[0] !== q[0] ? q[0] - p[0] : p[1] < q[1] ? -1 : p[1] > q[1] ? 1 : 0));
	return scored.slice(0, size).map(([s, id]) => ({ id, score: s }));
}

/** Tracks played at least twice whose last play is older than three days. */
export function repeatRewind(tracks, history, nowMs, size = 12) {
	const byId = new Map(tracks.map((t) => [t.id, t]));
	const plays = new Map();
	const last = new Map();
	for (const h of history || []) {
		const tid = h.trackId;
		if (!byId.has(tid)) continue;
		plays.set(tid, (plays.get(tid) || 0) + 1);
		const ts = Number(h.ts || 0.0);
		if (!last.has(tid) || ts > last.get(tid)) last.set(tid, ts);
	}
	const rows = [];
	for (const [tid, n] of plays) {
		if (n >= 2 && nowMs - last.get(tid) >= 3.0 * DAY_MS) rows.push([-n, last.get(tid), tid]);
	}
	rows.sort((p, q) => (p[0] !== q[0] ? p[0] - q[0] : p[1] !== q[1] ? p[1] - q[1] : p[2] < q[2] ? -1 : p[2] > q[2] ? 1 : 0));
	return rows.slice(0, size).map(([n, ts, tid]) => ({ id: tid, plays: -n, lastPlayed: ts }));
}

// --------------------------------------------------------------------------- search
export function tokenScore(token, field) {
	if (!field) return 0.0;
	if (field === token) return 4.0;
	if (field.startsWith(token)) return 3.0;
	const words = field.split(' ');
	for (const w of words) if (w.startsWith(token)) return 2.0;
	if (field.includes(token)) return 1.0;
	if (token.length >= 4) {
		const maxd = token.length < 7 ? 1 : 2;
		let best = 99;
		for (const w of words) {
			if (Math.abs(w.length - token.length) > maxd) continue;
			const d = levenshtein(token, w);
			if (d < best) best = d;
		}
		if (best <= maxd) return 0.5;
	}
	return 0.0;
}

function scoreFields(tokens, fields) {
	let total = 0.0;
	for (const tok of tokens) {
		let best = 0.0;
		for (const [text, weight] of fields) {
			const s = tokenScore(tok, text) * weight;
			if (s > best) best = s;
		}
		if (best <= 0.0) return 0.0;
		total += best;
	}
	return total;
}

function passes(tr, filters) {
	if (!filters) return true;
	const g = filters.genre;
	if (g && normalizeText(tr.genre || '') !== normalizeText(g)) return false;
	const y = tr.year;
	if (filters.yearMin !== null && filters.yearMin !== undefined && (y === null || y === undefined || y < filters.yearMin)) {
		return false;
	}
	if (filters.yearMax !== null && filters.yearMax !== undefined && (y === null || y === undefined || y > filters.yearMax)) {
		return false;
	}
	const d = Number(tr.duration || 0.0);
	if (filters.durationMin !== null && filters.durationMin !== undefined && d < filters.durationMin) return false;
	if (filters.durationMax !== null && filters.durationMax !== undefined && d > filters.durationMax) return false;
	if (filters.explicitFree && tr.explicit) return false;
	return true;
}

const hasValue = (v) => v !== null && v !== undefined;

/** Instant search over tracks / albums / artists / playlists with typo tolerance. */
export function search(query, tracks, albums = [], artists = [], playlists = [], filters = null, limit = 60) {
	filters = filters || {};
	const tokens = normalizeText(query).split(' ').filter((t) => t.length > 0);
	const hasFilter = Boolean(
		filters.genre ||
			filters.explicitFree ||
			hasValue(filters.yearMin) ||
			hasValue(filters.yearMax) ||
			hasValue(filters.durationMin) ||
			hasValue(filters.durationMax)
	);
	const res = { tracks: [], albums: [], artists: [], playlists: [], tokens };
	if (!tokens.length && !hasFilter) return res;
	for (const tr of tracks) {
		if (!passes(tr, filters)) continue;
		let score = 1.0;
		if (tokens.length) {
			score = scoreFields(tokens, [
				[normalizeText(tr.title || ''), 3.0],
				[normalizeText(tr.artist || ''), 2.0],
				[normalizeText(tr.album || ''), 1.5],
				[normalizeText(tr.genre || ''), 1.0],
				[normalizeText((tr.moods || []).join(' ')), 0.8]
			]);
			if (score <= 0.0) continue;
		}
		res.tracks.push([score, tr.id]);
	}
	for (const al of albums) {
		const score = tokens.length
			? scoreFields(tokens, [
					[normalizeText(al.title || ''), 3.0],
					[normalizeText(al.artist || ''), 2.0],
					[normalizeText(al.genre || ''), 1.0]
				])
			: 1.0;
		if (score > 0.0) res.albums.push([score, al.id]);
	}
	for (const ar of artists) {
		const score = tokens.length
			? scoreFields(tokens, [
					[normalizeText(ar.name || ''), 3.0],
					[normalizeText((ar.genres || []).join(' ')), 1.0]
				])
			: 1.0;
		if (score > 0.0) res.artists.push([score, ar.id]);
	}
	for (const pl of playlists) {
		const score = tokens.length
			? scoreFields(tokens, [
					[normalizeText(pl.title || ''), 3.0],
					[normalizeText(pl.description || ''), 1.0]
				])
			: 1.0;
		if (score > 0.0) res.playlists.push([score, pl.id]);
	}
	for (const key of ['tracks', 'albums', 'artists', 'playlists']) {
		const rows = res[key]
			.slice()
			.sort((p, q) => (p[0] !== q[0] ? q[0] - p[0] : p[1] < q[1] ? -1 : p[1] > q[1] ? 1 : 0))
			.slice(0, limit);
		res[key] = rows.map(([s, i]) => ({ id: i, score: s }));
	}
	return res;
}

// --------------------------------------------------------------------------- explainability
/** Why this pick?  Largest feature move + the shared vibe, in one speakable sentence. */
export function explain(nextTrack, prevTrack, profile, because = null) {
	const a = trackVector(nextTrack);
	const b = prevTrack ? trackVector(prevTrack) : profile.target.slice();
	const order = [];
	for (let j = 0; j < FEATURE_KEYS.length; j++) {
		const k = FEATURE_KEYS[j];
		if (EXPLAIN_KEYS.includes(k)) order.push([Math.abs(a[j] - b[j]), j, k]);
	}
	order.sort((p, q) => (p[0] !== q[0] ? q[0] - p[0] : p[1] - q[1]));
	const top = order[0];
	let phrase;
	if (top[0] < 0.06) {
		phrase = 'a seamless continuation';
	} else {
		phrase = DIMENSION_PHRASES[top[2]][a[top[1]] > b[top[1]] ? 0 : 1];
	}
	const vibe = vibeWord(b[0], b[2]);
	const second = prevTrack ? `same ${vibe} as ${prevTrack.title}` : 'right in your taste lane';
	let reason = `${phrase}, ${second}`;
	if (because) reason += `, because you liked ${because}`;
	const headline = `Up next: ${nextTrack.title} by ${nextTrack.artist}`;
	return {
		headline,
		reason,
		text: `${headline} — ${reason}.`,
		dimension: top[2],
		delta: roundDecimal(top[0], 3)
	};
}
