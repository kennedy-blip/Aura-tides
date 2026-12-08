// AURA-TIDES · haptics (Capacitor TideHaptics plugin on Android, navigator.vibrate on the web)
import { get } from 'svelte/store';
import { settings } from '../stores/settings.js';

const PATTERNS = {
	tap: 8,
	select: 12,
	play: [10, 30, 10],
	skip: [14, 24, 14],
	like: [8, 40, 16],
	error: [40, 40, 40]
};

/** Fire a haptic pulse.  Returns true when the device actually vibrated. */
export function haptic(kind = 'tap') {
	if (typeof window === 'undefined' || !get(settings).haptics) return false;
	const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.TideHaptics;
	if (plugin && typeof plugin.impact === 'function') {
		plugin.impact({ style: kind }).catch(() => {});
		return true;
	}
	if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
		return navigator.vibrate(PATTERNS[kind] || PATTERNS.tap);
	}
	return false;
}
