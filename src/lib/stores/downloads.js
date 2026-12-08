// AURA-TIDES · offline downloads (IndexedDB: offline_audio)
import { writable, get } from 'svelte/store';
import { saveDownload, removeDownload } from './library.js';
import { assetUrl } from './catalog.js';
import { settings } from './settings.js';
import { fileUrl, proxyUrl } from '../sources/net.js';

export const downloads = writable({ active: {}, error: null });

const CHUNK = 2 * 1024 * 1024; // what the API relay returns per request
const MAX_CHUNKS = 2048; // 4 GB of one file is already too much

export function tierFor(track) {
	return get(settings).quality === 'lossless' && track.files && track.files.lossless ? 'lossless' : 'lossy';
}

function progress(track, value) {
	downloads.update((d) => ({ ...d, active: { ...d.active, [track.id]: value } }));
}

/** Read a whole response with progress; the buffer is filled in place when the size is known. */
async function readAll(res, total, onProgress) {
	const reader = res.body && res.body.getReader ? res.body.getReader() : null;
	if (!reader) {
		const buffer = new Uint8Array(await res.arrayBuffer());
		onProgress(1);
		return buffer.buffer;
	}
	let out = total > 0 ? new Uint8Array(total) : new Uint8Array(0);
	let received = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (received + value.byteLength > out.length) {
			const grown = new Uint8Array(Math.max(received + value.byteLength, out.length * 2, 1 << 20));
			grown.set(out.subarray(0, received));
			out = grown;
		}
		out.set(value, received);
		received += value.byteLength;
		onProgress(total > 0 ? Math.min(1, received / total) : 0);
	}
	onProgress(1);
	return received === out.length ? out.buffer : out.buffer.slice(0, received);
}

/** Byte ranges stitched back together (the relay caps every response at one chunk). */
async function fetchRanges(url, expected, onProgress) {
	const parts = [];
	let offset = 0;
	let total = expected > 0 ? expected : 0;
	for (let i = 0; i < MAX_CHUNKS; i++) {
		const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + CHUNK - 1}` } });
		if (res.status !== 206 && res.status !== 200) throw new Error(`Download failed (${res.status})`);
		const part = new Uint8Array(await res.arrayBuffer());
		const range = res.headers.get('content-range');
		if (res.status === 200 && !range) {
			parts.push(part); // the whole file arrived in one piece
			onProgress(1);
			break;
		}
		parts.push(part);
		offset += part.byteLength;
		const match = /\/(\d+)$/.exec(range || '');
		if (match) total = Number(match[1]);
		if (total) onProgress(Math.min(1, offset / total));
		if (!part.byteLength || part.byteLength < CHUNK || (total && offset >= total)) break;
	}
	const out = new Uint8Array(offset);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.byteLength;
	}
	onProgress(1);
	return out.buffer;
}

async function fetchAudioFile(track, file, onProgress) {
	const urls = [fileUrl(file) || assetUrl(file.src), ...(file.alternates || [])];
	const relayable = track.source === 'world' && file.via !== 'proxy' && /^https:\/\//i.test(urls[0]);
	let lastError = null;
	// A podcast episode is read through the relay first: publishers almost never allow a
	// browser to read their audio, so asking them directly only fails in the console.
	if (relayable && track.kind === 'episode') {
		try {
			return await fetchRanges(proxyUrl(urls[0], 'audio'), file.bytes, onProgress);
		} catch (err) {
			lastError = err;
		}
	}
	for (const url of urls) {
		try {
			if (file.via === 'proxy') return await fetchRanges(url, file.bytes, onProgress);
			const res = await fetch(url);
			if (!res.ok) throw new Error(`Download failed (${res.status})`);
			return await readAll(res, Number(res.headers.get('content-length')) || file.bytes || 0, onProgress);
		} catch (err) {
			lastError = err;
		}
	}
	// A worldwide host that refuses a browser read (no CORS header): go through the relay.
	if (relayable) {
		try {
			return await fetchRanges(proxyUrl(urls[0], 'audio'), file.bytes, onProgress);
		} catch (err) {
			lastError = err;
		}
	}
	throw lastError || new Error('Download failed');
}

/** Fetch one track with progress and store it for offline playback. */
export async function downloadTrack(track) {
	const tier = tierFor(track);
	const file = track.files[tier];
	downloads.update((d) => ({ ...d, active: { ...d.active, [track.id]: 0 }, error: null }));
	try {
		if (track.downloadable === false) throw new Error('This source allows streaming only');
		const bytes = await fetchAudioFile(track, file, (value) => progress(track, value));
		await saveDownload(track, bytes, tier);
		return true;
	} catch (err) {
		downloads.update((d) => ({ ...d, error: String((err && err.message) || err) }));
		return false;
	} finally {
		downloads.update((d) => {
			const active = { ...d.active };
			delete active[track.id];
			return { ...d, active };
		});
	}
}

export async function downloadMany(tracks) {
	let ok = 0;
	for (const track of tracks) if (await downloadTrack(track)) ok += 1;
	return ok;
}

export { removeDownload };
