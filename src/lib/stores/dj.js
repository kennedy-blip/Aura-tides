// AURA-TIDES · AURA-DJ — on-device recommendations, infinite radio, explainability.
// Everything here runs in the browser with the same engine (recommendMirror.js) that the
// Python reference implements, so the queue never depends on a server round trip.
import { writable, get } from 'svelte/store';
import { catalog, trackMap } from './catalog.js';
import { history } from './history.js';
import { likedIds } from './library.js';
import { can } from './profile.js';
import { player, playTrack, setQueueLowHook, refreshQueue } from './player.js';
import { tasteProfile, recommend, radio, dailyMixes, discoverWeekly, repeatRewind, explain, steeredTarget, trackVector, FEATURE_KEYS, FEATURE_LABELS } from '../engines/recommendMirror.js';

export const STEERS = [
	{ id: null, label: 'Off' },
	{ id: 'energy', label: 'More energy' },
	{ id: 'chill', label: 'Chill' },
	{ id: 'bright', label: 'Brighter' },
	{ id: 'dance', label: 'Dance' }
];

/** auto: keep the station going when the queue runs low.  seed: what the station is built from. */
export const dj = writable({ auto: false, steer: null, seed: null });

const STEER_DIMENSION = { energy: 'energy', chill: 'energy', bright: 'valence', dance: 'danceability' };

const tracks = () => get(catalog).tracks;
const playedIds = () => get(history).map((h) => h.trackId);
const engagedIds = () => [...new Set([...get(likedIds), ...playedIds()])];

export function daySeed() {
	const d = new Date();
	return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** Transparent taste profile: recency- and completion-weighted feature averages. */
/** Tracks without analysed features (worldwide results) must not dilute the taste profile. */
function featured(id) {
	const track = get(trackMap)[id];
	return Boolean(track && track.features);
}

export function taste() {
	return tasteProfile(get(trackMap), get(history).filter((h) => featured(h.trackId)), get(likedIds).filter(featured), Date.now());
}

export function mixes() {
	return dailyMixes(tracks(), taste(), engagedIds(), daySeed());
}

export function discovery() {
	return discoverWeekly(tracks(), taste(), playedIds(), daySeed(), 12);
}

export function rewind() {
	return repeatRewind(tracks(), get(history), Date.now(), 12);
}

/** Tracks most similar to `id` (60 % seed, 40 % taste profile). */
export function similar(id, k = 8) {
	return recommend(tracks(), [id], taste(), k, [id], get(dj).steer);
}

/**
 * The reference engine applies a steer by moving the taste target, which barely reorders a
 * seed-based station (the seed term dominates the score).  The DJ layer therefore lets the
 * engine rank a pool of candidates and uses the steered target to choose which of them make
 * the cut, keeping the engine's own order inside the selection.
 */
function steerPicks(raw, profile, steer, count) {
	if (!steer) return raw.slice(0, count);
	const pool = [...new Set(raw)].slice(0, count * 3);
	const target = steeredTarget(profile, steer);
	const j = FEATURE_KEYS.indexOf(STEER_DIMENSION[steer]);
	const dir = Math.sign(target[j] - profile.target[j]) || 1;
	const map = get(trackMap);
	const aligned = (id) => (trackVector(map[id])[j] - target[j]) * dir;
	const chosen = [...pool].sort((a, b) => aligned(b) - aligned(a)).slice(0, count);
	return chosen.sort((a, b) => pool.indexOf(a) - pool.indexOf(b));
}

function stationPicks(seed, profile, steer, count, played) {
	const raw = radio(tracks(), seed, profile, played, Math.max(count * 3, 24), steer).map((r) => r.id);
	return steerPicks(raw, profile, steer, count);
}

function appendToQueue(ids) {
	player.update((s) => ({ ...s, queue: [...s.queue, ...ids], baseQueue: [...s.baseQueue, ...ids] }));
}

/** Called by the player when the queue is about to run dry.  Returns true when it grew. */
function extendQueue() {
	const { auto, seed, steer } = get(dj);
	if (!auto || !seed) return false;
	const p = get(player);
	const known = new Set([...playedIds(), ...p.queue]);
	const picks = stationPicks(seed, taste(), steer, 6, [...known]).filter((id) => !p.queue.includes(id));
	if (!picks.length) return false;
	appendToQueue(picks);
	return true;
}
setQueueLowHook(extendQueue);

/** Start an endless station from a track / artist / playlist-like seed. */
export function startRadio(seed) {
	const steer = get(dj).steer;
	const picks = stationPicks(seed, taste(), steer, 12, playedIds());
	const ids = seed.type === 'track' ? [seed.id, ...picks.filter((id) => id !== seed.id)] : picks;
	if (!ids.length) return Promise.resolve(false);
	dj.set({ auto: true, steer, seed });
	return playTrack(ids[0], { queue: ids, context: { kind: 'radio', id: `radio:${seed.type}:${seed.id}`, title: `Radio · ${seed.title}` } });
}

export function stopRadio() {
	dj.update((s) => ({ ...s, auto: false }));
}

/** One-tap steering; rebuilds the upcoming part of an active station. */
export function setSteer(steer) {
	if (steer && !can('dj.steer')) return false;
	dj.update((s) => ({ ...s, steer }));
	const { auto, seed } = get(dj);
	if (auto && seed) {
		const p = get(player);
		const keep = p.queue.slice(0, Math.max(0, p.index + 1));
		const known = new Set([...playedIds(), ...keep]);
		const picks = stationPicks(seed, taste(), steer, 8, [...known]).filter((id) => !keep.includes(id));
		player.update((s) => ({ ...s, queue: [...keep, ...picks], baseQueue: [...keep, ...picks], index: keep.length ? keep.length - 1 : -1 }));
		refreshQueue();
	}
	return true;
}

/** Play a finite list (daily mix, discovery, rewind) — ends the station. */
export function playMix(title, id, trackIds) {
	dj.update((s) => ({ ...s, auto: false }));
	return playTrack(trackIds[0], { queue: trackIds, context: { kind: 'mix', id, title } });
}

/** Why is this the next track?  One speakable sentence from the feature deltas. */
export function whyNext() {
	const p = get(player);
	const nextTrack = get(trackMap)[p.queue[p.index + 1]];
	if (!nextTrack) return null;
	const current = p.trackId ? get(trackMap)[p.trackId] : null;
	const liked = get(likedIds);
	let because = null;
	if (current && liked.includes(current.id)) because = current.title;
	else if (liked.length) because = (get(trackMap)[liked[liked.length - 1]] || {}).title || null;
	return explain(nextTrack, current, taste(), because);
}

export { FEATURE_KEYS, FEATURE_LABELS };
