// AURA-TIDES · library (likes, saved albums / playlists, user playlists, local imports)
// Persisted in IndexedDB: library_items (+ offline_audio for imported / downloaded blobs,
// offline_sync_queue for mutations made while the API is unreachable).
import { writable, derived, get } from 'svelte/store';
import { invalidateTrack } from './player.js';
import { STORES, get as dbGet, getAll as dbGetAll, put as dbPut, putMany as dbPutMany, del as dbDel } from '../db/idb.js';
import { catalog, trackMap } from './catalog.js';
import { registerTracks } from './worldRegistry.js';

function uid(prefix) {
	const bytes = new Uint8Array(6);
	if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
	return `${prefix}-${Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10)}`;
}

export const library = writable({
	ready: false,
	likes: [],
	savedAlbums: [],
	savedPlaylists: [],
	playlists: [],
	imports: [],
	world: [],
	downloads: []
});

export const likedIds = derived(library, (l) => l.likes.map((i) => i.refId));
export const likedSet = derived(library, (l) => new Set(l.likes.map((i) => i.refId)));
export const userPlaylists = derived(library, (l) => l.playlists);

function snapshot(items) {
	const likes = items.filter((i) => i.kind === 'like');
	return {
		likes,
		savedAlbums: items.filter((i) => i.kind === 'album'),
		savedPlaylists: items.filter((i) => i.kind === 'playlist'),
		playlists: items.filter((i) => i.kind === 'user-playlist').sort((a, b) => b.updatedAt - a.updatedAt),
		imports: items.filter((i) => i.kind === 'import').map((i) => i.track),
		world: items.filter((i) => i.kind === 'world' && i.track).map((i) => i.track)
	};
}

/** Queue a mutation for the API (the sync engine flushes it when the network is up). */
export function enqueueSync(action, payload) {
	return dbPut(STORES.queue, { id: uid('sync'), action, payload, ts: Date.now(), attempts: 0 }).catch(() => {});
}

export async function hydrateLibrary() {
	let items = [];
	let audio = [];
	try {
		items = await dbGetAll(STORES.library);
		audio = await dbGetAll(STORES.audio);
	} catch {
		/* storage unavailable */
	}
	const base = snapshot(items);
	library.set({ ...base, ready: true, downloads: audio.filter((a) => a.origin === 'download').map((a) => ({ id: a.id, bytes: a.bytes, mime: a.mime, savedAt: a.savedAt, tier: a.tier })) });
	mergeImports(base.imports);
	registerTracks(base.world);
	return get(library);
}

function mergeImports(imports) {
	catalog.update((c) => {
		const known = new Set(c.tracks.map((t) => t.id));
		const fresh = imports.filter((t) => !known.has(t.id));
		return fresh.length ? { ...c, tracks: [...c.tracks, ...fresh] } : c;
	});
}

async function refresh() {
	const items = await dbGetAll(STORES.library);
	library.update((l) => ({ ...l, ...snapshot(items) }));
}

// ------------------------------------------------------------------ worldwide tracks
/**
 * Remember a track from a worldwide source on this device (and, through sync, on the
 * listener's other devices) so likes, playlists and downloads still resolve after a reload.
 */
/**
 * The copy of a worldwide track that is safe to store or hand to the native downloader: a
 * relayed file keeps its upstream address, so the relay URL is rebuilt for each device.
 */
export function portableTrack(track) {
	const file = track && track.files && track.files.lossy;
	return file && file.via === 'proxy' && file.upstream ? { ...track, files: { lossy: { ...file, src: file.upstream } } } : track;
}

export async function keepWorldTrack(track) {
	if (!track || track.source !== 'world') return;
	const portable = portableTrack(track);
	await dbPut(STORES.library, { id: `world:${track.id}`, kind: 'world', refId: track.id, track: portable, addedAt: Date.now() });
	enqueueSync('world-save', { trackId: track.id, track: portable });
}

