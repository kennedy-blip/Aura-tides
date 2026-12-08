// AURA-TIDES · HTTP helpers shared by the worldwide sources.
//
// Most sources are read straight from the browser (their CORS headers allow it).  The ones
// that do not — ccMixter and Jamendo storage — go through the API's `/api/proxy` relay, which
// is same-origin on the web and `apiBase()` in the Android build.
import { apiBase } from '../api.js';

export const DEFAULT_TIMEOUT = 10000;

/** fetch() that gives up after `timeout` ms and still honours an outer AbortSignal. */
export async function fetchWithTimeout(url, options = {}) {
	const { timeout = DEFAULT_TIMEOUT, signal, headers, ...rest } = options;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeout);
	const forward = () => controller.abort();
	if (signal) {
		if (signal.aborted) controller.abort();
		else signal.addEventListener('abort', forward);
	}
	try {
		return await fetch(url, { ...rest, headers, signal: controller.signal });
	} finally {
		clearTimeout(timer);
		if (signal) signal.removeEventListener('abort', forward);
	}
}

/** GET + JSON with a readable error. */
export async function getJson(url, options = {}) {
	const res = await fetchWithTimeout(url, { ...options, headers: { Accept: 'application/json', ...(options.headers || {}) } });
	if (!res.ok) {
		const err = new Error(`HTTP ${res.status}`);
		err.status = res.status;
		throw err;
	}
	return res.json();
}

/** The relay URL for one upstream read (`kind`: audio | feed | json). */
export function proxyUrl(url, kind = 'audio') {
	return `${apiBase()}/api/proxy?kind=${encodeURIComponent(kind)}&url=${encodeURIComponent(url)}`;
}

/**
 * The URL to play or download for a track file.  Proxy URLs are rebuilt from the upstream
 * address so a track saved on one device (web) still resolves on another (the APK).
 */
export function fileUrl(file) {
	if (!file) return '';
	if (file.via === 'proxy' && file.upstream) return proxyUrl(file.upstream, 'audio');
	return file.src;
}

/** The store region used for iTunes look-ups: the listener's choice, else their locale. */
export function regionCode(preferred) {
	const wanted = String(preferred || '').toUpperCase();
	if (/^[A-Z]{2}$/.test(wanted)) return wanted;
	try {
		const tag = (navigator.languages && navigator.languages[0]) || navigator.language || '';
		const region = String(tag).split('-')[1];
		if (region && /^[A-Za-z]{2}$/.test(region)) return region.toUpperCase();
	} catch {
		/* no navigator (tests) */
	}
	return 'US';
}
