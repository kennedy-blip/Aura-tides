// AURA-TIDES · beat / onset detection primitives  (pure ES2024, no DOM)
//
// 1:1 mirror of the reference implementations in python_tides/audio_feature_analysis.py.
// Same constants, same arithmetic, same summation order — the Runtime Inspector checks
// the two against the golden vectors.
//
//   spectral flux (full band + kick/bass band)  →  adaptive-threshold onsets
//   →  autocorrelation tempo  →  metrical level from the low band  →  beat grid
//   →  chroma (full band + bass register + final chord)  →  Krumhansl-Schmuckler key / mode

export const ANALYSIS_RATE = 11025;
export const FLUX_N = 1024;
export const FLUX_HOP = 256;
export const CHROMA_N = 2048;
export const CHROMA_HOP = 2048;
export const CHROMA_SECONDS = 48.0;
export const CHROMA_MIN_HZ = 60.0;
export const CHROMA_MAX_HZ = 1400.0;
export const BASS_DECIM = 8;
export const BASS_N = 4096;
export const BASS_HOP = 2048;
export const BASS_SECONDS = 48.0;
export const BASS_MIN_HZ = 55.0;
export const BASS_MAX_HZ = 135.0;
export const BASS_WEIGHT = 1.0;
export const ENDING_SECONDS = 2.0;
export const ENDING_WEIGHT = 1.5;
export const TEMPO_MIN_BPM = 60.0;
export const TEMPO_MAX_BPM = 200.0;
export const TEMPO_PRIOR_CENTER = 120.0;
export const TEMPO_PRIOR_WIDTH = 70.0;
export const OCTAVE_PRIOR_CENTER = 132.0;
export const OCTAVE_PRIOR_WIDTH = 60.0;
export const OCTAVE_KICK_WEIGHT = 0.2;
export const OCTAVE_PRIOR_WEIGHT = 0.15;
export const BEAT_WINDOW_BIAS = 0.68;
export const VOCAL_BAND_LO = 300.0;
export const VOCAL_BAND_HI = 3400.0;
export const LOW_BAND_HZ = 140.0;
export const VOCAL_CV_LO = 0.42;
export const VOCAL_CV_SPAN = 0.12;
export const VOCAL_SKEW_LO = 0.8;
export const VOCAL_SKEW_SPAN = 0.25;

