// AURA-TIDES · API client (same-origin `/api` by default; `settings.apiBase` for the APK).
// Every call resolves to { ok, status, data, error } — it never throws, so callers can stay
// local-first when the Python API is not reachable (static hosting, airplane mode).
import { writable, get } from 'svelte/store';
import { settings } from './stores/settings.js';

const TIMEOUT = 5000;

/** null = not checked yet, true = the Python API answered /api/health, false = unreachable. */
export const apiOnline = writable(null);

export function apiBase() {
	return String(get(settings).apiBase || '').replace(/\/$/, '');
}

async function request(path, options = {}) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeout || TIMEOUT);
	try {
		const res = await fetch(`${apiBase()}/api${path}`, {
			...options,
			signal: controller.signal,
			headers: { 'content-type': 'application/json', ...(options.headers || {}) }
		});
		const data = await res.json().catch(() => ({}));
		return { ok: res.ok && data.ok !== false, status: res.status, data, error: null };
	} catch (err) {
		return { ok: false, status: 0, data: null, error: String((err && err.message) || err) };
	} finally {
		clearTimeout(timer);
	}
}

export const apiGet = (path, options) => request(path, { ...options, method: 'GET' });
export const apiPost = (path, body, options) => request(path, { ...options, method: 'POST', body: JSON.stringify(body || {}) });

/** Probe /api/health; updates `apiOnline` and returns whether the API is reachable. */
export async function checkApi() {
	const res = await apiGet('/health', { timeout: 2500 });
	apiOnline.set(res.ok);
	return res.ok;
}
