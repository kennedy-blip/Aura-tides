// AURA-TIDES · listening history (IndexedDB: play_history)
import { writable, get } from 'svelte/store';
import { STORES, getAll as dbGetAll, put as dbPut, putMany as dbPutMany, del as dbDel, clear as dbClear } from '../db/idb.js';

const MAX_HISTORY = 500;

export const history = writable([]);

function uid() {
	const bytes = new Uint8Array(8);
	if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hydrateHistory() {
	try {
		const rows = await dbGetAll(STORES.history);
		rows.sort((a, b) => b.ts - a.ts);
		history.set(rows.slice(0, MAX_HISTORY));
	} catch {
		history.set([]);
	}
	return get(history);
}

/** Record one play.  `ts` is the start time, `msPlayed` the audible time. */
export async function recordPlay(trackId, ts, msPlayed, completed) {
	if (!trackId || !(msPlayed > 0)) return null;
	const entry = { id: uid(), trackId, ts: Math.round(ts), msPlayed: Math.round(msPlayed), completed: Boolean(completed) };
	try {
		await dbPut(STORES.history, entry);
		const rows = get(history);
		const next = [entry, ...rows].slice(0, MAX_HISTORY);
		history.set(next);
		if (rows.length >= MAX_HISTORY) {
			const stale = rows.slice(MAX_HISTORY - 1);
			for (const row of stale) dbDel(STORES.history, row.id).catch(() => {});
		}
	} catch {
		/* storage unavailable */
	}
	return entry;
}

/** Merge remote history rows (from /sync) without creating duplicates. */
export async function mergeRemoteHistory(rows) {
	const known = new Set(get(history).map((r) => r.id));
	const fresh = rows.filter((r) => r && r.id && !known.has(r.id) && r.trackId);
	if (!fresh.length) return 0;
	await dbPutMany(STORES.history, fresh);
	await hydrateHistory();
	return fresh.length;
}

export async function clearHistory() {
	await dbClear(STORES.history);
	history.set([]);
}