export const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
export const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export function clamp01(x) {
	return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Deterministic rounding shared with Python (Math.round is not banker's rounding). */
export function roundHalfUp(x, digits) {
	const p = 10 ** digits;
	return Math.floor(x * p + 0.5) / p;
}

// --------------------------------------------------------------------------- FFT (radix-2, real input)
const FFT_CACHE = new Map();

function fftTables(n) {
	let t = FFT_CACHE.get(n);
	if (!t) {
		const stages = [];
		let length = 2;
		while (length <= n) {
			const half = length >> 1;
			const ang = (-2.0 * Math.PI) / length;
			const wr = new Float64Array(half);
			const wi = new Float64Array(half);
			for (let k = 0; k < half; k++) {
				wr[k] = Math.cos(ang * k);
				wi[k] = Math.sin(ang * k);
			}
			stages.push({ length, half, wr, wi });
			length <<= 1;
		}
		const rev = new Int32Array(n);
		let j = 0;
		for (let i = 1; i < n; i++) {
			let bit = n >> 1;
			while (j & bit) {
				j ^= bit;
				bit >>= 1;
			}
			j |= bit;
			rev[i] = j;
		}
		t = { rev, stages };
		FFT_CACHE.set(n, t);
	}
	return t;
}

/** Magnitude spectrum (n/2 + 1 bins) of a real frame, zero-padded to n. */
export function fftMagnitude(x, n) {
	const { rev, stages } = fftTables(n);
	const re = new Float64Array(n);
	const im = new Float64Array(n);
	const ln = x.length;
	for (let i = 0; i < n; i++) re[rev[i]] = i < ln ? x[i] : 0.0;
	for (const { length, half, wr, wi } of stages) {
		for (let i = 0; i < n; i += length) {
			for (let k = 0; k < half; k++) {
				const a = i + k;
				const b = a + half;
				const tr = re[b] * wr[k] - im[b] * wi[k];
				const ti = re[b] * wi[k] + im[b] * wr[k];
				re[b] = re[a] - tr;
				im[b] = im[a] - ti;
				re[a] = re[a] + tr;
				im[a] = im[a] + ti;
			}
		}
	}
	const halfN = n >> 1;
	const out = new Float64Array(halfN + 1);
	for (let k = 0; k <= halfN; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
	return out;
}

export function hann(n) {
	const w = new Float64Array(n);
	for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2.0 * Math.PI * i) / (n - 1));
	return w;
}

// --------------------------------------------------------------------------- onsets / tempo / beats
/**
 * Half-wave rectified spectral flux of sqrt-magnitudes.
 * Returns { flux, avgPower, bandEnv, lowFlux }: onset envelopes of the full band and of the
 * kick / bass band (<= 140 Hz), the mean power spectrum and the vocal-formant band RMS.
 */
export function spectralFlux(pcm, n = FLUX_N, hop = FLUX_HOP) {
	const frames = pcm.length >= n ? 1 + Math.floor((pcm.length - n) / hop) : 0;
	const window = hann(n);
	const kLo = Math.ceil((VOCAL_BAND_LO * n) / ANALYSIS_RATE);
	const kHi = Math.floor((VOCAL_BAND_HI * n) / ANALYSIS_RATE);
	const kLow = Math.floor((LOW_BAND_HZ * n) / ANALYSIS_RATE);
	const flux = new Float64Array(frames);
	const lowFlux = new Float64Array(frames);
	const avgPower = new Float64Array((n >> 1) + 1);
	const bandEnv = new Float64Array(frames);
	const half = n >> 1;
	const frame = new Float64Array(n);
	let prev = null;
	for (let f = 0; f < frames; f++) {
		const base = f * hop;
		for (let i = 0; i < n; i++) frame[i] = pcm[base + i] * window[i];
		const mags = fftMagnitude(frame, n);
		const cur = new Float64Array(half + 1);
		for (let k = 0; k <= half; k++) cur[k] = Math.sqrt(mags[k]);
		let band = 0.0;
		for (let k = 1; k < half; k++) avgPower[k] += mags[k] * mags[k];
		for (let k = kLo; k <= kHi; k++) band += mags[k] * mags[k];
		bandEnv[f] = Math.sqrt(band);
		if (prev !== null) {
			let s = 0.0;
			for (let k = 1; k < half; k++) {
				const d = cur[k] - prev[k];
				if (d > 0.0) s += d;
			}
			flux[f] = s;
			s = 0.0;
			for (let k = 1; k <= kLow; k++) {
				const d = cur[k] - prev[k];
				if (d > 0.0) s += d;
			}
			lowFlux[f] = s;
		}
		prev = cur;
	}
	if (frames > 0) for (let k = 0; k < avgPower.length; k++) avgPower[k] /= frames;
	return { flux, avgPower, bandEnv, lowFlux };
}

export function normalizeEnvelope(flux) {
	let mx = 0.0;
	for (let i = 0; i < flux.length; i++) if (flux[i] > mx) mx = flux[i];
	mx += 1e-9;
	const out = new Float64Array(flux.length);
	for (let i = 0; i < flux.length; i++) out[i] = flux[i] / mx;
	return out;
}

/** Normalised autocorrelation of the mean-removed envelope, lags 0..maxLag. */
export function autocorrelation(env, maxLag) {
	const n = env.length;
	let mean = 0.0;
	for (let i = 0; i < n; i++) mean += env[i];
	mean = n ? mean / n : 0.0;
	const e = new Float64Array(n);
	for (let i = 0; i < n; i++) e[i] = env[i] - mean;
	let ac0 = 0.0;
	for (let i = 0; i < n; i++) ac0 += e[i] * e[i];
	ac0 += 1e-12;
	const top = Math.min(maxLag, n - 2);
	const ac = new Float64Array(top + 1);
	ac[0] = 1.0;
	for (let lag = 1; lag <= top; lag++) {
		let s = 0.0;
		for (let i = 0; i < n - lag; i++) s += e[i] * e[i + lag];
		ac[lag] = (s * n) / ((n - lag) * ac0);
	}
	return ac;
}

function interp(ac, x) {
	const i = Math.floor(x);
	const frac = x - i;
	if (i < 0) return ac[0];
	if (i + 1 >= ac.length) return ac[ac.length - 1];
	return ac[i] * (1.0 - frac) + ac[i + 1] * frac;
}

/** Largest autocorrelation value within +-span (relative) of the lag x. */
export function peakNear(ac, x, span = 0.015) {
	let best = interp(ac, x);
	for (let i = -3; i <= 3; i++) {
		if (i === 0) continue;
		const v = interp(ac, x * (1.0 + (span * i) / 3.0));
		if (v > best) best = v;
	}
	return best;
}

/**
 * Tempo from the onset autocorrelation.
 * 1. Pulse tempo: autocorrelation of the full-band onset envelope, weighted by a tempo prior
 *    and refined with a 4-tap comb.
 * 2. Metrical level: a pulse is ambiguous by a factor of two, so the octave is chosen with the
 *    kick / bass band (<= 140 Hz).  Its periodicity at the bar (4 beats) is the harmonic
 *    rhythm - chord roots move once per bar - and at the beat it is the kick pulse; a tempo
 *    prior centred on 132 BPM settles the cases where the low band has no clear preference.
 */
export function estimateTempo(env, fps, lowEnv) {
	const lagMin = Math.floor((fps * 60.0) / TEMPO_MAX_BPM);
	const lagMax = Math.ceil((fps * 60.0) / TEMPO_MIN_BPM);
	const ac = autocorrelation(env, lagMax + 4);
	let bestLag = lagMin;
	let best = -1.0;
	const last = Math.min(lagMax, ac.length - 1);
	for (let lag = lagMin; lag <= last; lag++) {
		const bpm = (60.0 * fps) / lag;
		const d = (bpm - TEMPO_PRIOR_CENTER) / TEMPO_PRIOR_WIDTH;
		const score = ac[lag] / (1.0 + d * d);
		if (score > best) {
			best = score;
			bestLag = lag;
		}
	}
	const coarse = (60.0 * fps) / bestLag;
	let bestI = 60;
	let bestScore = -1.0;
	for (let i = 0; i <= 120; i++) {
		const b = coarse + 0.05 * (i - 60);
		const lag = (fps * 60.0) / b;
		const score = interp(ac, lag) + interp(ac, lag * 2.0) + interp(ac, lag * 3.0) + interp(ac, lag * 4.0);
		if (score > bestScore) {
			bestScore = score;
			bestI = i;
		}
	}
	let bpm = coarse + 0.05 * (bestI - 60);

	const lowAc = autocorrelation(lowEnv, 4 * lagMax + 4);
	let bestC = bpm;
	let bestS = -1e9;
	for (const c of [bpm * 0.5, bpm, bpm * 2.0]) {
		if (c < TEMPO_MIN_BPM || c > TEMPO_MAX_BPM) continue;
		const lag = (fps * 60.0) / c;
		const d = (c - OCTAVE_PRIOR_CENTER) / OCTAVE_PRIOR_WIDTH;
		const score =
			peakNear(lowAc, lag * 4.0) + OCTAVE_KICK_WEIGHT * peakNear(lowAc, lag) + OCTAVE_PRIOR_WEIGHT / (1.0 + d * d);
		if (score > bestS) {
			bestS = score;
			bestC = c;
		}
	}
	bpm = bestC;
	const clarity = clamp01(interp(ac, (fps * 60.0) / bpm));
	return { bpm: roundHalfUp(bpm, 2), clarity };
}

function gridScore(env, phi, period) {
	const n = env.length;
	let s = 0.0;
	let k = 0;
	for (;;) {
		const x = phi + k * period;
		if (x >= n - 1) break;
		s += interp(env, x);
		k += 1;
	}
	return k > 0 ? s / k : 0.0;
}

/**
 * Least-squares pulse train over the onset envelope: { bpm, firstBeat }.
 * Two passes: +-3 BPM in 0.05 steps, then +-0.05 BPM in 0.01 steps.
 */
export function fitBeatGrid(env, fps, bpm, windowS) {
	let bestB = bpm;
	let bestScore = -1.0;
	let bestPhi = 0.0;
	for (let i = 0; i <= 120; i++) {
		const b = bpm + 0.05 * (i - 60);
		const period = (fps * 60.0) / b;
		for (let s = 0; s < 16; s++) {
			const phi = (period * s) / 16.0;
			const score = gridScore(env, phi, period);
			if (score > bestScore) {
				bestScore = score;
				bestB = b;
				bestPhi = phi;
			}
		}
	}
	for (let i = 0; i <= 10; i++) {
		const b = bestB + 0.01 * (i - 5);
		const period = (fps * 60.0) / b;
		let cScore = -1.0;
		let cPhi = 0.0;
		for (let s = 0; s < 16; s++) {
			const phi = (period * s) / 16.0;
			const score = gridScore(env, phi, period);
			if (score > cScore) {
				cScore = score;
				cPhi = phi;
			}
		}
		const fine = period / 128.0;
		for (let s = -4; s <= 4; s++) {
			let phi = cPhi + s * fine;
			if (phi < 0.0) phi += period;
			if (phi >= period) phi -= period;
			const score = gridScore(env, phi, period);
			if (score > cScore) {
				cScore = score;
				cPhi = phi;
			}
		}
		if (cScore > bestScore) {
			bestScore = cScore;
			bestB = b;
			bestPhi = cPhi;
		}
	}
	return {
		bpm: roundHalfUp(bestB, 2),
		firstBeat: bestPhi / fps + BEAT_WINDOW_BIAS * windowS
	};
}

/** Adaptive-threshold peak picking (local mean * 1.5 + 0.02, 60 ms refractory). */
export function pickOnsets(env, fps) {
	const n = env.length;
	const w = Math.floor(fps * 0.4);
	const ps = new Float64Array(n + 1);
	for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + env[i];
	const minGap = Math.floor(fps * 0.06);
	const onsets = [];
	let last = -1e9;
	for (let f = 1; f < n - 1; f++) {
		const lo = f - w > 0 ? f - w : 0;
		const hi = f + w < n - 1 ? f + w : n - 1;
		const local = (ps[hi + 1] - ps[lo]) / (hi - lo + 1);
		const v = env[f];
		if (v > local * 1.5 + 0.02 && v >= env[f - 1] && v >= env[f + 1] && f - last >= minGap) {
			onsets.push(f);
			last = f;
		}
	}
	return onsets;
}

export function beatsFromGrid(firstBeat, bpm, duration) {
	const period = 60.0 / bpm;
	const out = [];
	let t = firstBeat;
	while (t < duration) {
		if (t >= 0.0) out.push(roundHalfUp(t, 4));
		t += period;
	}
	return out;
}

// --------------------------------------------------------------------------- chroma / key
function addBins(chroma, mags, kLo, kHi, rate, n) {
	const top = Math.min(kHi, mags.length - 1);
	for (let k = kLo; k <= top; k++) {
		const fk = (k * rate) / n;
		const midi = 69.0 + 12.0 * Math.log2(fk / 440.0);
		const pc = Math.floor(midi + 0.5) % 12;
		chroma[pc] += mags[k] * mags[k];
	}
}

function chromaSegment(mono, sr, start, segLen) {
	const n = CHROMA_N;
	const hop = CHROMA_HOP;
	const window = hann(n);
	const chroma = new Float64Array(12);
	const frames = segLen >= n ? 1 + Math.floor((segLen - n) / hop) : 0;
	const kLo = Math.ceil((CHROMA_MIN_HZ * n) / sr);
	const kHi = Math.floor((CHROMA_MAX_HZ * n) / sr);
	const frame = new Float64Array(n);
	for (let f = 0; f < frames; f++) {
		const base = start + f * hop;
		for (let i = 0; i < n; i++) frame[i] = mono[base + i] * window[i];
		addBins(chroma, fftMagnitude(frame, n), kLo, kHi, sr, n);
	}
	let s = 0.0;
	for (let i = 0; i < 12; i++) s += chroma[i];
	s += 1e-12;
	return Array.from(chroma, (c) => c / s);
}

/** Full-band chroma (60–1400 Hz) over the middle of the track (up to CHROMA_SECONDS). */
export function chromaVector(mono, sr = ANALYSIS_RATE) {
	const total = mono.length;
	const segLen = Math.min(total, Math.floor(CHROMA_SECONDS * sr));
	return chromaSegment(mono, sr, Math.floor((total - segLen) / 2), segLen);
}

/** Chroma of the final seconds - the last chord of a piece is normally its tonic. */
export function endingChromaVector(mono, sr = ANALYSIS_RATE) {
	const total = mono.length;
	const segLen = Math.min(total, Math.floor(ENDING_SECONDS * sr));
	return chromaSegment(mono, sr, total - segLen, segLen);
}

/** Boxcar decimation followed by a 2-tap smoother. */
export function decimate(x, factor = BASS_DECIM) {
	const n = Math.floor(x.length / factor);
	const y = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		let s = 0.0;
		const base = i * factor;
		for (let k = 0; k < factor; k++) s += x[base + k];
		y[i] = s / factor;
	}
	const z = new Float64Array(n);
	for (let i = 0; i < n; i++) z[i] = 0.5 * (y[i] + (i + 1 < n ? y[i + 1] : y[i]));
	return z;
}

