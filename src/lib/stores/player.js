// AURA-TIDES · player store — queue, transport, buffering, Media Session
import { writable, derived, get } from 'svelte/store';
import { AudioEngine } from '../engines/audioEngine.js';
import { loudnessGainDb } from '../engines/loudness.js';
import { STORES, get as dbGet } from '../db/idb.js';
import { catalog, trackMap, assetUrl, idsFor } from './catalog.js';
import { settings, activeEq } from './settings.js';
import { recordPlay } from './history.js';
import { fileUrl, proxyUrl } from '../sources/net.js';
import { countStationClick } from '../sources/radio.js';
import { offlineBlocked, offlineMessage } from './offline.js';
import { isNative, nativeMediaActive } from '../native.js';

export const engine = new AudioEngine();

const MAX_HANDLES = 4;
const handles = new Map();
const handleMeta = new Map();
const inflight = new Map(); // `${id}:${tier}` → Promise<handle>, so a preload is never fetched twice
const HEAD_START_MS = 250; // how long to wait for an in-flight lossless decode before starting lossy
const STREAM_BYTES = 6 * 1024 * 1024; // remote files above this are streamed
const STREAM_SECONDS = 420; // … as are files of unknown size longer than this

const initial = {
	trackId: null,
	isPlaying: false,
	loading: false,
	buffering: false,
	error: null,
	position: 0,
	duration: 0,
	queue: [],
	baseQueue: [],
	index: -1,
	shuffle: false,
	repeat: 'off',
	volume: 0.8,
	muted: false,
	source: null,
	tier: null,
	context: null,
	sleep: { mode: 'off', endsAt: 0, remaining: 0 },
	contextState: 'none',
	metrics: { tapToAudibleMs: null, loadMs: null, transitions: 0, lastHandover: null }
};

export const player = writable(initial);
export const currentTrack = derived([player, trackMap], ([p, map]) => (p.trackId ? map[p.trackId] || null : null));
export const upNext = derived([player, trackMap], ([p, map]) => p.queue.slice(p.index + 1).map((id) => map[id]).filter(Boolean));
export const progress = derived(player, (p) => (p.duration > 0 ? Math.min(1, p.position / p.duration) : 0));

let playToken = 0;
let preloadToken = 0;
const storedGeneration = new Map(); // track id -> how often its stored copy changed
let expectedIndex = null;
let lastTrackId = null;
let playStartTs = 0;
let lastPos = 0;
let raf = 0;
let mediaTick = 0;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function trackById(id) {
	return get(trackMap)[id] || null;
}

function pickTier(track) {
	const s = get(settings);
	return s.quality === 'lossless' && track.files && track.files.lossless ? 'lossless' : 'lossy';
}

/**
 * Tracks that are streamed rather than fetched whole and decoded: live radio, podcast
 * episodes, relayed files and anything large (a decoded two-hour episode would need gigabytes
 * of memory).  A downloaded copy on this device always wins — it plays offline through the
 * normal decode path.
 */
export function isStreamTrack(track) {
	if (!track || track.source !== 'world' || !track.files || !track.files.lossy) return false;
	const file = track.files.lossy;
	if (track.live || track.kind === 'episode' || file.via === 'proxy') return true;
	if (file.bytes > STREAM_BYTES) return true;
	return !file.bytes && track.duration > STREAM_SECONDS;
}

