// AURA-TIDES · parity checks  (pure ES2024, no DOM)
//
// The same two functions run in the Runtime Inspector (browser) and in `npm run test:unit`
// (Node): they replay the golden vectors emitted by the Python references against the JS
// mirrors and report every field that differs.
//
//   public/catalog/golden_vectors.json          ← python_tides/audio_feature_analysis.py --emit-golden
//   public/catalog/recommendation_golden.json   ← python_tides/recommendation_engine.py --emit-golden

import {
	recommend,
	radio,
	tasteProfile,
	dailyMixes,
	discoverWeekly,
	repeatRewind,
	search,
	explain
} from './recommendMirror.js';
import {
	TARGET_LUFS,
	analyzeFeatures,
	goldenPcm,
	goldenLoudnessPcm,
	integratedLufs,
	normalizationGainDb,
	peakingBiquad,
	biquadGainDb
} from './featureMirror.js';

/** Deep diff with a numeric tolerance (0 = bit-identical).  `stats` collects max delta / field count. */
export function diff(path, expected, actual, tol, out, stats = { maxDelta: 0, compared: 0 }) {
	if (typeof expected === 'number' && typeof actual === 'number') {
		const delta = Math.abs(expected - actual);
		stats.compared += 1;
		if (delta > stats.maxDelta) stats.maxDelta = delta;
		if (!(delta <= tol)) out.push({ path, expected, actual, delta });
	} else if (Array.isArray(expected) && Array.isArray(actual)) {
		if (expected.length !== actual.length) {
			out.push({ path: `${path}.length`, expected: expected.length, actual: actual.length, delta: null });
		} else {
			for (let i = 0; i < expected.length; i++) diff(`${path}[${i}]`, expected[i], actual[i], tol, out, stats);
		}
	} else if (expected && actual && typeof expected === 'object' && typeof actual === 'object') {
		const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
		for (const k of keys) diff(`${path}.${k}`, expected[k], actual[k], tol, out, stats);
	} else if (expected !== actual) {
		out.push({ path, expected, actual, delta: null });
	}
	return stats;
}

/** Recommendation / radio / search: the JS mirror must be bit-identical to the Python engine. */
export function checkRecommendationParity(golden) {
	const { tracks, albums, artists, playlists, history, liked, now, daySeed } = golden.inputs;
	const byId = Object.fromEntries(tracks.map((t) => [t.id, t]));
	const profile = tasteProfile(byId, history, liked, now);
	const actual = {
		profile: {
			target: profile.target,
			weights: profile.weights,
			plays: profile.plays,
			liked: profile.liked,
			counts: profile.counts
		},
		recommend: recommend(tracks, ['g02'], profile, 6, ['g02']),
		recommendSteered: recommend(tracks, ['g02'], profile, 6, ['g02'], 'energy'),
		recommendNoSeed: recommend(tracks, [], profile, 4),
		radioTrack: radio(tracks, { type: 'track', id: 'g03' }, profile, ['g03'], 8),
		radioArtist: radio(tracks, { type: 'artist', id: 'ar-vela nine' }, profile, [], 6),
		radioPlaylistRecycle: radio(
			tracks,
			{ type: 'playlist', trackIds: ['g05', 'g11', 'g01'] },
			profile,
			['g05', 'g11', 'g01', 'g13'],
			10
		),
		dailyMixes: dailyMixes(tracks, profile, ['g02', 'g06', 'g03', 'g09', 'g05'], daySeed),
		discoverWeekly: discoverWeekly(tracks, profile, ['g02', 'g06'], daySeed),
		repeatRewind: repeatRewind(tracks, history, now),
		search: search('neon undertow', tracks, albums, artists, playlists),
		searchTypo: search('sodim lights', tracks, albums, artists, playlists),
		searchFiltered: search('tide', tracks, albums, artists, playlists, { genre: 'Ambient' }),
		searchEmpty: search('', tracks, albums, artists, playlists),
		explain: explain(byId.g03, byId.g02, profile, 'Neon Undertow'),
		explainCold: explain(byId.g11, null, profile)
	};
	const mismatches = [];
	const stats = diff('expected', golden.expected, actual, 0, mismatches);
	return { ok: mismatches.length === 0, mismatches, sections: Object.keys(actual).length, compared: stats.compared, maxDelta: stats.maxDelta };
}

/** Audio features, loudness and the EQ reference: JS mirror within the golden tolerance. */
export function checkFeatureParity(golden) {
	const mismatches = [];
	const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
	const feat = analyzeFeatures(goldenPcm(), golden.features.sampleRate);
	const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
	const stats = diff('features', golden.features.expected, feat, golden.features.tolerance, mismatches);

	const ch = goldenLoudnessPcm(golden.loudness.amplitude);
	const lufs = integratedLufs([ch, ch], golden.loudness.sampleRate);
	diff(
		'loudness',
		golden.loudness.expected,
		{ lufs, gainDb: normalizationGainDb(lufs), target: TARGET_LUFS },
		golden.loudness.tolerance,
		mismatches,
		stats
	);

	const g = golden.eq;
	const eq = peakingBiquad(g.freq, g.gainDb, g.q, g.sampleRate);
	const eqActual = {
		coefficients: [...eq.b, ...eq.a],
		gainDb: biquadGainDb(eq.b, eq.a, g.freq, g.sampleRate),
		farBands: g.farBands.map((fb) => ({ freq: fb.freq, gainDb: biquadGainDb(eq.b, eq.a, fb.freq, g.sampleRate) }))
	};
	diff('eq', { coefficients: g.coefficients, gainDb: g.expectedGainDb, farBands: g.farBands }, eqActual, g.tolerance, mismatches, stats);
	return { ok: mismatches.length === 0, mismatches, elapsedMs, compared: stats.compared, maxDelta: stats.maxDelta };
}