/** Chroma of the bass register (55–135 Hz) - chord roots carry the key. */
export function bassChromaVector(mono, sr = ANALYSIS_RATE) {
	const total = mono.length;
	const segLen = Math.min(total, Math.floor(BASS_SECONDS * sr));
	const start = Math.floor((total - segLen) / 2);
	const x = decimate(mono.slice(start, start + segLen), BASS_DECIM);
	const rate = sr / BASS_DECIM;
	const n = BASS_N;
	const hop = BASS_HOP;
	const window = hann(n);
	const chroma = new Float64Array(12);
	const frames = x.length >= n ? 1 + Math.floor((x.length - n) / hop) : 0;
	const kLo = Math.ceil((BASS_MIN_HZ * n) / rate);
	const kHi = Math.floor((BASS_MAX_HZ * n) / rate);
	const frame = new Float64Array(n);
	for (let f = 0; f < frames; f++) {
		const base = f * hop;
		for (let i = 0; i < n; i++) frame[i] = x[base + i] * window[i];
		addBins(chroma, fftMagnitude(frame, n), kLo, kHi, rate, n);
	}
	let s = 0.0;
	for (let i = 0; i < 12; i++) s += chroma[i];
	s += 1e-12;
	return Array.from(chroma, (c) => c / s);
}

