// AURA-TIDES · tracks found in the worldwide sources, kept in memory so the player, the queue
// and the track menu resolve them by id exactly like catalog tracks.  Anything the listener
// keeps (liked, in a playlist, downloaded) is also written to IndexedDB by the library store
// and registered again on the next start.
import { writable } from 'svelte/store';

const MAX_TRACKS = 1500;
const EVICT = 300;

export const worldTracks = writable({});
const order = [];
const known = new Set();

/** Add or refresh worldwide tracks (duplicates by id are ignored). */
export function registerTracks(tracks) {
	const list = (Array.isArray(tracks) ? tracks : [tracks]).filter((t) => t && t.id);
	if (!list.length) return;
	for (const track of list) {
		if (!known.has(track.id)) {
			known.add(track.id);
			order.push(track.id);
		}
	}
	let dropped = null;
	if (order.length > MAX_TRACKS) {
		dropped = order.splice(0, EVICT);
		for (const id of dropped) known.delete(id);
	}
	worldTracks.update((map) => {
		const next = { ...map };
		if (dropped) for (const id of dropped) delete next[id];
		for (const track of list) next[track.id] = track;
		return next;
	});
}
