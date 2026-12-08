// AURA-TIDES · sync engine — replays the offline mutation queue against the Python API and
// merges what comes back.  Library and history stay in IndexedDB; the server is a replica.
import { writable, get } from 'svelte/store';
import { STORES, getAll as dbGetAll, del as dbDel } from '../db/idb.js';
import { bulkPutLibrary } from './library.js';
import { history, mergeRemoteHistory } from './history.js';
import { syncKey, isSyncKey } from './profile.js';
import { apiPost, checkApi } from '../api.js';

export const sync = writable({ state: 'idle', lastSyncedAt: 0, pending: 0, error: null });

let running = false;
let timer = null;

export async function flushSync() {
	if (running) return null;
	running = true;
	try {
		if (!(await checkApi())) {
			sync.update((s) => ({ ...s, state: 'offline' }));
			return null;
		}
		// The sync key is the library's namespace on the API — devices that share it share a library.
		const key = get(syncKey);
		if (!isSyncKey(key)) {
			sync.update((s) => ({ ...s, state: 'error', error: 'no sync key on this device' }));
			return null;
		}
		const queue = await dbGetAll(STORES.queue);
		sync.update((s) => ({ ...s, state: 'syncing', pending: queue.length, error: null }));
		const res = await apiPost('/sync', {
			deviceId: key,
			mutations: queue.map((q) => ({ id: q.id, action: q.action, payload: q.payload, ts: q.ts })),
			history: get(history).slice(0, 200)
		});
		if (!res.ok) {
			sync.update((s) => ({ ...s, state: 'error', error: res.error || `HTTP ${res.status}` }));
			return null;
		}
		for (const id of res.data.applied || []) await dbDel(STORES.queue, id);
		if ((res.data.items || []).length) await bulkPutLibrary(res.data.items);
		if ((res.data.history || []).length) await mergeRemoteHistory(res.data.history);
		sync.set({ state: 'synced', lastSyncedAt: Date.now(), pending: 0, error: null });
		return res.data;
	} finally {
		running = false;
	}
}

/** Flush shortly after a change (debounced). */
export function scheduleSync(delay = 2500) {
	if (timer) clearTimeout(timer);
	timer = setTimeout(() => {
		timer = null;
		flushSync().catch(() => {});
	}, delay);
}

/** Boot: sync once the stores are hydrated, when the network returns, and every minute. */
export function startSync() {
	flushSync().catch(() => {});
	if (typeof window === 'undefined') return;
	window.addEventListener('online', () => scheduleSync(500));
	setInterval(() => {
		if (document.visibilityState === 'visible') flushSync().catch(() => {});
	}, 60000);
}