function pearson(a, b) {
	const n = a.length;
	let ma = 0.0;
	let mb = 0.0;
	for (let i = 0; i < n; i++) {
		ma += a[i];
		mb += b[i];
	}
	ma /= n;
	mb /= n;
	let num = 0.0;
	let da = 0.0;
	let db = 0.0;
	for (let i = 0; i < n; i++) {
		const x = a[i] - ma;
		const y = b[i] - mb;
		num += x * y;
		da += x * x;
		db += y * y;
	}
	const den = Math.sqrt(da * db) + 1e-12;
	return num / den;
}

/**
 * Krumhansl-Schmuckler key/mode on the chroma weighted by bass roots and the final chord.
 * Returns { key, mode, confidence }.
 */
export function estimateKey(chroma, bass, ending) {
	const combined = new Array(12);
	for (let i = 0; i < 12; i++) {
		let v = chroma[i];
		if (bass) v += BASS_WEIGHT * bass[i];
		if (ending) v += ENDING_WEIGHT * ending[i];
		combined[i] = v;
	}
	let best = { r: -2.0, key: 0, mode: 0 };
	for (let mode = 0; mode <= 1; mode++) {
		const prof = mode === 0 ? KS_MINOR : KS_MAJOR;
		for (let key = 0; key < 12; key++) {
			const rotated = new Array(12);
			for (let i = 0; i < 12; i++) rotated[i] = prof[(i - key + 12) % 12];
			const r = pearson(combined, rotated);
			if (r > best.r) best = { r, key, mode };
		}
	}
	return { key: best.key, mode: best.mode, confidence: clamp01(best.r) };
}

