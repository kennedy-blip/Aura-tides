// AURA-TIDES · offline downloads (IndexedDB: offline_audio)
//
// Inside the Android app the file is handed to the app's own download service (TideDownloads):
// it keeps downloading in the background — with a progress notification and a notification when
// the track is finished — and survives the app being closed.  The page imports each finished
// file (read in chunks through the bridge) into offline_audio.  On the web the bytes are
// fetched here, as before.
import { writable, get } from 'svelte/store';
import { saveDownload, removeDownload as dropDownload, portableTrack, library } from './library.js';
import { assetUrl, trackMap } from './catalog.js';
import { registerTracks } from './worldRegistry.js';
import { settings } from './settings.js';
import { showToast } from './ui.js';
import { fileUrl, proxyUrl } from '../sources/net.js';
import { isNative, nativePlugin } from '../native.js';

/**
 * active: track id → 0…1 while a download runs · queue: track id → { title, artist, received,
 * total, fraction, state, error } for the offline screen · native: the background service is there.
 */
export const downloads = writable({ active: {}, queue: {}, error: null, native: false, ready: false });

const CHUNK = 2 * 1024 * 1024; // what the API relay returns per request
const MAX_CHUNKS = 2048; // 4 GB of one file is already too much
const READ_CHUNK = 1024 * 1024; // what the native side returns per read
const AUTO_LIMIT = 25; // liked tracks fetched automatically in one go

/** 'lossless' when the listener wants the best file and the track has one, else 'lossy'. */
export function tierFor(track) {
	const best = (get(settings).downloadQuality || 'best') === 'best' && get(settings).quality === 'lossless';
	return best && track.files && track.files.lossless ? 'lossless' : 'lossy';
}

function progress(track, value) {
	downloads.update((d) => ({
		...d,
		active: { ...d.active, [track.id]: value },
		queue: { ...d.queue, [track.id]: { id: track.id, title: track.title, artist: track.artist, received: 0, total: 0, fraction: value, state: 'running', error: '' } }
	}));
}

function clear(trackId) {
	downloads.update((d) => {
		const active = { ...d.active };
		const queue = { ...d.queue };
		delete active[trackId];
		delete queue[trackId];
		return { ...d, active, queue };
	});
}

// ------------------------------------------------------------------ web: fetch the bytes here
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

