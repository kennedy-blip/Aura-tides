// AURA-TIDES · loudness normalisation helpers  (pure ES2024, no DOM)
//
// Playback loudness target is -14 LUFS (K-weighted, ITU-R BS.1770 gating).  The measurement
// itself lives in featureMirror.js so the browser, the worker and the Python reference share
// one implementation; this module turns it into playback gains.

import { integratedLufs, normalizationGainDb, TARGET_LUFS, K_SR } from './featureMirror.js';

export { integratedLufs, normalizationGainDb, TARGET_LUFS, K_SR };
export const MAX_NORMALIZATION_GAIN_DB = 12.0;

/**
 * Integrated loudness of a decoded buffer.
 * @param {Float32Array|Float64Array[]} channels one array per channel
 * @param {number} sampleRate
 */
export function measureLoudness(channels, sampleRate) {
	if (!channels || !channels.length) return -70.0;
	// A mono buffer is played on both speakers, so it counts as two equal channels.
	const chans = channels.length === 1 ? [channels[0], channels[0]] : channels;
	return integratedLufs(chans, sampleRate);
}

/** Gain in dB that brings a track at `lufs` to the target (clamped to ±12 dB). */
export function loudnessGainDb(lufs, target = TARGET_LUFS) {
	if (!Number.isFinite(lufs) || lufs <= -69.0) return 0.0;
	return normalizationGainDb(lufs, target, MAX_NORMALIZATION_GAIN_DB);
}

/** Linear playback gain for a track at `lufs`. */
export function loudnessGain(lufs, target = TARGET_LUFS) {
	return Math.pow(10.0, loudnessGainDb(lufs, target) / 20.0);
}

export function formatLufs(lufs) {
	return Number.isFinite(lufs) ? `${lufs.toFixed(1)} LUFS` : '—';
}