function streamHandle(track) {
	const file = track.files.lossy;
	const episode = track.kind === 'episode';
	const upstream = file.upstream || file.src;
	// A host that refuses the cross-origin read the mix bus needs is retried through the relay.
	// Live radio is never relayed (a stream has no end).  A podcast episode starts on the relay,
	// because publishers almost never allow a cross-origin read of their audio — unless the
	// publisher serves plain http, which the relay refuses and the app cannot play anyway.
	const relay = file.via !== 'proxy' && !track.live && (!episode || /^https:\/\//i.test(upstream)) ? proxyUrl(upstream, 'audio') : '';
	const handle = AudioEngine.streamHandle(track, fileUrl(file) || assetUrl(file.src), { live: track.live, episode, relayed: file.via === 'proxy', alternates: file.alternates || [], relay, relayBytes: file.bytes || 0 });
	handle.meta = { source: 'stream', tier: 'lossy' };
	return handle;
}

async function storedAudio(id) {
	try {
		return await dbGet(STORES.audio, id);
	} catch {
		return null; /* IndexedDB unavailable */
	}
}

async function fetchAudio(track, tier, signal, stored) {
	if (stored && stored.blob) {
		return { data: stored.blob, source: stored.origin === 'import' ? 'import' : 'offline', tier: stored.tier || tier };
	}
	if (track.source === 'import') throw new Error('This imported file is no longer stored on this device.');
	const file = track.files[tier] || track.files.lossy;
	const res = await fetch(fileUrl(file) || assetUrl(file.src), { signal });
	if (!res.ok) throw new Error(`Audio request failed (${res.status})`);
	return { data: await res.arrayBuffer(), source: 'catalog', tier };
}

function evictHandles() {
	if (handles.size <= MAX_HANDLES) return;
	const p = get(player);
	const keep = new Set([p.trackId, nextIdFor(p, false)]);
	for (const key of handles.keys()) {
		if (handles.size <= MAX_HANDLES) break;
		if (!keep.has(key.split(':')[0])) {
			handles.delete(key);
			handleMeta.delete(key.split(':')[0]);
		}
	}
}

/** Fetch + decode one track into a playable handle (cached per track + tier). */
export async function loadHandle(id, { signal, tier } = {}) {
	const track = trackById(id);
	if (!track) throw new Error('Unknown track');
	const wanted = tier || pickTier(track);
	const key = `${id}:${wanted}`;
	const cached = handles.get(key);
	if (cached) return cached;
	const pending = inflight.get(key);
	if (pending) return pending;
	const promise = (async () => {
		const generation = storedGeneration.get(id) || 0;
		const stored = await storedAudio(id);
		// Offline mode, or no connection: only what is on this device can play.
		if (offlineBlocked(track, { stored: Boolean(stored && stored.blob), offlineMode: Boolean(get(settings).offlineMode), online: typeof navigator === 'undefined' || navigator.onLine !== false, native: isNative() })) {
			throw new Error(offlineMessage(track));
		}
		// A worldwide file whose host refuses the cross-origin read cannot be fetched: stream it.
		const refused = track.source === 'world' && !isStreamTrack(track) && AudioEngine.crossOriginRefused(fileUrl(track.files.lossy));
		if (!stored && (isStreamTrack(track) || refused)) {
			const handle = streamHandle(track);
			handleMeta.set(id, handle.meta);
			return handle;
		}
		try {
			const { data, source, tier: usedTier } = await fetchAudio(track, wanted, signal, stored);
			const buffer = await engine.decode(data);
			const gainDb = get(settings).normalize ? loudnessGainDb(track.lufs) : 0;
			const handle = AudioEngine.handle(track, buffer, gainDb);
			handle.meta = { source, tier: usedTier };
			// A download finished (or was removed) while this was loading: the next play must read
			// the device again, so this copy is handed out but not kept.
			if ((storedGeneration.get(id) || 0) !== generation) return handle;
			handles.set(key, handle);
			handleMeta.set(id, handle.meta);
			evictHandles();
			return handle;
		} catch (err) {
			// The fetch itself failed (no CORS header, host down): stream it instead of giving up.
			if (stored || track.source !== 'world' || (signal && signal.aborted)) throw err;
			AudioEngine.noteCrossOriginRefused(fileUrl(track.files.lossy));
			const handle = streamHandle(track);
			handleMeta.set(id, handle.meta);
			return handle;
		}
	})();
	inflight.set(key, promise);
	try {
		return await promise;
	} finally {
		inflight.delete(key);
	}
}

/**
 * Sample offset between two decodes of the same recording: returns the lag L (in seconds)
 * such that lossless[i + L] lines up with lossy[i], or null when they do not line up.
 */
export function alignOffset(lossy, lossless) {
	const a = lossy.getChannelData(0);
	const b = lossless.getChannelData(0);
	const sr = lossy.sampleRate;
	const start = Math.min(Math.round(sr * 1.0), a.length - 8192, b.length - 8192);
	if (start < 0) return null;
	const span = 2048;
	const stride = 4;
	let best = -Infinity;
	let bestLag = 0;
	for (let lag = -span; lag <= span; lag++) {
		let sum = 0;
		for (let i = 0; i < 4096; i += stride) sum += a[start + i] * b[start + i + lag];
		if (sum > best) {
			best = sum;
			bestLag = lag;
		}
	}
	if (!Number.isFinite(best) || best <= 0) return null;
	return bestLag / sr;
}

/** Decode the lossless file in the background and swap to it at the same audible position. */
async function upgradeToLossless(id, token) {
	try {
		const lossless = await loadHandle(id, { tier: 'lossless' });
		if (token !== playToken || get(player).trackId !== id) return false;
		const current = engine.current;
		if (!current || current.track.id !== id || current === lossless || current.meta.tier === 'lossless') return false;
		const offsetDelta = alignOffset(current.buffer, lossless.buffer);
		if (offsetDelta === null) return false;
		if (!engine.replace(lossless, { offsetDelta })) return false;
		handles.delete(`${id}:lossy`);
		handleMeta.set(id, lossless.meta);
		player.update((s) => ({ ...s, tier: 'lossless', source: lossless.meta.source }));
		return true;
	} catch {
		return false; // keep playing the lossy file; the label stays honest
	}
}

/** Warm the buffer cache for a track (hover intent, boot). */
export function preloadTrack(id) {
	const track = trackById(id);
	if (!track || get(settings).dataSaver || isStreamTrack(track)) return Promise.resolve(null);
	return loadHandle(id).catch(() => null);
}

/** Boot: queue the first playlist and decode its first track so the first tap is instant. */
export async function prepareDefaultQueue() {
	const p = get(player);
	if (p.trackId || p.queue.length) return;
	const c = get(catalog);
	const playlist = c.playlists[0];
	const ids = playlist ? playlist.trackIds.filter((id) => trackById(id)) : c.tracks.slice(0, 8).map((t) => t.id);
	if (!ids.length) return;
	player.update((s) => ({ ...s, queue: ids, baseQueue: [...ids], index: -1, context: playlist ? { kind: 'playlist', id: playlist.id, title: playlist.title } : null }));
	await preloadTrack(ids[0]);
}

/**
 * Pick the file to start on.  With lossless selected and nothing decoded yet, start on the
 * lossy file (fast start) and swap later.  If the lossy file cannot be fetched — offline
 * with only the lossless copy retained, for instance — fall back to the lossless handle,
 * which reuses a preload that may still be in flight.
 */
async function loadForStart(id) {
	const track = trackById(id);
	const losslessKey = `${id}:lossless`;
	const fast = Boolean(track) && get(settings).quality === 'lossless' && Boolean(track.files.lossless) && !handles.has(losslessKey);
	if (!fast) return { handle: await loadHandle(id), fast: false };
	if (inflight.has(losslessKey)) {
		// A lossless decode is already running (boot preload or queue warm-up): give it a short
		// head start rather than fetching the lossy file as well.  On a slow link the window
		// expires and the lossy fast start takes over as usual.
		const ready = await Promise.race([inflight.get(losslessKey).then(() => true, () => false), new Promise((resolve) => setTimeout(() => resolve(false), HEAD_START_MS))]);
		if (ready && handles.has(losslessKey)) return { handle: handles.get(losslessKey), fast: false };
	}
	try {
		const handle = await loadHandle(id, { tier: 'lossy' });
		return { handle, fast: handle.meta.tier === 'lossy' };
	} catch (err) {
		if (!track.files.lossless) throw err;
		return { handle: await loadHandle(id, { tier: 'lossless' }), fast: false };
	}
}

function nextIdFor(p, userInitiated) {
	if (p.repeat === 'one' && !userInitiated && p.trackId) return p.trackId;
	if (p.index + 1 < p.queue.length) return p.queue[p.index + 1];
	return p.repeat === 'all' && p.queue.length ? p.queue[0] : null;
}

function flushHistory(completed = false) {
	if (!lastTrackId) return;
	const ms = Math.max(0, (lastPos - 0) * 1000);
	const id = lastTrackId;
	const ts = playStartTs;
	lastTrackId = null;
	if (ms >= 3000) recordPlay(id, ts, ms, completed).catch(() => {});
}

function invalidatePreload() {
	preloadToken += 1;
}

let lowQueueHook = null;
/** AURA-DJ registers a function that refills the queue when it runs dry (returns true when it grew). */
export function setQueueLowHook(fn) {
	lowQueueHook = fn;
}

/** Re-plan the next track after the queue changed outside the player (steering, stations). */
export function refreshQueue() {
	invalidatePreload();
	if (get(player).isPlaying) preloadNext();
}

async function preloadNext() {
	const p = get(player);
	let id = nextIdFor(p, false);
	const token = ++preloadToken;
	if (!id && get(player).isPlaying && lowQueueHook && lowQueueHook()) id = nextIdFor(get(player), false);
	if (!id || !get(player).isPlaying || isStreamTrack(trackById(id))) {
		engine.setNext(null);
		return;
	}
	try {
		const handle = await loadHandle(id);
		if (token !== preloadToken) return;
		if (get(player).trackId !== p.trackId) return;
		engine.setNext(handle);
	} catch {
		if (token === preloadToken) engine.setNext(null);
	}
}

// ------------------------------------------------------------------ transport
/** Play `id`; pass `queue` (track ids) to define what follows. */
export async function playTrack(id, options = {}) {
	const track = trackById(id);
	if (!track) return false;
	if (track.kind === 'radio') countStationClick(track.id.slice(3)); // the directory counts a click per play
	const tapAt = options.tapAt ?? now();
	const token = ++playToken;
	engine.unlock();
	const p = get(player);
	let queue = options.queue ? options.queue.filter((q) => trackById(q)) : p.queue;
	if (!queue.includes(id)) queue = [id, ...queue];
	expectedIndex = queue.indexOf(id);
	player.update((s) => ({
		...s,
		trackId: id,
		loading: true,
		error: null,
		queue,
		baseQueue: options.queue ? [...queue] : s.baseQueue.length ? s.baseQueue : [...queue],
		context: options.context || (options.queue ? { kind: 'queue', id: 'queue', title: 'Queue' } : s.context)
	}));
	invalidatePreload();
	try {
		const t0 = now();
		// Fast start: when lossless is selected but not decoded yet, start on the lossy file
		// and swap to lossless at the same position once it has been decoded.
		const { handle, fast: fastStart } = await loadForStart(id);
		if (token !== playToken) return false;
		const loadMs = now() - t0;
		engine.play(handle, { offset: options.offset || 0, tapAt });
		if (fastStart && handle.meta.tier === 'lossy') upgradeToLossless(id, token);
		player.update((s) => ({ ...s, metrics: { ...s.metrics, loadMs, tapToAudibleMs: engine.metrics.tapToAudibleMs } }));
		return true;
	} catch (err) {
		if (token !== playToken) return false;
		player.update((s) => ({ ...s, loading: false, error: String((err && err.message) || err) }));
		return false;
	}
}

/** Play a catalog collection (album / playlist / artist / genre / mood). */
export function playContext(kind, id, startTrackId) {
	const c = get(catalog);
	const ids = idsFor(kind, id, c);
	if (!ids.length) return Promise.resolve(false);
	const source = kind === 'album' ? c.albums.find((a) => a.id === id) : kind === 'playlist' ? c.playlists.find((p) => p.id === id) : kind === 'artist' ? c.artists.find((a) => a.id === id) : null;
	const title = source ? source.title || source.name : id;
	return playTrack(startTrackId && ids.includes(startTrackId) ? startTrackId : ids[0], { queue: ids, context: { kind, id, title } });
}

export function toggle() {
	const p = get(player);
	if (p.isPlaying) return pause();
	if (p.trackId && engine.current) return resume();
	if (p.queue.length) return playTrack(p.queue[Math.max(0, p.index)]);
	const first = get(catalog).tracks[0];
	return first ? playTrack(first.id, { queue: [first.id] }) : Promise.resolve(false);
}

export function pause() {
	engine.pause();
}

export function resume() {
	engine.resume();
}

export function seek(seconds) {
	if (!engine.current) return;
	engine.seek(seconds);
	player.update((s) => ({ ...s, position: engine.position }));
}

export async function next() {
	const p = get(player);
	let id = nextIdFor(p, true);
	if (!id && lowQueueHook && lowQueueHook()) id = nextIdFor(get(player), true);
	if (!id) {
		flushHistory(false);
		engine.stop();
		player.update((s) => ({ ...s, isPlaying: false }));
		return;
	}
	const token = ++playToken;
	invalidatePreload();
	expectedIndex = p.queue.indexOf(id) >= 0 ? p.queue.indexOf(id) : null;
	const tapAt = now();
	player.update((s) => ({ ...s, loading: true, error: null }));
	try {
		const { handle, fast } = await loadForStart(id);
		if (token !== playToken) return;
		if (engine.current) engine.skipTo(handle, { tapAt });
		else engine.play(handle, { tapAt });
		if (fast) upgradeToLossless(id, token);
	} catch (err) {
		if (token !== playToken) return;
		player.update((s) => ({ ...s, loading: false, error: String((err && err.message) || err) }));
	}
}

export async function previous() {
	const p = get(player);
	if (!p.trackId) return;
	if (engine.position > 3 || p.index <= 0) {
		if (engine.position > 3) return seek(0);
		if (p.repeat === 'all' && p.queue.length) return skipToIndex(p.queue.length - 1);
		return seek(0);
	}
	return skipToIndex(p.index - 1);
}

async function skipToIndex(index) {
	const p = get(player);
	const id = p.queue[index];
	if (!id) return;
	const token = ++playToken;
	invalidatePreload();
	expectedIndex = index;
	const tapAt = now();
	player.update((s) => ({ ...s, loading: true, error: null }));
	try {
		const { handle, fast } = await loadForStart(id);
		if (token !== playToken) return;
		if (engine.current) engine.skipTo(handle, { tapAt });
		else engine.play(handle, { tapAt });
		if (fast) upgradeToLossless(id, token);
	} catch (err) {
		if (token !== playToken) return;
		player.update((s) => ({ ...s, loading: false, error: String((err && err.message) || err) }));
	}
}

export function stop() {
	flushHistory(false);
	invalidatePreload();
	playToken += 1; // nothing still loading may start after the stop
	engine.stop();
	player.update((s) => ({ ...s, trackId: null, loading: false, isPlaying: false, position: 0, error: null }));
}

/** Sleep timer: 'off', 'track' (stop when the current track ends) or a number of minutes. */
export function setSleepTimer(mode) {
	const p = get(player);
	engine.setVolume(p.volume);
	if (mode === 'off' || mode === 'track' || !(Number(mode) > 0)) {
		player.update((s) => ({ ...s, sleep: { mode: mode === 'track' ? 'track' : 'off', endsAt: 0, remaining: 0 } }));
		return;
	}
	player.update((s) => ({ ...s, sleep: { mode: 'minutes', endsAt: Date.now() + Number(mode) * 60000, remaining: Number(mode) * 60 } }));
}

export function setVolume(volume) {
	const v = Math.min(1, Math.max(0, Number(volume) || 0));
	engine.setVolume(v);
	player.update((s) => ({ ...s, volume: v, muted: false }));
	settings.update((s) => ({ ...s, volume: v, muted: false }));
}

export function setMuted(muted) {
	engine.setMuted(muted);
	player.update((s) => ({ ...s, muted: Boolean(muted) }));
	settings.update((s) => ({ ...s, muted: Boolean(muted) }));
}

// ------------------------------------------------------------------ queue
function mutateQueue(fn) {
	player.update((s) => {
		const nextState = { ...s, queue: [...s.queue], baseQueue: [...s.baseQueue] };
		fn(nextState);
		nextState.index = nextState.queue.indexOf(nextState.trackId);
		return nextState;
	});
	invalidatePreload();
	if (get(player).isPlaying) preloadNext();
}

export function addToQueue(id) {
	if (!trackById(id)) return;
	mutateQueue((s) => {
		s.queue.push(id);
		s.baseQueue.push(id);
	});
}

export function playNextInQueue(id) {
	if (!trackById(id)) return;
	mutateQueue((s) => {
		const at = s.index + 1;
		s.queue.splice(at, 0, id);
		s.baseQueue.splice(Math.max(0, s.baseQueue.indexOf(s.trackId) + 1), 0, id);
	});
}

export function removeFromQueue(index) {
	const p = get(player);
	if (index === p.index) {
		next();
		return;
	}
	mutateQueue((s) => {
		const [id] = s.queue.splice(index, 1);
		if (id) s.baseQueue = s.baseQueue.filter((q, i) => q !== id || i === s.baseQueue.indexOf(id));
	});
}

export function moveInQueue(from, to) {
	mutateQueue((s) => {
		if (from < 0 || to < 0 || from >= s.queue.length || to >= s.queue.length) return;
		const [id] = s.queue.splice(from, 1);
		s.queue.splice(to, 0, id);
	});
}

export function clearQueue() {
	mutateQueue((s) => {
		s.queue = s.trackId ? [s.trackId] : [];
		s.baseQueue = [...s.queue];
	});
}

function shuffled(ids) {
	const out = [...ids];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

export function toggleShuffle() {
	player.update((s) => {
		const on = !s.shuffle;
		if (on) {
			const rest = s.queue.filter((_, i) => i !== s.index);
			return { ...s, shuffle: true, queue: s.trackId ? [s.trackId, ...shuffled(rest)] : shuffled(s.queue), baseQueue: s.baseQueue.length ? s.baseQueue : [...s.queue] };
		}
		const base = s.baseQueue.length ? s.baseQueue : s.queue;
		return { ...s, shuffle: false, queue: [...base] };
	});
	const p = get(player);
	player.update((s) => ({ ...s, index: s.queue.indexOf(s.trackId) }));
	invalidatePreload();
	if (p.isPlaying) preloadNext();
}

export function cycleRepeat() {
	const order = ['off', 'all', 'one'];
	player.update((s) => ({ ...s, repeat: order[(order.indexOf(s.repeat) + 1) % order.length] }));
	invalidatePreload();
	if (get(player).isPlaying) preloadNext();
}

export function setRepeat(mode) {
	if (!['off', 'all', 'one'].includes(mode)) return;
	player.update((s) => ({ ...s, repeat: mode }));
	invalidatePreload();
	if (get(player).isPlaying) preloadNext();
}

// ------------------------------------------------------------------ engine wiring
/** Media Session action handlers, exposed so they can be exercised like a lock-screen control. */
export const mediaSessionActions = {
	play: () => resume(),
	pause: () => pause(),
	previoustrack: () => previous(),
	nexttrack: () => next(),
	seekto: (d) => seek(d.seekTime),
	seekbackward: (d) => seek(engine.position - (d.seekOffset || 10)),
	seekforward: (d) => seek(engine.position + (d.seekOffset || 10))
};

function updateMediaSession(track) {
	// Inside the Android app the native media notification (TideMediaService) is in charge.
	if (nativeMediaActive() || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
	try {
		navigator.mediaSession.metadata = new MediaMetadata({
			title: track.title,
			artist: track.artist,
			album: track.album,
			artwork: track.artwork ? [{ src: assetUrl(track.artwork), sizes: '480x480', type: 'image/jpeg' }] : []
		});
		for (const [action, fn] of Object.entries(mediaSessionActions)) {
			try {
				navigator.mediaSession.setActionHandler(action, fn);
			} catch {
				/* action unsupported on this platform */
			}
		}
	} catch {
		/* Media Session unavailable */
	}
}

function setMediaState(state) {
	if (nativeMediaActive() || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
	try {
		navigator.mediaSession.playbackState = state;
	} catch {
		/* ignore */
	}
}

function frame() {
	const p = get(player);
	if (!p.isPlaying) {
		raf = 0;
		return;
	}
	const position = engine.position;
	lastPos = position;
	mediaTick += 1;
	let sleep = p.sleep;
	let volume = null;
	let stop = false;
	if (sleep.mode === 'minutes') {
		const remaining = (sleep.endsAt - Date.now()) / 1000;
		if (remaining <= 0) {
			sleep = { mode: 'off', endsAt: 0, remaining: 0 };
			volume = p.volume;
			stop = true;
		} else {
			if (remaining <= 8) volume = p.volume * (remaining / 8); // fade out over the last 8 s
			sleep = { ...sleep, remaining: Math.ceil(remaining) };
		}
	}
	if (volume !== null) engine.setVolume(volume);
	// The UI clock runs at 20 Hz: smooth enough for a progress bar, far less reactive churn.
	if (mediaTick % 3 === 0 || sleep !== p.sleep) player.update((s) => ({ ...s, position, sleep }));
	if (stop) pause();
	if (mediaTick % 30 === 0 && !nativeMediaActive() && navigator.mediaSession && navigator.mediaSession.setPositionState) {
		try {
			navigator.mediaSession.setPositionState({ duration: p.duration || 0, playbackRate: 1, position: Math.min(position, p.duration || position) });
		} catch {
			/* invalid state while switching tracks */
		}
	}
	raf = requestAnimationFrame(frame);
}

engine.on('track', (track) => {
	const stopAfter = lastTrackId && get(player).sleep.mode === 'track';
	flushHistory(false);
	lastTrackId = track.id;
	playStartTs = Date.now();
	lastPos = 0;
	const meta = handleMeta.get(track.id) || {};
	const handle = engine.current;
	player.update((s) => {
		let index = expectedIndex;
		if (index === null || s.queue[index] !== track.id) index = s.queue.indexOf(track.id);
		expectedIndex = null;
		return {
			...s,
			trackId: track.id,
			index,
			duration: handle && handle.buffer ? handle.buffer.duration : track.duration,
			position: 0,
			loading: false,
			buffering: false,
			isPlaying: true,
			error: null,
			source: meta.source || s.source,
			tier: meta.tier || s.tier,
			metrics: { ...s.metrics, tapToAudibleMs: engine.metrics.tapToAudibleMs }
		};
	});
	updateMediaSession(track);
	setMediaState('playing');
	if (stopAfter) {
		player.update((s) => ({ ...s, sleep: { mode: 'off', endsAt: 0, remaining: 0 } }));
		setTimeout(() => pause(), 0);
		return;
	}
	preloadNext();
	if (!raf && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(frame);
});

engine.on('state', (state) => {
	player.update((s) => ({ ...s, isPlaying: state === 'playing' }));
	setMediaState(state === 'playing' ? 'playing' : 'paused');
});

engine.on('context', (state) => {
	player.update((s) => ({ ...s, contextState: state }));
});

engine.on('buffering', (on) => {
	player.update((s) => ({ ...s, buffering: Boolean(on), metrics: { ...s.metrics, tapToAudibleMs: engine.metrics.tapToAudibleMs } }));
});

engine.on('error', (info) => {
	// A stream that cannot be played at all (host offline, feed gone): say so and stop.
	player.update((s) => ({ ...s, loading: false, buffering: false, isPlaying: false, error: (info && info.message) || 'Playback failed' }));
	setMediaState('none');
});

engine.on('handover', (info) => {
	player.update((s) => ({ ...s, metrics: { ...s.metrics, transitions: s.metrics.transitions + 1, lastHandover: info } }));
});

engine.on('ended', () => {
	flushHistory(true);
	const p = get(player);
	if (p.sleep.mode === 'track') {
		player.update((s) => ({ ...s, isPlaying: false, sleep: { mode: 'off', endsAt: 0, remaining: 0 } }));
		setMediaState('paused');
		return;
	}
	if (p.repeat === 'one' && p.trackId) {
		playTrack(p.trackId, { offset: 0 });
		return;
	}
	let id = nextIdFor(p, false);
	if (!id && lowQueueHook && lowQueueHook()) id = nextIdFor(get(player), false);
	if (id) {
		playTrack(id);
		return;
	}
	player.update((s) => ({ ...s, isPlaying: false }));
	setMediaState('none');
});

let lastSettings = null;
settings.subscribe((s) => {
	if (s === lastSettings) return;
	const first = lastSettings === null;
	lastSettings = s;
	engine.setCrossfade(s.crossfade);
	engine.setEq(activeEq());
	if (first) {
		engine.setVolume(s.volume === undefined ? 0.8 : s.volume);
		engine.setMuted(Boolean(s.muted));
		player.update((p) => ({ ...p, volume: s.volume === undefined ? 0.8 : s.volume, muted: Boolean(s.muted) }));
	} else {
		const current = engine.current;
		if (current) {
			const gainDb = s.normalize ? loudnessGainDb(current.track.lufs) : 0;
			engine.setGain(current, gainDb);
			const nxt = engine.next;
			if (nxt) engine.setGain(nxt, s.normalize ? loudnessGainDb(nxt.track.lufs) : 0);
		}
	}
});

if (typeof window !== 'undefined') {
	window.addEventListener('pagehide', () => flushHistory(false));
}

/** Test hook: drop cached buffers (e.g. after a storage wipe). */
export function clearBufferCache() {
	handles.clear();
	handleMeta.clear();
}

/**
 * A track's stored copy changed (downloaded or removed): the next play reads it again.
 * A buffer already playing keeps its own copy in memory until the track changes.
 */
export function invalidateTrack(id) {
	storedGeneration.set(id, (storedGeneration.get(id) || 0) + 1);
	for (const key of [...handles.keys()]) if (key.split(':')[0] === id) handles.delete(key);
	for (const key of [...inflight.keys()]) if (key.split(':')[0] === id) inflight.delete(key);
	if (!engine.current || engine.current.track.id !== id) handleMeta.delete(id);
}
