// AURA-TIDES · listener profile + RBAC tiers (Standard / Pro / Admin)
import { writable, derived, get } from 'svelte/store';
import { STORES, PROFILE_KEY, get as dbGet, put as dbPut } from '../db/idb.js';

export const ROLES = ['Standard', 'Pro', 'Admin'];

export const PERMISSIONS = {
	'lossless.on-demand': ['Standard', 'Pro', 'Admin'],
	'downloads.offline': ['Standard', 'Pro', 'Admin'],
	'skips.unlimited': ['Standard', 'Pro', 'Admin'],
	'room.join': ['Standard', 'Pro', 'Admin'],
	'room.host': ['Pro', 'Admin'],
	'eq.presets': ['Standard', 'Pro', 'Admin'],
	'eq.device-profiles': ['Pro', 'Admin'],
	'dj.explain': ['Standard', 'Pro', 'Admin'],
	'dj.steer': ['Pro', 'Admin'],
	'visualizer': ['Standard', 'Pro', 'Admin'],
	'visualizer.custom': ['Pro', 'Admin'],
	'karaoke': ['Standard', 'Pro', 'Admin'],
	'sleepmixer': ['Pro', 'Admin'],
	'import.local': ['Pro', 'Admin'],
	'inspector': ['Standard', 'Pro', 'Admin'],
	'admin.tools': ['Admin']
};

const DEFAULT_PROFILE = {
	id: PROFILE_KEY,
	displayName: 'Listener',
	role: 'Pro',
	createdAt: 0,
	deviceId: ''
};

export const profile = writable({ ...DEFAULT_PROFILE });
export const role = derived(profile, (p) => p.role);

export function can(permission, roleName = get(profile).role) {
	const allowed = PERMISSIONS[permission];
	return Array.isArray(allowed) ? allowed.includes(roleName) : true;
}

function deviceId() {
	const bytes = new Uint8Array(8);
	if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hydrateProfile() {
	let value = { ...DEFAULT_PROFILE, createdAt: Date.now(), deviceId: deviceId() };
	try {
		const row = await dbGet(STORES.profile, PROFILE_KEY);
		if (row) value = { ...value, ...row, id: PROFILE_KEY };
		if (!value.deviceId) value.deviceId = deviceId();
		if (!ROLES.includes(value.role)) value.role = 'Pro';
	} catch {
		/* storage unavailable: keep the in-memory profile */
	}
	profile.set(value);
	dbPut(STORES.profile, value).catch(() => {});
	return value;
}

export function setRole(nextRole) {
	if (!ROLES.includes(nextRole)) return;
	profile.update((p) => {
		const next = { ...p, role: nextRole };
		dbPut(STORES.profile, next).catch(() => {});
		return next;
	});
}

export function setDisplayName(name) {
	profile.update((p) => {
		const next = { ...p, displayName: String(name || '').trim() || 'Listener' };
		dbPut(STORES.profile, next).catch(() => {});
		return next;
	});
}
