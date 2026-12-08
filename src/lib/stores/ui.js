// AURA-TIDES · transient UI state shared between routes and the layout
import { writable } from 'svelte/store';

/** Name of the open bottom sheet (null = none). */
export const sheet = writable(null);
export const toast = writable(null);

let toastTimer = null;

export function openSheet(name) {
	sheet.set(name);
}

export function closeSheet() {
	sheet.set(null);
}

export function showToast(message, ms = 2600) {
	toast.set(message);
	if (toastTimer) clearTimeout(toastTimer);
	toastTimer = setTimeout(() => toast.set(null), ms);
}
