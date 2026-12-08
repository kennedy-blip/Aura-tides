// AURA-TIDES · audio-feature worker
// Runs the JS mirror of the Python analyzer off the main thread so playback never stalls.
import { analyzeFeatures } from './featureMirror.js';

self.onmessage = (event) => {
	const { id, pcm, sampleRate } = event.data;
	try {
		const t0 = performance.now();
		const features = analyzeFeatures(pcm, sampleRate);
		self.postMessage({ id, ok: true, features, elapsedMs: performance.now() - t0 });
	} catch (err) {
		self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
	}
};