function keepWorldTrackById(trackId) {
	const track = get(trackMap)[trackId];
	return track && track.source === 'world' ? keepWorldTrack(track).catch(() => {}) : Promise.resolve();
}

// ------------------------------------------------------------------ likes / saves
export async function toggleLike(trackId) {
	const id = `like:${trackId}`;
	const existing = get(library).likes.find((i) => i.id === id);
	if (existing) {
		await dbDel(STORES.library, id);
		enqueueSync('unlike', { trackId });
	} else {
		await dbPut(STORES.library, { id, kind: 'like', refId: trackId, addedAt: Date.now() });
		enqueueSync('like', { trackId });
		await keepWorldTrackById(trackId);
	}
	await refresh();
	return !existing;
}

export function isLiked(trackId) {
	return get(library).likes.some((i) => i.refId === trackId);
}

export async function toggleSave(kind, refId) {
	if (!['album', 'playlist'].includes(kind)) return false;
	const id = `${kind}:${refId}`;
	const list = kind === 'album' ? get(library).savedAlbums : get(library).savedPlaylists;
	const existing = list.find((i) => i.id === id);
	if (existing) {
		await dbDel(STORES.library, id);
		enqueueSync(`unsave-${kind}`, { refId });
	} else {
		await dbPut(STORES.library, { id, kind, refId, addedAt: Date.now() });
		enqueueSync(`save-${kind}`, { refId });
	}
	await refresh();
	return !existing;
}

export function isSaved(kind, refId) {
	const list = kind === 'album' ? get(library).savedAlbums : get(library).savedPlaylists;
	return list.some((i) => i.refId === refId);
}

// ------------------------------------------------------------------ user playlists
export async function createPlaylist(title, trackIds = []) {
	const now = Date.now();
	const playlist = { id: uid('playlist'), kind: 'user-playlist', title: String(title || 'New playlist').trim() || 'New playlist', description: '', trackIds: [...trackIds], createdAt: now, updatedAt: now };
	await dbPut(STORES.library, playlist);
	enqueueSync('playlist-create', { id: playlist.id, title: playlist.title, trackIds: playlist.trackIds });
	await Promise.all(playlist.trackIds.map(keepWorldTrackById));
	await refresh();
	return playlist;
}

async function mutatePlaylist(id, fn, action = 'playlist-update') {
	const item = await dbGet(STORES.library, id);
	if (!item || item.kind !== 'user-playlist') return null;
	const next = fn({ ...item, trackIds: [...item.trackIds] });
	if (!next) return null;
	next.updatedAt = Date.now();
	await dbPut(STORES.library, next);
	enqueueSync(action, { id, title: next.title, trackIds: next.trackIds });
	await refresh();
	return next;
}

export function renamePlaylist(id, title) {
	return mutatePlaylist(id, (p) => {
		p.title = String(title || '').trim() || p.title;
		return p;
	});
}

export function addToPlaylist(id, trackId) {
	const kept = keepWorldTrackById(trackId);
	return kept.then(() =>
		mutatePlaylist(
			id,
			(p) => {
				if (p.trackIds.includes(trackId)) return null;
				p.trackIds.push(trackId);
				return p;
			},
			'playlist-add'
		)
	);
}

export function removeFromPlaylist(id, trackId) {
	return mutatePlaylist(id, (p) => {
		p.trackIds = p.trackIds.filter((t) => t !== trackId);
		return p;
	}, 'playlist-remove');
}

export function reorderPlaylist(id, from, to) {
	return mutatePlaylist(id, (p) => {
		if (from < 0 || to < 0 || from >= p.trackIds.length || to >= p.trackIds.length) return null;
		const [moved] = p.trackIds.splice(from, 1);
		p.trackIds.splice(to, 0, moved);
		return p;
	}, 'playlist-reorder');
}

export async function deletePlaylist(id) {
	await dbDel(STORES.library, id);
	enqueueSync('playlist-delete', { id });
	await refresh();
}

