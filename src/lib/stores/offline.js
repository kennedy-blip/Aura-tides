// AURA-TIDES · what can play without a connection.
//
// A worldwide track always comes from a server, so it needs a download.  The bundled catalog is
// inside the Android app itself and therefore always available there; on the web it is only
// guaranteed when it was downloaded (the service worker may also have cached it, which is why
// "the network is down" alone never blocks a catalog track on the web).

/**
 * True when a track cannot be played right now because its audio is not on this device.
 * @param {object} track
 * @param {object} state
 * @param {boolean} [state.stored]       a copy is in offline_audio (downloaded or imported)
 * @param {boolean} [state.offlineMode]  the listener asked for offline listening only
 * @param {boolean} [state.online]       the device reports a connection
 * @param {boolean} [state.native]       running inside the Android app
 */
export function offlineBlocked(track, { stored = false, offlineMode = false, online = true, native = false } = {}) {
	if (!track || stored) return false;
	if (track.source === 'import') return false; // the player explains that the file is gone
	if (offlineMode) return track.source === 'world' || !native;
	return !online && track.source === 'world';
}

/** The message shown when a track is refused. */
export function offlineMessage(track) {
	const title = (track && track.title) || 'This track';
	return `“${title}” is not downloaded for offline listening`;
}
