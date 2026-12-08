// AURA-TIDES · the native bridge (Capacitor).  Everything here answers "am I inside the Android
// app, and is one of its plugins there?" — every caller keeps a web path for when it is not.
function capacitor() {
	return typeof window !== 'undefined' && window.Capacitor ? window.Capacitor : null;
}

/** True inside the Android app (the web build never sets `window.Capacitor`). */
export function isNative() {
	const cap = capacitor();
	return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

/** One of the app's own plugins (TideHaptics, TideDownloads, TideMedia), or null. */
export function nativePlugin(name) {
	const cap = capacitor();
	const plugin = cap && cap.Plugins ? cap.Plugins[name] : null;
	return plugin && typeof plugin.addListener === 'function' ? plugin : null;
}

// The page plays through the app's own media notification (TideMediaService) instead of the
// web view's Media Session, so that only one notification with controls is ever shown.
let mediaActive = false;
export function setNativeMediaActive(on) {
	mediaActive = Boolean(on);
}
export function nativeMediaActive() {
	return mediaActive;
}
