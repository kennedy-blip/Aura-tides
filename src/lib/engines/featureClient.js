// AURA-TIDES · feature analysis client (worker + IndexedDB cache)
import { analyzeFeatures } from './featureMirror.js';
import { ANALYSIS_RATE } from './beatDetect.js';
import { measureLoudness } from './loudness.js';
import { readFeatureCache, writeFeatureCache } from '../db/idb.js';

const cache = new Map();
let worker = null;
let seq = 0;
const pending = new Map();

function ensureWorker() {
	if (worker) return worker;
	if (typeof Worker === 'undefined') return null;
	worker = new Worker(new URL('./featureWorker.js', import.meta.url), { type: 'module' });
	worker.onmessage = (event) => {
		const { id, ok, features, error, elapsedMs } = event.data;
		const job = pending.get(id);
		if (!job) return;
		pending.delete(id);
		if (ok) job.resolve({ features, elapsedMs, threaded: true });
		else job.reject(new Error(error));
	};
	worker.onerror = (event) => {
		for (const job of pending.values()) job.reject(new Error(event.message || 'feature worker failed'));
		pending.clear();
		worker = null;
	};
	return worker;
}

function runWorker(pcm, sampleRate) {
	const w = ensureWorker();
	if (!w) {
		const t0 = performance.now();
		return Promise.resolve({ features: analyzeFeatures(pcm, sampleRate), elapsedMs: performance.now() - t0, threaded: false });
	}
	return new Promise((resolve, reject) => {
		const id = ++seq;
		pending.set(id, { resolve, reject });
		w.postMessage({ id, pcm, sampleRate }, [pcm.buffer]);
	});
}

/** Down-mix an AudioBuffer to mono at the analysis rate (11.025 kHz). */
export async function downmix(audioBuffer, rate = ANALYSIS_RATE) {
	const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
	const frames = Math.max(1, Math.ceil(audioBuffer.duration * rate));
	const offline = new Offline(1, frames, rate);
	const source = offline.createBufferSource();
	source.buffer = audioBuffer;
	source.connect(offline.destination);
	source.start(0);
	const rendered = await offline.startRendering();
	return rendered.getChannelData(0);
}

/** Load the persisted feature cache into memory. */
export async function loadFeatureCache() {
	try {
		const stored = await readFeatureCache();
		for (const [id, features] of Object.entries(stored)) cache.set(id, features);
	} catch {
		/* cache is optional */
	}
	return cache;
}

export function cachedFeatures(trackId) {
	return cache.get(trackId) || null;
}

/** Analyse a decoded buffer in the worker; results are cached in memory and in IndexedDB. */
export async function analyzeBuffer(trackId, audioBuffer, { persist = true } = {}) {
	const cached = cache.get(trackId);
	if (cached) return { features: cached, cached: true, elapsedMs: 0, threaded: false };
	const pcm = await downmix(audioBuffer);
	const result = await runWorker(pcm, ANALYSIS_RATE);
	const features = { ...result.features, lufs: measureLoudness([audioBuffer.getChannelData(0), audioBuffer.getChannelData(audioBuffer.numberOfChannels > 1 ? 1 : 0)], audioBuffer.sampleRate) };
	cache.set(trackId, features);
	if (persist) {
		try {
			await writeFeatureCache(Object.fromEntries(cache));
		} catch {
			/* storage quota or private mode: keep the in-memory cache */
		}
	}
	return { features, cached: false, elapsedMs: result.elapsedMs, threaded: result.threaded };
}
