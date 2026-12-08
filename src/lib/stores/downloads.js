// AURA-TIDES · offline downloads (IndexedDB: offline_audio)
import { writable, get } from 'svelte/store';
import { saveDownload, removeDownload } from './library.js';
import { assetUrl } from './catalog.js';
import { settings } from './settings.js';

export const downloads = writable({ active: {}, error: null });

export function tierFor(track) {
	return get(settings).quality === 'lossless' && track.files && track.files.lossless ? 'lossless' : 'lossy';
}

/** Fetch one track with progress and store it for offline playback. */
export async function downloadTrack(track) {
	const tier = tierFor(track);
	downloads.update((d) => ({ ...d, active: { ...d.active, [track.id]: 0 }, error: null }));
	try {
		const res = await fetch(assetUrl(track.files[tier].src));
		if (!res.ok) throw new Error(`Download failed (${res.status})`);
		const total = Number(res.headers.get('content-length')) || track.files[tier].bytes || 1;
		const reader = res.body && res.body.getReader ? res.body.getReader() : null;
		let bytes;
		if (reader) {
			const chunks = [];
			let received = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				chunks.push(value);
				received += value.byteLength;
				downloads.update((d) => ({ ...d, active: { ...d.active, [track.id]: Math.min(1, received / total) } }));
			}
			bytes = new Uint8Array(received);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.byteLength;
			}
			bytes = bytes.buffer;
		} else {
			bytes = await res.arrayBuffer();
		}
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
