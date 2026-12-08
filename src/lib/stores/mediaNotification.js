// AURA-TIDES · the media notification of the Android app (TideMedia): the track, its artwork and
// play / pause / next / previous in the shade, on the lock screen and on a headset button.
// The sound is mixed by the web view; the buttons come back here as `action` events and drive
// the player.  On the web the browser's own Media Session (player.js) does the same job.
import { writable, get } from 'svelte/store';
import { player, currentTrack, mediaSessionActions, stop } from './player.js';
import { assetUrl } from './catalog.js';
import { isNative, nativePlugin, setNativeMediaActive } from '../native.js';

export const mediaNotification = writable({ active: false, granted: null, actions: 0, lastAction: null });

const NATIVE_ACTIONS = { play: 'play', pause: 'pause', next: 'nexttrack', previous: 'previoustrack', seek: 'seekto' };
const POSITION_EVERY_MS = 5000;

let plugin = null;
let started = false;
let asked = false;
let key = '';
let startedId = null;
let lastPositionAt = 0;

/** Artwork the native side can load: a remote address, or a path inside the app's own files. */
export function artworkFor(track) {
	const src = assetUrl(track && track.artwork);
	if (!src) return '';
	if (/^https?:\/\//i.test(src)) return src;
	try {
		return new URL(src, window.location.href).pathname;
	} catch {
		return '';
	}
}

function start(track) {
	if (!asked) {
		asked = true; // Android 13+ asks for notifications the first time something plays
		plugin.requestNotifications().then(
			(result) => mediaNotification.update((s) => ({ ...s, granted: Boolean(result && result.granted) })),
			() => {}
		);
	}
	// The store announces the track as soon as it starts loading: show it as playing right away
	// (a failed load switches the notification back to paused).
	const state = get(player);
	const playing = state.isPlaying || state.loading;
	startedId = track.id;
	key = `${track.id}:${playing}`;
	started = true;
	lastPositionAt = Date.now();
	plugin
		.start({ title: track.title, artist: track.artist, album: track.album, artwork: artworkFor(track), playing, position: get(player).position || 0, duration: track.duration || 0 })
		.then(() => mediaNotification.update((s) => ({ ...s, active: true })))
		.catch(() => {});
}

export function stopMediaNotification() {
	if (!plugin || !started) return;
	started = false;
	startedId = null;
	key = '';
	plugin.stop().catch(() => {});
	mediaNotification.update((s) => ({ ...s, active: false }));
}

/** Call once at start-up.  Returns true when the app's media notification is in charge. */
export function initMediaNotification() {
	if (plugin || !isNative()) return false;
	plugin = nativePlugin('TideMedia');
	if (!plugin) return false;
	setNativeMediaActive(true);
	plugin.addListener('action', (event) => {
		const action = event && event.action;
		mediaNotification.update((s) => ({ ...s, actions: s.actions + 1, lastAction: action || null }));
		if (action === 'stop') {
			// The notification was swiped away: the music stops with it.
			stop();
			stopMediaNotification();
			return;
		}
		const handler = mediaSessionActions[NATIVE_ACTIONS[action]];
		if (handler) handler({ seekTime: Number(event && event.position) || 0 });
	});
	// The derived store also fires on every position tick: only a new track starts the service.
	currentTrack.subscribe((track) => {
		if (!plugin || !track || track.id === startedId) return;
		start(track);
	});
	player.subscribe((p) => {
		if (!plugin || !started) return;
		const track = get(currentTrack);
		if (!track) {
			// The player was stopped: the notification goes with it.
			if (!p.trackId) stopMediaNotification();
			return;
		}
		const next = `${track.id}:${p.isPlaying}`;
		if (next !== key) {
			key = next;
			plugin.update({ playing: p.isPlaying }).catch(() => {});
		} else if (p.isPlaying && Date.now() - lastPositionAt > POSITION_EVERY_MS) {
			lastPositionAt = Date.now();
			plugin.update({ position: p.position, duration: p.duration }).catch(() => {});
		}
	});
	return true;
}
