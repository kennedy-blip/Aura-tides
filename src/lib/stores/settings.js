// AURA-TIDES · settings (persisted in IndexedDB: listener_profile / "settings")
import { writable, get } from 'svelte/store';
import { STORES, SETTINGS_KEY, get as dbGet, put as dbPut } from '../db/idb.js';
import { DEFAULT_EQ, EQ_PRESETS, normalizeEq, clampGainDb, clampQ } from '../engines/equalizer.js';

export const THEMES = [
	{ id: 'obsidian', label: 'Dark Obsidian', color: '#07080d' },
	{ id: 'frost', label: 'Daylight Frost', color: '#eef3fb' },
	{ id: 'darkroom', label: 'Darkroom', color: '#120b04' },
	{ id: 'eco', label: 'Eco-Glass', color: '#06140f' }
];

export const EQ_DEVICE_PRESETS = [
	{ id: 'headphones', name: 'Headphones' },
	{ id: 'phone', name: 'Phone speakers' },
	{ id: 'speaker', name: 'Home speaker' },
	{ id: 'car', name: 'Car audio' }
];

function eqDevice(name) {
	return { name, ...normalizeEq(DEFAULT_EQ) };
}

export const DEFAULT_SETTINGS = {
	theme: 'obsidian',
	crossfade: { mode: 'auto', seconds: 4, beatAlign: true },
	normalize: true,
	quality: 'lossless',
	eqDevice: 'headphones',
	eqDevices: Object.fromEntries(EQ_DEVICE_PRESETS.map((d) => [d.id, eqDevice(d.name)])),
	visualizer: true,
	visualizerPreset: 'tide',
	visualizerAccent: '', // custom colour (Pro); empty = the track palette
	lyrics: true,
	haptics: true,
	sensors: 'auto',
	dataSaver: false,
	autoplayRadio: true,
	reducedMotion: false,
	sleepMinutes: 0,
	roomName: '',
	// Worldwide sources: store region for iTunes look-ups (empty = the browser locale) and
	// whether results are limited to licences that allow commercial reuse.
	worldRegion: '',
	worldCommercialOnly: true,
	// Show only full-length recordings in worldwide results (30-second previews are hidden).
	worldFullLengthOnly: false,
	// Offline listening: play only what is on this device, and keep liked tracks downloaded.
	offlineMode: false,
	autoDownloadLikes: false,
	// 'best' keeps the lossless file when the track has one, 'lossy' always takes the small one.
	downloadQuality: 'best',
	// Base URL of the Python API when the app is not served from the same origin (the APK): the
	// Android workflow bakes the production URL in through VITE_API_BASE, the web build leaves it empty.
	apiBase: import.meta.env?.VITE_API_BASE || ''
};

export const settings = writable(structuredClone(DEFAULT_SETTINGS));
export const settingsReady = writable(false);

let saveTimer = null;

function writeSettings(value) {
	dbPut(STORES.profile, { id: SETTINGS_KEY, ...value, updatedAt: Date.now() }).catch(() => {});
}

function scheduleSave(value) {
	if (saveTimer) clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		saveTimer = null;
		writeSettings(value);
	}, 120);
}

/** Write a pending change at once (the app is being hidden or closed). */
function flushSave() {
	if (!saveTimer) return;
	clearTimeout(saveTimer);
	saveTimer = null;
	writeSettings(get(settings));
}

if (typeof window !== 'undefined') {
	window.addEventListener('pagehide', flushSave);
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') flushSave();
	});
}

/** Load persisted settings (falls back to defaults) and apply the theme. */
export async function hydrateSettings() {
	let value = structuredClone(DEFAULT_SETTINGS);
	try {
		const row = await dbGet(STORES.profile, SETTINGS_KEY);
		if (row) {
			const { id, updatedAt, ...stored } = row;
			value = { ...value, ...stored };
			value.crossfade = { ...DEFAULT_SETTINGS.crossfade, ...(stored.crossfade || {}) };
			value.eqDevices = { ...DEFAULT_SETTINGS.eqDevices, ...(stored.eqDevices || {}) };
			for (const key of Object.keys(value.eqDevices)) value.eqDevices[key] = normalizeEq(value.eqDevices[key]);
			if (!value.eqDevices[value.eqDevice]) value.eqDevice = 'headphones';
		}
	} catch {
		/* first run or storage unavailable */
	}
	settings.set(value);
	applyTheme(value.theme);
	settingsReady.set(true);
	return value;
}

