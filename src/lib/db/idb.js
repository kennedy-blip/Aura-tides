// AURA-TIDES · IndexedDB layer  (aura_tides_db_v1)
//
// Five object stores:
//   listener_profile   profile, settings, feature cache (keyPath id)
//   library_items      likes, saved albums/playlists, user playlists (keyPath id, index kind)
//   offline_audio      downloaded / imported audio blobs (keyPath id)
//   play_history       listening history (keyPath id, indexes ts + trackId)
//   offline_sync_queue mutations made while offline, replayed by the sync engine (keyPath id)
//
// Every operation is timed so the Inspector can show the p95 latency (target: < 8 ms).

export const DB_NAME = 'aura_tides_db_v1';
export const DB_VERSION = 1;

export const STORES = {
	profile: 'listener_profile',
	library: 'library_items',
	audio: 'offline_audio',
	history: 'play_history',
	queue: 'offline_sync_queue'
};

export const PROFILE_KEY = 'profile';
export const SETTINGS_KEY = 'settings';
export const FEATURE_CACHE_KEY = 'feature-cache';

const MAX_SAMPLES = 400;
const samples = [];
let dbPromise = null;

export const dbMetrics = {
	get count() {
		return samples.length;
	},
	get p50() {
		return percentile(samples, 0.5);
	},
	get p95() {
		return percentile(samples, 0.95);
	},
	get max() {
		return samples.length ? Math.max(...samples) : 0;
	},
	reset() {
		samples.length = 0;
	}
};

function percentile(values, p) {
	if (!values.length) return 0;
	const sorted = values.slice().sort((a, b) => a - b);
	const idx = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
	return sorted[Math.max(0, idx)];
}

function now() {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function timed(label, promise) {
	const t0 = now();
	return promise.then(
		(value) => {
			samples.push(now() - t0);
			if (samples.length > MAX_SAMPLES) samples.shift();
			return value;
		},
		(err) => {
			samples.push(now() - t0);
			if (samples.length > MAX_SAMPLES) samples.shift();
			err.dbOperation = label;
			throw err;
		}
	);
}

function req(request) {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function done(tx) {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
	});
}

/** Open (and migrate) the database.  Safe to call many times. */
export function openDb() {
	if (dbPromise) return dbPromise;
	if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB is not available'));
	dbPromise = new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(STORES.profile)) {
				db.createObjectStore(STORES.profile, { keyPath: 'id' });
			}
			if (!db.objectStoreNames.contains(STORES.library)) {
				const s = db.createObjectStore(STORES.library, { keyPath: 'id' });
				s.createIndex('kind', 'kind', { unique: false });
			}
			if (!db.objectStoreNames.contains(STORES.audio)) {
				db.createObjectStore(STORES.audio, { keyPath: 'id' });
			}
			if (!db.objectStoreNames.contains(STORES.history)) {
				const s = db.createObjectStore(STORES.history, { keyPath: 'id' });
				s.createIndex('ts', 'ts', { unique: false });
				s.createIndex('trackId', 'trackId', { unique: false });
			}
			if (!db.objectStoreNames.contains(STORES.queue)) {
				const s = db.createObjectStore(STORES.queue, { keyPath: 'id' });
				s.createIndex('ts', 'ts', { unique: false });
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => {
			dbPromise = null;
			reject(request.error);
		};
		request.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'));
	});
	return dbPromise;
}

/** Close the connection (tests / hot reload). */
export async function closeDb() {
	if (!dbPromise) return;
	const db = await dbPromise;
	db.close();
	dbPromise = null;
}

export async function get(store, key) {
	const db = await openDb();
	return timed(`get ${store}`, req(db.transaction(store, 'readonly').objectStore(store).get(key)));
}

export async function getAll(store, { index, query, count } = {}) {
	const db = await openDb();
	const tx = db.transaction(store, 'readonly');
	const os = tx.objectStore(store);
	const source = index ? os.index(index) : os;
	return timed(`getAll ${store}`, req(source.getAll(query ?? null, count)));
}

export async function put(store, value) {
	const db = await openDb();
	const tx = db.transaction(store, 'readwrite');
	tx.objectStore(store).put(value);
	await timed(`put ${store}`, done(tx));
	return value;
}

export async function putMany(store, values) {
	if (!values.length) return values;
	const db = await openDb();
	const tx = db.transaction(store, 'readwrite');
	const os = tx.objectStore(store);
	for (const v of values) os.put(v);
	await timed(`putMany ${store}`, done(tx));
	return values;
}

export async function del(store, key) {
	const db = await openDb();
	const tx = db.transaction(store, 'readwrite');
	tx.objectStore(store).delete(key);
	return timed(`delete ${store}`, done(tx));
}

export async function clear(store) {
	const db = await openDb();
	const tx = db.transaction(store, 'readwrite');
	tx.objectStore(store).clear();
	return timed(`clear ${store}`, done(tx));
}

export async function count(store) {
	const db = await openDb();
	return timed(`count ${store}`, req(db.transaction(store, 'readonly').objectStore(store).count()));
}

/** Bytes stored per store (blobs counted by size, records by a cheap estimate). */
export async function dbStats() {
	const db = await openDb();
	const names = Array.from(db.objectStoreNames);
	const out = { name: db.name, version: db.version, stores: {} };
	for (const name of names) {
		const rows = await getAll(name);
		let bytes = 0;
		for (const row of rows) {
			const blob = row.blob || row.data;
			bytes += blob && blob.byteLength ? blob.byteLength : JSON.stringify(row).length;
		}
		out.stores[name] = { records: rows.length, bytes };
	}
	return out;
}

/** Run a mixed read/write workload and report latency percentiles in ms. */
export async function measureOps(iterations = 60) {
	const probe = `__probe_${Date.now()}`;
	const scratch = `${STORES.queue}:${probe}`;
	await put(STORES.queue, { id: scratch, action: 'probe', payload: null, ts: 0, attempts: 0 });
	dbMetrics.reset();
	const t0 = now();
	for (let i = 0; i < iterations; i++) {
		if (i % 3 === 0) await put(STORES.queue, { id: scratch, action: 'probe', payload: { i }, ts: i, attempts: 0 });
		else await get(STORES.queue, scratch);
	}
	const total = now() - t0;
	const result = { iterations, totalMs: total, p50: dbMetrics.p50, p95: dbMetrics.p95, max: dbMetrics.max, pass: dbMetrics.p95 < 8 };
	await del(STORES.queue, scratch);
	return result;
}

/** Small helper for the feature cache (one record holding every track's analysis). */
export async function readFeatureCache() {
	const row = await get(STORES.profile, FEATURE_CACHE_KEY);
	return row && row.features ? row.features : {};
}

export async function writeFeatureCache(features) {
	return put(STORES.profile, { id: FEATURE_CACHE_KEY, features, updatedAt: Date.now() });
}
