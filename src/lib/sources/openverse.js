// AURA-TIDES · Openverse — the index of openly licensed audio (Jamendo, Freesound, Wikimedia).
// Full-length tracks, no key: https://api.openverse.org/v1/audio/?q=…
// Anonymous callers get 100 requests a minute and 1000 a day, so one search = one request.
import { getJson, proxyUrl } from './net.js';
import { worldTrack, cleanText, licenseLabel, estimateBytes, mimeFor } from './track.js';

const ENDPOINT = 'https://api.openverse.org/v1/audio/';
const SOURCE_LABEL = {
	jamendo: 'Jamendo',
	freesound: 'Freesound',
	wikimedia_audio: 'Wikimedia Commons',
	wikimedia: 'Wikimedia Commons',
	ccmixter: 'ccMixter',
	florec: 'Florec'
};

export function openverseToTrack(item) {
	if (!item || !item.id || !item.url) return null;
	const provider = String(item.source || item.provider || 'openverse').toLowerCase();
	// Jamendo's storage answers with inconsistent CORS headers: its bytes are relayed.
	const via = provider === 'jamendo' ? 'proxy' : 'direct';
	const duration = (Number(item.duration) || 0) / 1000;
	const set = item.audio_set && typeof item.audio_set === 'object' ? item.audio_set : null;
	const music = item.category !== 'sound';
	return worldTrack({
		id: `ov-${item.id}`,
		title: item.title,
		artist: item.creator,
		album: (set && set.title) || (music ? 'Single' : 'Sound'),
		albumKey: (set && set.foreign_landing_url) || item.id,
		genre: (item.genres && item.genres[0]) || (music ? 'Openverse' : 'Sound'),
		duration,
		src: via === 'proxy' ? proxyUrl(item.url, 'audio') : item.url,
		upstream: via === 'proxy' ? item.url : '',
		mime: mimeFor(item.filetype || item.url),
		codec: String(item.filetype || 'audio').toUpperCase().replace(/^MP3\d$/, 'MP3'),
		bytes: Number(item.filesize) || estimateBytes(duration, item.bit_rate),
		via,
		license: licenseLabel(item.license, item.license_version),
		licenseUrl: item.license_url || '',
		provider: 'openverse',
		providerLabel: `Openverse · ${SOURCE_LABEL[provider] || provider}`,
		sourceUrl: item.foreign_landing_url || '',
		attribution: item.attribution || '',
		artwork: item.thumbnail || '',
		explicit: item.mature,
		tags: (item.tags || []).map((t) => (typeof t === 'string' ? t : t && t.name)),
		kind: music ? 'song' : 'sound'
	});
}

/** @returns {Promise<{tracks: object[], total: number}>} */
export async function searchOpenverse(query, { limit = 16, signal, category = 'music', commercialOnly = true } = {}) {
	const params = new URLSearchParams({ q: query, page_size: String(Math.min(20, Math.max(1, limit))) });
	if (category) params.set('category', category);
	if (commercialOnly) params.set('license_type', 'commercial'); // CC BY, CC BY-SA, CC0, public domain
	const data = await getJson(`${ENDPOINT}?${params}`, { signal, timeout: 11000 });
	const tracks = (data.results || []).map(openverseToTrack).filter(Boolean);
	return { tracks, total: Number(data.result_count) || tracks.length };
}