// ------------------------------------------------------------------ Android: the background service
/** Every address the native downloader may try, best first. */
export function downloadUrls(track, file) {
	const urls = [];
	const add = (url) => {
		if (/^https?:\/\//i.test(url || '') && !urls.includes(url)) urls.push(url);
	};
	const primary = fileUrl(file) || assetUrl(file.src);
	add(primary);
	for (const alternate of file.alternates || []) add(alternate);
	// A host that refuses a direct read, or needs the Referer the relay adds: the relay answers
	// in ranges too, and the native downloader stitches them.
	const upstream = file.upstream || primary;
	if (track.source === 'world' && /^https:\/\//i.test(upstream || '')) add(proxyUrl(upstream, 'audio'));
	return urls;
}

function decodeBase64(text) {
	if (!text) return new Uint8Array(0);
	const binary = atob(text);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

/** Read a finished native download into one ArrayBuffer. */
async function readNativeFile(plugin, path) {
	const parts = [];
	let offset = 0;
	for (let i = 0; i < MAX_CHUNKS; i++) {
		const chunk = await plugin.readChunk({ path, offset, length: READ_CHUNK });
		const bytes = decodeBase64(chunk.data || '');
		parts.push(bytes);
		offset += bytes.length;
		if (chunk.eof || !bytes.length) break;
	}
	const out = new Uint8Array(offset);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out.buffer;
}

const importing = new Set();

/** Store a finished native download for offline playback and let the service forget it. */
async function importJob(job, plugin) {
	if (importing.has(job.id)) return;
	importing.add(job.id);
	try {
		const track = get(trackMap)[job.id] || job.track;
		if (!track || !job.path) throw new Error('the downloaded track is unknown');
		registerTracks([track]);
		const buffer = await readNativeFile(plugin, job.path);
		const tier = job.tier === 'lossless' && track.files && track.files.lossless ? 'lossless' : 'lossy';
		await saveDownload(track, buffer, tier);
		clear(job.id);
		showToast(`Downloaded “${track.title}” for offline playback`);
		await plugin.forget({ id: job.id }).catch(() => {});
		await plugin.removeFile({ path: job.path }).catch(() => {});
	} catch (err) {
		const message = String((err && err.message) || err);
		downloads.update((d) => ({
			...d,
			error: message,
			queue: { ...d.queue, [job.id]: { ...(d.queue[job.id] || { id: job.id, title: job.title, artist: job.artist }), state: 'failed', error: message } }
		}));
	} finally {
		importing.delete(job.id);
	}
}

function describe(job, state) {
	const total = Number(job.total) || Number(job.bytes) || 0;
	const received = Number(job.received) || 0;
	return {
		id: job.id,
		title: job.title || (job.track && job.track.title) || job.id,
		artist: job.artist || (job.track && job.track.artist) || '',
		received,
		total,
		fraction: total > 0 ? Math.min(1, received / total) : 0,
		state,
		error: job.error || job.message || ''
	};
}

let syncing = false;

/** Ask the service what it is doing: queue, progress, finished files waiting to be imported. */
export async function syncFromNative() {
	const plugin = isNative() ? nativePlugin('TideDownloads') : null;
	if (!plugin || syncing) return;
	syncing = true;
	try {
		const { jobs } = await plugin.list();
		const seen = new Set();
		for (const job of jobs || []) {
			seen.add(job.id);
			if (job.state === 'done' && job.path) {
				downloads.update((d) => ({ ...d, queue: { ...d.queue, [job.id]: describe(job, 'done') } }));
				importJob(job, plugin);
			} else if (job.state === 'failed') {
				downloads.update((d) => ({ ...d, queue: { ...d.queue, [job.id]: describe(job, 'failed') }, error: job.error || d.error }));
			} else {
				const entry = describe(job, job.state || 'queued');
				downloads.update((d) => ({ ...d, active: { ...d.active, [job.id]: entry.fraction }, queue: { ...d.queue, [job.id]: entry } }));
			}
		}
		// Anything the service no longer knows about (cancelled, or imported by another page).
		downloads.update((d) => {
			const active = { ...d.active };
			const queue = { ...d.queue };
			for (const id of Object.keys(queue)) {
				if (seen.has(id) || importing.has(id)) continue;
				delete active[id];
				delete queue[id];
			}
			return { ...d, active, queue };
		});
	} catch {
		/* the service is not reachable right now: the queue is read again later */
	} finally {
		syncing = false;
	}
}

let bound = false;
function bindNative(plugin) {
	if (bound) return;
	bound = true;
	plugin.addListener('progress', (event) => {
		if (!event || !event.id) return;
		const entry = describe(event, event.state || 'running');
		downloads.update((d) => ({ ...d, active: { ...d.active, [event.id]: entry.fraction }, queue: { ...d.queue, [event.id]: entry } }));
	});
	// A finished or failed job is read from the service itself, so one code path serves both
	// the live events and what is found after the app was closed.
	plugin.addListener('done', () => syncFromNative());
	plugin.addListener('failed', () => syncFromNative());
}

let lastLikes = 0;
let watching = false;
function watchLikes() {
	if (watching) return;
	watching = true;
	library.subscribe((state) => {
		if (!state.ready) return;
		const grew = state.likes.length > lastLikes;
		lastLikes = state.likes.length;
		if (grew && get(settings).autoDownloadLikes) autoDownloadLikes();
	});
}

/** Call once at start-up: binds the native events and imports what the service finished meanwhile. */
export async function initDownloads() {
	const plugin = isNative() ? nativePlugin('TideDownloads') : null;
	downloads.update((d) => ({ ...d, native: Boolean(plugin), ready: true }));
	if (plugin) {
		bindNative(plugin);
		await syncFromNative();
	}
	watchLikes();
	if (get(settings).autoDownloadLikes) autoDownloadLikes();
	return Boolean(plugin);
}

/** Stop a running or queued download (and drop a finished file that was not imported yet). */
export async function cancelDownload(trackId) {
	const plugin = isNative() ? nativePlugin('TideDownloads') : null;
	if (plugin) {
		try {
			await plugin.cancel({ id: trackId });
		} catch {
			/* already gone */
		}
	}
	clear(trackId);
}

function onMetered() {
	const connection = typeof navigator !== 'undefined' ? navigator.connection : null;
	if (!connection) return false;
	if (connection.saveData) return true;
	return typeof connection.type === 'string' ? !['wifi', 'ethernet'].includes(connection.type) : false;
}

/**
 * Fetch every liked track that is not on the device yet.  Inside the app the service waits for
 * Wi-Fi by itself (`wifiOnly`); on the web a mobile connection is left alone.
 */
export async function autoDownloadLikes() {
	if (!get(settings).autoDownloadLikes || get(settings).dataSaver) return 0;
	const native = isNative() && Boolean(nativePlugin('TideDownloads'));
	if (!native && onMetered()) return 0;
	const state = get(downloads);
	const stored = new Set(get(library).downloads.map((d) => d.id));
	const tracks = get(library).likes
		.map((item) => get(trackMap)[item.refId])
		.filter((track) => track && track.downloadable !== false && !stored.has(track.id) && state.active[track.id] === undefined && !state.queue[track.id])
		.slice(0, AUTO_LIMIT);
	let started = 0;
	for (const track of tracks) if (await downloadTrack(track, { wifiOnly: true })) started += 1;
	if (started) showToast(`Auto-downloading ${started} liked track${started === 1 ? '' : 's'}`);
	return started;
}

/**
 * Fetch one track with progress and store it for offline playback.
 * @returns {Promise<'done'|'queued'|null>} 'queued' when the Android service took it over.
 */
export async function downloadTrack(track, { wifiOnly = false } = {}) {
	if (!track || track.downloadable === false) {
		downloads.update((d) => ({ ...d, error: 'This source allows streaming only' }));
		return null;
	}
	const tier = tierFor(track);
	const file = track.files && track.files[tier];
	if (!file) return null;
	const plugin = isNative() ? nativePlugin('TideDownloads') : null;
	let queued = false;
	downloads.update((d) => ({ ...d, active: { ...d.active, [track.id]: 0 }, queue: { ...d.queue, [track.id]: { id: track.id, title: track.title, artist: track.artist, received: 0, total: file.bytes || 0, fraction: 0, state: 'queued', error: '' } }, error: null }));
	try {
		if (plugin) {
			const urls = downloadUrls(track, file);
			if (!urls.length) throw new Error('This source has no address to download');
			await plugin.enqueue({ id: track.id, urls, title: track.title, artist: track.artist, mime: file.mime, bytes: file.bytes || 0, wifiOnly, track: portableTrack(track), tier });
			queued = true;
			return 'queued';
		}
		const bytes = await fetchAudioFile(track, file, (value) => progress(track, value));
		await saveDownload(track, bytes, tier);
		return 'done';
	} catch (err) {
		downloads.update((d) => ({ ...d, error: String((err && err.message) || err) }));
		return null;
	} finally {
		if (!queued) clear(track.id);
	}
}

/** Download a list one after another.  On Android every track is handed to the service at once. */
export async function downloadMany(tracks, options = {}) {
	const out = { done: 0, queued: 0, failed: 0 };
	for (const track of tracks) {
		const result = await downloadTrack(track, options);
		if (result === 'done') out.done += 1;
		else if (result === 'queued') out.queued += 1;
		else out.failed += 1;
	}
	return out;
}

/** Remove the offline copy (and stop a download of the same track). */
export async function removeDownload(trackId) {
	await cancelDownload(trackId);
	return dropDownload(trackId);
}
