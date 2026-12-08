// AURA-TIDES · live acceptance measurements (run in the browser through OfflineAudioContext)
// Every function renders the *real* Web Audio graph the engine uses and returns plain numbers.

import { crossfadeCurves } from './crossfade.js';
import { EQ_FREQUENCIES } from './equalizer.js';
import { goldenLoudnessPcm, integratedLufs, normalizationGainDb, TARGET_LUFS } from './featureMirror.js';

function offline(channels, frames, sampleRate) {
	const Ctor = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
	return new Ctor(channels, frames, sampleRate);
}

/** Equal-power crossfade as scheduled by the engine: gains at start / midpoint / end. */
export async function measureCrossfade(sampleRate = 48000) {
	const ctx = offline(2, sampleRate * 2, sampleRate);
	const buffer = ctx.createBuffer(1, sampleRate * 2, sampleRate);
	buffer.getChannelData(0).fill(1.0);
	const a = ctx.createBufferSource();
	const b = ctx.createBufferSource();
	a.buffer = buffer;
	b.buffer = buffer;
	const ga = ctx.createGain();
	const gb = ctx.createGain();
	const merger = ctx.createChannelMerger(2);
	a.connect(ga).connect(merger, 0, 0);
	b.connect(gb).connect(merger, 0, 1);
	merger.connect(ctx.destination);
	const { outgoing, incoming } = crossfadeCurves();
	ga.gain.setValueAtTime(1, 0);
	ga.gain.setValueCurveAtTime(outgoing, 0.5, 1.0);
	gb.gain.setValueAtTime(0, 0);
	gb.gain.setValueCurveAtTime(incoming, 0.5, 1.0);
	a.start(0);
	b.start(0);
	const out = await ctx.startRendering();
	const L = out.getChannelData(0);
	const R = out.getChannelData(1);
	const at = (t) => Math.round(t * sampleRate);
	return {
		start: [L[at(0.5)], R[at(0.5)]],
		mid: [L[at(1.0)], R[at(1.0)]],
		end: [L[at(1.5) - 1], R[at(1.5) - 1]],
		pass: Math.abs(L[at(1.0)] - 0.7071) < 0.001 && Math.abs(R[at(1.0)] - 0.7071) < 0.001
	};
}

/**
 * Amplitude of a steady tone by quadrature demodulation over whole periods (exact regardless
 * of where the waveform's peaks fall between samples).
 */
function toneAmplitude(data, freq, sampleRate, from) {
	const period = sampleRate / freq;
	const cycles = Math.max(1, Math.floor((data.length - from) / period));
	const n = Math.round(cycles * period);
	let re = 0;
	let im = 0;
	for (let i = 0; i < n; i++) {
		const phase = (2 * Math.PI * freq * (from + i)) / sampleRate;
		re += data[from + i] * Math.cos(phase);
		im -= data[from + i] * Math.sin(phase);
	}
	return (2 * Math.hypot(re, im)) / n;
}

/** Response of the 10-band chain (real BiquadFilterNodes) at the given probe frequencies. */
export async function measureEq(eq, probes = [31, 1000, 16000], sampleRate = 48000) {
	const results = [];
	for (const freq of probes) {
		const ctx = offline(1, Math.round(sampleRate * 0.6), sampleRate);
		const osc = ctx.createOscillator();
		osc.frequency.value = freq;
		let node = osc;
		for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
			const f = ctx.createBiquadFilter();
			f.type = 'peaking';
			f.frequency.value = EQ_FREQUENCIES[i];
			f.Q.value = eq.q; // peaking: linear Q
			f.gain.value = eq.enabled ? eq.bands[i] : 0;
			node.connect(f);
			node = f;
		}
		const preamp = ctx.createGain();
		preamp.gain.value = eq.enabled ? Math.pow(10, eq.preampDb / 20) : 1;
		node.connect(preamp);
		preamp.connect(ctx.destination);
		osc.start(0);
		const out = await ctx.startRendering();
		const data = out.getChannelData(0);
		const amplitude = toneAmplitude(data, freq, sampleRate, Math.round(sampleRate * 0.3));
		results.push({ freq, gainDb: 20 * Math.log10(amplitude) });
	}
	return results;
}

/** Two sources scheduled back to back must produce one continuous waveform (no gap, no overlap). */
export async function measureGapless(sampleRate = 48000) {
	const frames = sampleRate;
	const freq = 100; // 480 samples per period at 48 kHz: the boundary falls on a zero crossing
	const ctx = offline(1, frames * 2 + 16, sampleRate);
	const make = () => {
		const buffer = ctx.createBuffer(1, frames, sampleRate);
		const d = buffer.getChannelData(0);
		for (let i = 0; i < frames; i++) d[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate);
		return buffer;
	};
	const a = ctx.createBufferSource();
	const b = ctx.createBufferSource();
	a.buffer = make();
	b.buffer = make();
	a.connect(ctx.destination);
	b.connect(ctx.destination);
	a.start(0);
	b.start(frames / sampleRate);
	const out = await ctx.startRendering();
	const data = out.getChannelData(0);
	let maxError = 0;
	let gapSamples = 0;
	for (let i = 0; i < frames * 2; i++) {
		const expected = Math.sin((2 * Math.PI * freq * i) / sampleRate);
		const err = Math.abs(data[i] - expected);
		if (err > maxError) maxError = err;
		if (err > 1e-3) gapSamples += 1;
	}
	return { maxError, gapSamples, boundary: [data[frames - 1], data[frames]], pass: maxError < 1e-4 && gapSamples === 0 };
}

/** −20 LUFS test tone → normalisation gain (target −14 LUFS). */
export function measureLoudness() {
	const ch = goldenLoudnessPcm();
	const lufs = integratedLufs([ch, ch], 48000);
	const gainDb = normalizationGainDb(lufs);
	return { lufs, gainDb, target: TARGET_LUFS, normalized: lufs + gainDb, pass: Math.abs(lufs + 20) < 0.1 && Math.abs(lufs + gainDb + 14) < 0.5 };
}
