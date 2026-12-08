// AURA-TIDES · 10-band parametric equalizer + soft-clip limiter  (pure ES2024, no DOM)
//
// Signal chain (see audioEngine.js):
//   sources → per-source fade → per-source loudness gain → mix
//           → preamp → 10 × peaking biquad → tanh soft-clip limiter → master → analyser → out
//
// The peaking filters follow the RBJ cookbook, which is exactly what the Web Audio
// BiquadFilterNode (type 'peaking') implements, so the response measured here is the
// response of the live graph.  The Runtime Inspector re-measures it through an
// OfflineAudioContext.

import { peakingBiquad, biquadGainDb } from './featureMirror.js';

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
export const EQ_MAX_GAIN_DB = 12;
export const EQ_MIN_Q = 0.3;
export const EQ_MAX_Q = 8.0;
export const EQ_DEFAULT_Q = 1.0;
export const EQ_MAX_PREAMP_DB = 12;

export const EQ_PRESETS = {
	flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
	'bass boost': [6, 5, 3, 1, 0, 0, 0, 0, 0, 0],
	'vocal clarity': [-2, -1, 0, 2, 4, 4, 3, 1, 0, 0],
	electronic: [5, 4, 1, 0, -2, 1, 3, 4, 5, 5],
	'warm lo-fi': [3, 4, 3, 1, -1, -2, -3, -4, -5, -6],
	classical: [2, 1, 0, 0, 0, 0, 1, 2, 3, 3],
	podcast: [-3, -2, 0, 2, 4, 3, 1, 0, -1, -2],
	'treble lift': [0, 0, 0, 0, 0, 1, 3, 5, 6, 6]
};

export const DEFAULT_EQ = {
	enabled: true,
	preampDb: 0,
	q: EQ_DEFAULT_Q,
	bands: EQ_PRESETS.flat.slice()
};

export function clampGainDb(db) {
	const v = Number(db);
	if (!Number.isFinite(v)) return 0;
	return v > EQ_MAX_GAIN_DB ? EQ_MAX_GAIN_DB : v < -EQ_MAX_GAIN_DB ? -EQ_MAX_GAIN_DB : v;
}

export function clampQ(q) {
	const v = Number(q);
	if (!Number.isFinite(v)) return EQ_DEFAULT_Q;
	return v > EQ_MAX_Q ? EQ_MAX_Q : v < EQ_MIN_Q ? EQ_MIN_Q : v;
}

/** Normalise user input into a complete, clamped EQ setting. */
export function normalizeEq(eq) {
	const src = eq || {};
	const bands = EQ_FREQUENCIES.map((_, i) => clampGainDb(Array.isArray(src.bands) ? src.bands[i] : 0));
	return {
		enabled: src.enabled !== false,
		preampDb: clampGainDb(src.preampDb),
		q: clampQ(src.q === undefined ? EQ_DEFAULT_Q : src.q),
		bands
	};
}

/** Gain of one peaking band at `freq` (dB). */
export function bandGainDb(gainDb, q, freq, f0, sr = 48000) {
	if (gainDb === 0) return 0.0;
	const c = peakingBiquad(f0, gainDb, q, sr);
	return biquadGainDb(c.b, c.a, freq, sr);
}

/** Gain of the whole chain (preamp + 10 bands) at `freq` (dB). */
export function eqGainDb(eq, freq, sr = 48000) {
	const e = normalizeEq(eq);
	if (!e.enabled) return 0.0;
	let total = e.preampDb;
	for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
		total += bandGainDb(e.bands[i], e.q, freq, EQ_FREQUENCIES[i], sr);
	}
	return total;
}

/** Response curve for the EQ panel: [{ freq, db }] on a log grid. */
export function eqCurve(eq, points = 96, fMin = 20, fMax = 20000, sr = 48000) {
	const out = [];
	for (let i = 0; i < points; i++) {
		const freq = fMin * Math.pow(fMax / fMin, i / (points - 1));
		out.push({ freq, db: eqGainDb(eq, freq, sr) });
	}
	return out;
}

// --------------------------------------------------------------------------- limiter
export const LIMITER_KNEE = 0.6; // linear below this
export const LIMITER_CEILING = 0.98; // never exceeds this
export const LIMITER_INPUT_RANGE = 4.0; // WaveShaper input window is [-4, 4]

/** Soft-clip transfer function: transparent below the knee, tanh shoulder above it. */
export function softClip(x, knee = LIMITER_KNEE, ceiling = LIMITER_CEILING) {
	const a = Math.abs(x);
	if (a <= knee) return x;
	const y = knee + (ceiling - knee) * Math.tanh((a - knee) / (ceiling - knee));
	return x < 0 ? -y : y;
}

/** WaveShaper curve for the limiter (covers inputs in [-range, range]). */
export function softClipCurve(points = 4097, range = LIMITER_INPUT_RANGE) {
	const curve = new Float32Array(points);
	for (let i = 0; i < points; i++) {
		const x = ((i / (points - 1)) * 2.0 - 1.0) * range;
		curve[i] = softClip(x);
	}
	return curve;
}

/** dB → linear gain. */
export function dbToGain(db) {
	return Math.pow(10.0, db / 20.0);
}

/** Self-check used by the Inspector: +6 dB @ 1 kHz, Q = 1 → response at 1 kHz / 31 Hz / 16 kHz. */
export function eqSelfCheck(sr = 48000) {
	const eq = { enabled: true, preampDb: 0, q: 1.0, bands: EQ_FREQUENCIES.map((f) => (f === 1000 ? 6 : 0)) };
	return {
		at1k: eqGainDb(eq, 1000, sr),
		at31: eqGainDb(eq, 31, sr),
		at16k: eqGainDb(eq, 16000, sr),
		pass: Math.abs(eqGainDb(eq, 1000, sr) - 6.0) <= 0.3 && Math.abs(eqGainDb(eq, 31, sr)) <= 0.3 && Math.abs(eqGainDb(eq, 16000, sr)) <= 0.3
	};
}