// --------------------------------------------------------------------------- real-time helpers (visualizer / DJ)
/** 1 → 0 pulse that decays after every beat of the grid. */
export function beatPulseAt(position, firstBeat, bpm, decay = 0.22) {
	if (!(bpm > 0)) return 0;
	const period = 60.0 / bpm;
	let p = (position - firstBeat) % period;
	if (p < 0) p += period;
	return Math.exp(-p / decay);
}

/** Seconds to the next beat of the grid (used to time AURA-DJ transitions). */
export function secondsToNextBeat(position, firstBeat, bpm) {
	if (!(bpm > 0)) return 0;
	const period = 60.0 / bpm;
	let p = (position - firstBeat) % period;
	if (p < 0) p += period;
	return period - p;
}

/** Low-band energy of a time-domain frame (kick pulse for the visualizer). */
export function kickEnergy(timeDomain, sampleRate, cutoff = 120) {
	const a = Math.exp((-2.0 * Math.PI * cutoff) / sampleRate);
	const b = 1.0 - a;
	let s = 0.0;
	let acc = 0.0;
	for (let i = 0; i < timeDomain.length; i++) {
		s = b * timeDomain[i] + a * s;
		acc += s * s;
	}
	return Math.sqrt(acc / Math.max(1, timeDomain.length));
}
