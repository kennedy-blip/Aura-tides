// AURA-TIDES · audio feature mirror  (pure ES2024, no DOM)
//
// Offline twin of python_tides/audio_feature_analysis.py: K-weighted loudness (BS.1770),
// the 8-D recommender feature vector, BPM / beat grid / key / mode, and the deterministic
// golden-vector signals.  Keep the arithmetic identical to the Python reference.
import {
	ANALYSIS_RATE,
	FLUX_N,
	FLUX_HOP,
	TEMPO_MIN_BPM,
	VOCAL_CV_LO,
	VOCAL_CV_SPAN,
	VOCAL_SKEW_LO,
	VOCAL_SKEW_SPAN,
	clamp01,
	roundHalfUp,
	spectralFlux,
	normalizeEnvelope,
	autocorrelation,
	peakNear,
	estimateTempo,
	fitBeatGrid,
	pickOnsets,
	chromaVector,
	bassChromaVector,
	endingChromaVector,
	estimateKey
} from './beatDetect.js';

export const K_SR = 48000;
export const TARGET_LUFS = -14.0;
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

// --------------------------------------------------------------------------- K-weighted loudness (BS.1770)
export function kCoefficients(sr) {
	if (Math.abs(sr - 48000.0) < 1e-6) {
		return {
			b1: [1.53512485958697, -2.69169618940638, 1.19839281085285],
			a1: [-1.69065929318241, 0.73248077421585],
			b2: [1.0, -2.0, 1.0],
			a2: [-1.99004745483398, 0.99007225036621]
		};
	}
	let f0 = 1681.974450955533;
	const g = 3.999843853973347;
	let q = 0.7071752369554196;
	let k = Math.tan((Math.PI * f0) / sr);
	const vh = 10.0 ** (g / 20.0);
	const vb = vh ** 0.4996667741545416;
	let a0 = 1.0 + k / q + k * k;
	const b1 = [(vh + (vb * k) / q + k * k) / a0, (2.0 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0];
	const a1 = [(2.0 * (k * k - 1.0)) / a0, (1.0 - k / q + k * k) / a0];
	f0 = 38.13547087602444;
	q = 0.5003270373238773;
	k = Math.tan((Math.PI * f0) / sr);
	a0 = 1.0 + k / q + k * k;
	const b2 = [1.0, -2.0, 1.0];
	const a2 = [(2.0 * (k * k - 1.0)) / a0, (1.0 - k / q + k * k) / a0];
	return { b1, a1, b2, a2 };
}

export function biquad(x, b, a) {
	const b0 = b[0];
	const b1 = b[1];
	const b2 = b[2];
	const a1 = a[0];
	const a2 = a[1];
	const y = new Float64Array(x.length);
	let x1 = 0.0;
	let x2 = 0.0;
	let y1 = 0.0;
	let y2 = 0.0;
	for (let i = 0; i < x.length; i++) {
		const xi = x[i];
		const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
		x2 = x1;
		x1 = xi;
		y2 = y1;
		y1 = yi;
		y[i] = yi;
	}
	return y;
}

export function kWeight(x, sr = K_SR) {
	const { b1, a1, b2, a2 } = kCoefficients(sr);
	return biquad(biquad(x, b1, a1), b2, a2);
}

/** Gated integrated loudness (LUFS) of one or more channels sampled at `sr`. */
export function integratedLufs(channels, sr = K_SR) {
	const block = Math.floor(0.4 * sr);
	const step = Math.floor(0.1 * sr);
	const filtered = channels.map((ch) => kWeight(ch, sr));
	let n = Infinity;
	for (const ch of filtered) n = Math.min(n, ch.length);
	const z = [];
	for (let start = 0; start + block <= n; start += step) {
		let s = 0.0;
		for (const ch of filtered) {
			let acc = 0.0;
			for (let i = start; i < start + block; i++) {
				const v = ch[i];
				acc += v * v;
			}
			s += acc / block;
		}
		z.push(s);
	}
	if (!z.length) return -70.0;
	const lk = z.map((v) => -0.691 + 10.0 * Math.log10(v + 1e-12));
	const z1 = z.filter((_, i) => lk[i] > -70.0);
	if (!z1.length) return -70.0;
	let acc1 = 0.0;
	for (const v of z1) acc1 += v;
	const rel = -0.691 + 10.0 * Math.log10(acc1 / z1.length) - 10.0;
	const z2 = z.filter((_, i) => lk[i] > -70.0 && lk[i] > rel);
	if (!z2.length) return -70.0;
	let acc2 = 0.0;
	for (const v of z2) acc2 += v;
	return -0.691 + 10.0 * Math.log10(acc2 / z2.length);
}

export function normalizationGainDb(measuredLufs, target = TARGET_LUFS, maxGain = 12.0) {
	let g = target - measuredLufs;
	if (g > maxGain) g = maxGain;
	if (g < -maxGain) g = -maxGain;
	return g;
}

// --------------------------------------------------------------------------- EQ reference (mirrors peaking_biquad / biquad_gain_db)
/** RBJ cookbook peaking EQ. Returns { b: [b0, b1, b2], a: [a1, a2] } with a0 normalised to 1. */
export function peakingBiquad(f0, gainDb, q, sr = K_SR) {
	const a = 10.0 ** (gainDb / 40.0);
	const w0 = (2.0 * Math.PI * f0) / sr;
	const alpha = Math.sin(w0) / (2.0 * q);
	const a0 = 1.0 + alpha / a;
	return {
		b: [(1.0 + alpha * a) / a0, (-2.0 * Math.cos(w0)) / a0, (1.0 - alpha * a) / a0],
		a: [(-2.0 * Math.cos(w0)) / a0, (1.0 - alpha / a) / a0]
	};
}

/** Magnitude response of a biquad at `freq` in dB. */
export function biquadGainDb(b, a, freq, sr = K_SR) {
	const w = (2.0 * Math.PI * freq) / sr;
	const z1 = { re: Math.cos(w), im: -Math.sin(w) };
	const z2 = { re: z1.re * z1.re - z1.im * z1.im, im: 2.0 * z1.re * z1.im };
	const numRe = b[0] + b[1] * z1.re + b[2] * z2.re;
	const numIm = b[1] * z1.im + b[2] * z2.im;
	const denRe = 1.0 + a[0] * z1.re + a[1] * z2.re;
	const denIm = a[0] * z1.im + a[1] * z2.im;
	const mag = Math.sqrt((numRe * numRe + numIm * numIm) / (denRe * denRe + denIm * denIm));
	return 20.0 * Math.log10(mag + 1e-12);
}

// --------------------------------------------------------------------------- feature vector
/** Full feature set from mono PCM at `sr` (11025 Hz) - mirrors analyze_features(). */
export function analyzeFeatures(mono, sr = ANALYSIS_RATE) {
	const nSamples = mono.length;
	const duration = nSamples / sr;
	const fps = sr / FLUX_HOP;
	const windowS = FLUX_N / sr;
	const { flux, avgPower, bandEnv, lowFlux } = spectralFlux(mono, FLUX_N, FLUX_HOP);
	const env = normalizeEnvelope(flux);
	const lowEnv = normalizeEnvelope(lowFlux);
	const tempo0 = estimateTempo(env, fps, lowEnv);
	const grid = fitBeatGrid(env, fps, tempo0.bpm, windowS);
	const bpm = grid.bpm;
	const clarity = tempo0.clarity;
	const onsets = pickOnsets(env, fps);

	let totalPower = 0.0;
	let hfPower = 0.0;
	let lowPower = 0.0;
	let cenNum = 0.0;
	const half = FLUX_N >> 1;
	for (let k = 1; k < half; k++) {
		const p = avgPower[k];
		const fk = (k * sr) / FLUX_N;
		totalPower += p;
		cenNum += p * fk;
		if (fk >= 4000.0) hfPower += p;
		if (fk <= 130.0) lowPower += p;
	}
	totalPower += 1e-12;
	const centroidNorm = clamp01(cenNum / totalPower / 1500.0);
	const hfRatio = hfPower / totalPower;
	const lowRatio = lowPower / totalPower;

	let sq = 0.0;
	for (let i = 0; i < nSamples; i++) sq += mono[i] * mono[i];
	const rms = Math.sqrt(sq / Math.max(1, nSamples));
	const rmsNorm = clamp01(rms / 0.25);
	const onsetDensity = duration > 0 ? onsets.length / duration : 0.0;
	const onsetNorm = clamp01(onsetDensity / 8.0);

	const chroma = chromaVector(mono, sr);
	const bass = bassChromaVector(mono, sr);
	const ending = endingChromaVector(mono, sr);
	const keyInfo = estimateKey(chroma, bass, ending);
	const key = keyInfo.key;
	const mode = keyInfo.mode;
	const keyConf = keyInfo.confidence;

	// Voice-likeness: the vocal formant band envelope must be syllabically variable (coefficient
	// of variation) and spiky (positive skew: loud syllables over a quieter bed).
	const nb = bandEnv.length;
	let bandMean = 0.0;
	for (let i = 0; i < nb; i++) bandMean += bandEnv[i];
	bandMean = nb ? bandMean / nb : 0.0;
	let bandVar = 0.0;
	let bandM3 = 0.0;
	for (let i = 0; i < nb; i++) {
		const d = bandEnv[i] - bandMean;
		bandVar += d * d;
		bandM3 += d * d * d;
	}
	const bandCv = nb ? Math.sqrt(bandVar / nb) / (bandMean + 1e-12) : 0.0;
	const bandSkew = nb && bandVar > 0.0 ? bandM3 / nb / Math.pow(bandVar / nb, 1.5) : 0.0;
	const vs =
		clamp01((bandSkew - VOCAL_SKEW_LO) / VOCAL_SKEW_SPAN) * clamp01((bandCv - VOCAL_CV_LO) / VOCAL_CV_SPAN);

	// Danceability: a steady kick / bass pulse (low-band clarity at the beat, half-note or bar
	// level, gated by how much low end the track actually has), a tempo near the dance range
	// and a healthy onset density.
	const lowAc = autocorrelation(lowEnv, 4 * Math.ceil((fps * 60.0) / TEMPO_MIN_BPM) + 4);
	const beatLag = (fps * 60.0) / bpm;
	const lowClarity = Math.max(peakNear(lowAc, beatLag), peakNear(lowAc, beatLag * 2.0), peakNear(lowAc, beatLag * 4.0));
	const tempoFit = clamp01(1.0 - Math.abs(bpm - 118.0) / 60.0);
	const densityFit = clamp01(onsetDensity / 3.0);
	const lowShare = clamp01(3.0 * lowRatio);

	const energy = clamp01(0.4 * rmsNorm + 0.3 * onsetNorm + 0.3 * clamp01(lowRatio * 1.2));
	const danceability = clamp01(0.45 * clamp01(1.15 * lowClarity) * lowShare + 0.3 * tempoFit + 0.25 * densityFit);
	const modeSign = mode === 1 ? 1.0 : -1.0;
	const valence = clamp01(0.5 + 0.25 * modeSign * keyConf + 0.2 * (centroidNorm - 0.5) + (0.1 * (bpm - 120.0)) / 80.0);
	const acousticness = clamp01(1.05 - 1.2 * hfRatio - 0.5 * onsetNorm - 0.35 * clamp01(lowRatio * 4.0));

	return {
		bpm,
		tempoConfidence: roundHalfUp(clarity, 4),
		firstBeat: roundHalfUp(grid.firstBeat, 4),
		onsetCount: onsets.length,
		key,
		mode,
		keyConfidence: roundHalfUp(keyConf, 4),
		chroma: chroma.map((c) => roundHalfUp(c, 5)),
		bassChroma: bass.map((c) => roundHalfUp(c, 5)),
		endingChroma: ending.map((c) => roundHalfUp(c, 5)),
		vocalScore: roundHalfUp(vs, 4),
		bandCv: roundHalfUp(bandCv, 4),
		bandSkew: roundHalfUp(bandSkew, 4),
		lowClarity: roundHalfUp(lowClarity, 4),
		duration: roundHalfUp(duration, 4),
		features: {
			energy: roundHalfUp(energy, 4),
			danceability: roundHalfUp(danceability, 4),
			valence: roundHalfUp(valence, 4),
			acousticness: roundHalfUp(acousticness, 4),
			instrumentalness: roundHalfUp(1.0 - vs, 4)
		}
	};
}

/** The 8-D recommender vector (all 0..1) stored in catalog metadata. */
export function featureVector(feat, lufs) {
	const f = feat.features;
	return {
		energy: f.energy,
		danceability: f.danceability,
		valence: f.valence,
		acousticness: f.acousticness,
		instrumentalness: f.instrumentalness,
		tempo: roundHalfUp(clamp01(feat.bpm / 200.0), 4),
		loudness: roundHalfUp(clamp01((lufs + 30.0) / 30.0), 4),
		mode: feat.mode
	};
}

// --------------------------------------------------------------------------- golden-vector signals (must match Python bit for bit)
/** Deterministic 4 s test signal: 120 BPM pulses + A-major triad (mono, 11025 Hz). */
export function goldenPcm() {
	const sr = ANALYSIS_RATE;
	const n = Math.floor(4.0 * sr);
	const mono = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		const t = i / sr;
		const beatPos = (t * 2.0) % 1.0;
		const env = Math.exp(-beatPos * 8.0);
		const body = 0.6 * Math.sin(2.0 * Math.PI * 55.0 * t) * env;
		const tone =
			0.25 * Math.sin(2.0 * Math.PI * 220.0 * t) +
			0.1 * Math.sin(2.0 * Math.PI * 277.18 * t) +
			0.08 * Math.sin(2.0 * Math.PI * 329.63 * t);
		mono[i] = body + tone;
	}
	return mono;
}

/** 1.2 s stereo 1 kHz sine at 48 kHz whose K-weighted loudness is -20.0 LUFS. */
export function goldenLoudnessPcm(amplitude = 0.09992322565631241) {
	const n = Math.floor(1.2 * K_SR);
	const ch = new Float64Array(n);
	for (let i = 0; i < n; i++) ch[i] = amplitude * Math.sin((2.0 * Math.PI * 1000.0 * i) / K_SR);
	return ch;
}