// ------------------------------------------------------------------ offline downloads
export async function isDownloaded(trackId) {
	try {
		return Boolean(await dbGet(STORES.audio, trackId));
	} catch {
		return false;
	}
}

export async function saveDownload(track, arrayBuffer, tier) {
	await dbPut(STORES.audio, { id: track.id, blob: arrayBuffer, mime: track.files[tier].mime, bytes: arrayBuffer.byteLength, origin: 'download', tier, savedAt: Date.now() });
	enqueueSync('download', { trackId: track.id, tier, bytes: arrayBuffer.byteLength });
	await keepWorldTrack(track);
	// From here on the track plays from the device (also without a connection).
	invalidateTrack(track.id);
	library.update((l) => ({ ...l, downloads: [...l.downloads.filter((d) => d.id !== track.id), { id: track.id, bytes: arrayBuffer.byteLength, mime: track.files[tier].mime, savedAt: Date.now(), tier }] }));
}

export async function removeDownload(trackId) {
	await dbDel(STORES.audio, trackId);
	enqueueSync('download-remove', { trackId });
	invalidateTrack(trackId);
	library.update((l) => ({ ...l, downloads: l.downloads.filter((d) => d.id !== trackId) }));
}

// ------------------------------------------------------------------ local imports
/**
 * Import a local audio file: the blob goes to offline_audio, the decoded buffer is analysed
 * in the feature worker and the resulting track is added to the catalog.
 * @param {File} file
 * @param {(arrayBuffer: ArrayBuffer) => Promise<AudioBuffer>} decode
 * @param {(id: string, buffer: AudioBuffer) => Promise<{features: object}>} analyze
 */
export async function importFile(file, decode, analyze) {
	const id = uid('imp');
	const arrayBuffer = await file.arrayBuffer();
	const buffer = await decode(arrayBuffer.slice(0));
	const analysis = await analyze(id, buffer);
	const f = analysis.features;
	const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Imported track';
	const track = {
		id,
		title,
		artist: 'Local file',
		album: 'Imported',
		albumId: 'al-imported',
		artistId: 'ar-local',
		genre: 'Imported',
		year: new Date().getFullYear(),
		moods: [],
		explicit: false,
		duration: Math.round(buffer.duration * 1000) / 1000,
		bpm: f.bpm,
		tempoConfidence: f.tempoConfidence,
		firstBeat: f.firstBeat,
		key: f.key,
		mode: f.mode,
		keyConfidence: f.keyConfidence,
		vocalScore: f.vocalScore,
		lufs: Math.round(f.lufs * 1000) / 1000,
		features: f.features,
		files: { lossy: { src: `idb://${id}`, mime: file.type || 'audio/mpeg', codec: 'Local file', bytes: arrayBuffer.byteLength } },
		hasLyrics: false,
		vocal: f.vocalScore > 0.5,
		license: 'Local file',
		source: 'import',
		artwork: '',
		palette: ['#1b2333', '#27344d', '#35486a', '#4a6391']
	};
	await dbPut(STORES.audio, { id, blob: arrayBuffer, mime: track.files.lossy.mime, bytes: arrayBuffer.byteLength, origin: 'import', savedAt: Date.now() });
	await dbPut(STORES.library, { id: `import:${id}`, kind: 'import', refId: id, track, addedAt: Date.now() });
	await refresh();
	mergeImports([track]);
	return track;
}

export async function removeImport(trackId) {
	await dbDel(STORES.library, `import:${trackId}`);
	await dbDel(STORES.audio, trackId);
	await refresh();
	catalog.update((c) => ({ ...c, tracks: c.tracks.filter((t) => t.id !== trackId) }));
}

export async function bulkPutLibrary(items) {
	await dbPutMany(STORES.library, items);
	registerTracks(items.filter((i) => i && i.kind === 'world' && i.track).map((i) => i.track));
	await refresh();
}