function update(fn) {
	settings.update((current) => {
		const next = fn(structuredClone(current));
		scheduleSave(next);
		return next;
	});
}

export function applyTheme(theme) {
	if (typeof document === 'undefined') return;
	document.documentElement.dataset.theme = THEMES.some((t) => t.id === theme) ? theme : 'obsidian';
	const meta = document.querySelector('meta[name="theme-color"]');
	const entry = THEMES.find((t) => t.id === theme) || THEMES[0];
	if (meta) meta.setAttribute('content', entry.color);
}

export function setTheme(theme) {
	update((s) => {
		s.theme = theme;
		return s;
	});
	applyTheme(theme);
}

export function setCrossfade(patch) {
	update((s) => {
		s.crossfade = { ...s.crossfade, ...patch };
		if (s.crossfade.mode === 'gapless') s.crossfade.seconds = 0;
		return s;
	});
}

export function setSetting(key, value) {
	update((s) => {
		s[key] = value;
		return s;
	});
}

// ------------------------------------------------------------------ per-device EQ
export function activeEq() {
	const s = get(settings);
	return normalizeEq(s.eqDevices[s.eqDevice] || DEFAULT_EQ);
}

function updateEq(deviceId, fn) {
	update((s) => {
		const eq = normalizeEq(s.eqDevices[deviceId] || DEFAULT_EQ);
		s.eqDevices[deviceId] = { name: (s.eqDevices[deviceId] && s.eqDevices[deviceId].name) || deviceId, ...normalizeEq(fn(eq)) };
		return s;
	});
}

export function setEqBand(index, gainDb, deviceId = get(settings).eqDevice) {
	updateEq(deviceId, (eq) => {
		eq.bands[index] = clampGainDb(gainDb);
		return eq;
	});
}

export function setEqQ(q, deviceId = get(settings).eqDevice) {
	updateEq(deviceId, (eq) => {
		eq.q = clampQ(q);
		return eq;
	});
}

export function setEqPreamp(preampDb, deviceId = get(settings).eqDevice) {
	updateEq(deviceId, (eq) => {
		eq.preampDb = clampGainDb(preampDb);
		return eq;
	});
}

export function setEqEnabled(enabled, deviceId = get(settings).eqDevice) {
	updateEq(deviceId, (eq) => {
		eq.enabled = Boolean(enabled);
		return eq;
	});
}

export function applyEqPreset(preset, deviceId = get(settings).eqDevice) {
	const bands = EQ_PRESETS[preset] || EQ_PRESETS.flat;
	updateEq(deviceId, (eq) => {
		eq.bands = bands.slice();
		return eq;
	});
}

export function setEqDevice(deviceId) {
	update((s) => {
		if (!s.eqDevices[deviceId]) return s;
		s.eqDevice = deviceId;
		return s;
	});
}

export function addEqDevice(name) {
	const id = `device-${Date.now().toString(36)}`;
	update((s) => {
		s.eqDevices[id] = eqDevice(name.trim() || 'New device');
		s.eqDevice = id;
		return s;
	});
	return id;
}

export function removeEqDevice(id) {
	update((s) => {
		if (Object.keys(s.eqDevices).length <= 1 || !s.eqDevices[id]) return s;
		delete s.eqDevices[id];
		if (s.eqDevice === id) s.eqDevice = Object.keys(s.eqDevices)[0];
		return s;
	});
}

export function resetSettings() {
	settings.set(structuredClone(DEFAULT_SETTINGS));
	scheduleSave(get(settings));
	applyTheme(DEFAULT_SETTINGS.theme);
}
