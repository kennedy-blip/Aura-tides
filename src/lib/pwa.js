// AURA-TIDES · device integration — service worker registration, wake lock and install prompt.
// Everything here is progressive enhancement: on a browser without the API nothing changes.
import { get } from 'svelte/store';
import { writable } from 'svelte/store';
import { player } from './stores/player.js';

export const swState = writable({ supported: false, state: 'unsupported', scope: null, error: null });
export const installable = writable(false);

let deferredPrompt = null;
let wake = null;
let wakeWanted = false;

/**
 * Register the offline shell on boot.  The worker precaches the app shell on install and
 * claims open pages when it activates, so the very next request already goes through it.
 * (On a first visit the boot-time audio preload happens before the worker is active and
 * therefore is not cached; from the second visit on, everything streamed is retained.)
 */
export async function registerServiceWorker() {
	if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
		swState.set({ supported: false, state: 'unsupported', scope: null, error: null });
		return null;
	}
	swState.set({ supported: true, state: 'registering', scope: null, error: null });
	try {
		const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
		const track = () => swState.set({ supported: true, state: reg.active ? 'active' : reg.installing ? 'installing' : reg.waiting ? 'waiting' : 'registered', scope: reg.scope, error: null });
		track();
		reg.addEventListener('updatefound', () => {
			const worker = reg.installing;
			if (!worker) return;
			worker.addEventListener('statechange', track);
		});
		navigator.serviceWorker.addEventListener('controllerchange', track);
		navigator.serviceWorker.ready.then(track).catch(() => {});
		return reg;
	} catch (err) {
		// Offline: the update check fails, but an already-installed worker keeps serving.
		const existing = await navigator.serviceWorker.getRegistration('/').catch(() => null);
		if (existing && existing.active) {
			swState.set({ supported: true, state: 'active', scope: existing.scope, error: null });
			return existing;
		}
		swState.set({ supported: true, state: 'failed', scope: null, error: String((err && err.message) || err) });
		return null;
	}
}

/** Keep the screen awake while music plays (the CPU keeps running for audio anyway). */
async function syncWakeLock() {
	if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
	const should = wakeWanted && get(player).isPlaying && document.visibilityState === 'visible';
	if (should && !wake) {
		try {
			wake = await navigator.wakeLock.request('screen');
			wake.addEventListener('release', () => {
				wake = null;
			});
		} catch {
			wake = null; // denied (battery saver, permissions policy) — playback is unaffected
		}
	} else if (!should && wake) {
		try {
			await wake.release();
		} catch {
			/* already released */
		}
		wake = null;
	}
}

export function startWakeLock() {
	if (typeof window === 'undefined') return () => {};
	wakeWanted = true;
	syncWakeLock();
	const unsub = player.subscribe(() => syncWakeLock());
	const onVisibility = () => syncWakeLock(); // re-acquire when the tab comes back
	document.addEventListener('visibilitychange', onVisibility);
	return () => {
		wakeWanted = false;
		unsub();
		document.removeEventListener('visibilitychange', onVisibility);
		syncWakeLock();
	};
}

/** Current wake-lock status, for diagnostics and tests. */
export async function wakeLockStatus() {
	if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return null;
	if (!wake) return { held: false };
	return { held: true, mode: wake.mode, released: wake.released };
}

/** Keep the browser's install prompt so the app can offer "Install" itself. */
export function installPrompt() {
	if (typeof window === 'undefined') return;
	window.addEventListener('beforeinstallprompt', (event) => {
		// The default is deliberately NOT prevented: the browser then shows its own install
		// banner and stops warning that the page kept the prompt without ever using it.  The
		// event is still kept, so "Install app" in Settings can call prompt() from a tap.
		deferredPrompt = event;
		installable.set(true);
	});
	window.addEventListener('appinstalled', () => {
		deferredPrompt = null;
		installable.set(false);
	});
}

export async function applyInstallPrompt() {
	if (!deferredPrompt) return 'unavailable';
	try {
		await deferredPrompt.prompt();
		const choice = await deferredPrompt.userChoice;
		if (choice.outcome === 'accepted') {
			deferredPrompt = null;
			installable.set(false);
		}
		return choice.outcome;
	} catch {
		// The browser already used or withdrew the prompt (its own banner was answered).
		deferredPrompt = null;
		installable.set(false);
		return 'unavailable';
	}
}
