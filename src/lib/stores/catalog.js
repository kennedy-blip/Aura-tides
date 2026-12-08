// AURA-TIDES · bundled catalog (public/catalog/metadata.json)
import { writable, derived } from 'svelte/store';
import { worldTracks } from './worldRegistry.js';

const BASE = (import.meta.env && import.meta.env.BASE_URL) || '/';

export const catalog = writable({
	loaded: false,
	error: null,
	meta: null,
	tracks: [],
	albums: [],
	artists: [],
	playlists: [],
	genres: [],
	moods: []
});

/** Every track the app can play: the bundled catalog, local imports and worldwide results. */
export const trackMap = derived([catalog, worldTracks], ([c, world]) => {
	const map = Object.fromEntries(c.tracks.map((t) => [t.id, t]));
	for (const [id, track] of Object.entries(world)) if (!map[id]) map[id] = track;
	return map;
});
export const albumMap = derived(catalog, (c) => Object.fromEntries(c.albums.map((a) => [a.id, a])));
export const artistMap = derived(catalog, (c) => Object.fromEntries(c.artists.map((a) => [a.id, a])));
export const playlistMap = derived(catalog, (c) => Object.fromEntries(c.playlists.map((p) => [p.id, p])));

/** Resolve a path inside `public/` to a URL that works under any base path and in the APK. */
export function assetUrl(src) {
	if (!src) return '';
	if (/^(https?:|data:|blob:)/.test(src)) return src;
	return `${BASE}${src.replace(/^\//, '')}`;
}

let loading = null;

export function loadCatalog() {
	if (loading) return loading;
	loading = fetch(assetUrl('catalog/metadata.json'), { cache: 'no-cache' })
		.then((res) => {
			if (!res.ok) throw new Error(`catalog request failed (${res.status})`);
			return res.json();
		})
		.then((meta) => {
			catalog.set({
				loaded: true,
				error: null,
				meta,
				tracks: meta.tracks || [],
				albums: meta.albums || [],
				artists: meta.artists || [],
				playlists: meta.playlists || [],
				genres: meta.genres || [],
				moods: meta.moods || []
			});
			return meta;
		})
		.catch((err) => {
			catalog.update((c) => ({ ...c, loaded: false, error: String(err.message || err) }));
			loading = null;
			throw err;
		});
	return loading;
}

/** Track ids of an album / playlist / mood / genre in catalog order. */
export function idsFor(kind, id, c) {
	if (kind === 'album') return (c.albums.find((a) => a.id === id) || { trackIds: [] }).trackIds;
	if (kind === 'playlist') return (c.playlists.find((p) => p.id === id) || { trackIds: [] }).trackIds;
	if (kind === 'artist') return c.tracks.filter((t) => t.artistId === id).map((t) => t.id);
	if (kind === 'genre') return c.tracks.filter((t) => t.genre === id).map((t) => t.id);
	if (kind === 'mood') return c.tracks.filter((t) => (t.moods || []).includes(id)).map((t) => t.id);
	return [];
}

// ---------------------------------------------------------------- formatting helpers
export function formatTime(seconds) {
	const s = Math.max(0, Math.floor(Number(seconds) || 0));
	const m = Math.floor(s / 60);
	const r = s % 60;
	return `${m}:${r < 10 ? '0' : ''}${r}`;
}

const KEY_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export function formatKey(key, mode) {
	if (key === undefined || key === null || key < 0) return '—';
	return `${KEY_NAMES[key % 12]} ${mode ? 'major' : 'minor'}`;
}

export function formatBytes(bytes) {
	const b = Number(bytes) || 0;
	if (b < 1024) return `${b} B`;
	if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
	return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

export function losslessLabel(track) {
	return track && track.files && track.files.lossless ? track.files.lossless.codec : 'Lossy only';
}

/** The 8-D vector the recommendation engine consumes (same layout as the Python engine). */
export const FEATURE_KEYS = ['energy', 'danceability', 'valence', 'acousticness', 'instrumentalness', 'tempo', 'loudness', 'mode'];

export function trackVector(track) {
	const f = track.features || {};
	return FEATURE_KEYS.map((k) => Number(f[k]) || 0);
}
