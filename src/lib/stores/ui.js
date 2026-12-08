// AURA-TIDES · transient UI state shared between routes and the layout
import { writable } from 'svelte/store';

/** Name of the open bottom sheet (null = none) and its optional payload. */
export const sheet = writable(null);
export const sheetPayload = writable(null);
export const toast = writable(null);

let toastTimer = null;

export function openSheet(name, payload = null) {
	sheetPayload.set(payload);
	sheet.set(name);
}

export function closeSheet() {
	sheet.set(null);
	sheetPayload.set(null);
}

export function showToast(message, ms = 2600) {
	toast.set(message);
	if (toastTimer) clearTimeout(toastTimer);
	toastTimer = setTimeout(() => toast.set(null), ms);
}
