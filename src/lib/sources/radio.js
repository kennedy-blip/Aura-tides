// AURA-TIDES · live radio — the community Radio Browser directory (https://radio-browser.info).
// Stations are streams, not files: they play through the streaming path and cannot be saved.
// Only https stations are listed (a plain-http stream is blocked as mixed content on the web
// and by the Android build).
import { getJson, proxyUrl } from './net.js';
import { worldTrack, cleanText } from './track.js';

const SERVERS = ['https://all.api.radio-browser.info', 'https://de1.api.radio-browser.info', 'https://de2.api.radio-browser.info'];
let serverIndex = 0;

async function radioGet(path, { signal, timeout = 9000 } = {}) {
	let lastError = null;
	for (let attempt = 0; attempt < SERVERS.length; attempt++) {
		const index = (serverIndex + attempt) % SERVERS.length;
		try {
			const data = await getJson(`${SERVERS[index]}${path}`, { signal, timeout });
			serverIndex = index;
			return data;
		} catch (err) {
			lastError = err;
			if (signal && signal.aborted) throw err;
		}
	}
	throw lastError || new Error('The radio directory is unreachable');
}

const tagList = (station) =>
	String(station.tags || '')
		.split(',')
		.map((tag) => tag.trim())
		.filter(Boolean);

export function stationToTrack(station) {
	if (!station || !station.stationuuid) return null;
	const url = station.url_resolved || station.url || '';
	if (!/^https:\/\//i.test(url) || Number(station.hls) === 1 || Number(station.ssl_error) === 1 || Number(station.lastcheckok) === 0) return null;
	const tags = tagList(station);
	return worldTrack({
		id: `rb-${station.stationuuid}`,
		title: cleanText(station.name, 70),
		artist: [station.country, tags[0]].filter(Boolean).join(' · ') || 'Live radio',
		album: 'Live radio',
		albumKey: station.countrycode || 'world',
		genre: tags[0] || 'Radio',
		duration: 0,
		src: url,
		mime: 'audio/mpeg',
		codec: [station.codec || 'Stream', station.bitrate ? `${station.bitrate} kbps` : ''].filter(Boolean).join(' · '),
		bytes: 0,
		via: 'direct',
		license: 'Live stream · © its broadcaster',
		licenseUrl: station.homepage || '',
		provider: 'radio',
		providerLabel: `Radio · ${station.country || 'Worldwide'}`,
		sourceUrl: station.homepage || '',
		// Station logos are read through the API relay, which answers with the app's own tile
		// when a logo is gone, hotlink-protected or not an image — so a dead icon is a
		// placeholder, not a failed request in the page.
		artwork: /^https:\/\//i.test(station.favicon || '') ? proxyUrl(station.favicon, 'image') : '',
		tags,
		kind: 'radio',
		live: true,
		downloadable: false
	});
}

const SEARCH_PARAMS = 'hidebroken=true&order=clickcount&reverse=true&is_https=true';

export async function searchStations(query, { limit = 12, signal } = {}) {
	const data = await radioGet(`/json/stations/search?name=${encodeURIComponent(query)}&limit=${Math.min(50, limit * 2)}&${SEARCH_PARAMS}`, { signal });
	return { tracks: (Array.isArray(data) ? data : []).map(stationToTrack).filter(Boolean).slice(0, limit) };
}

export async function stationsByCountry(code, { limit = 24, signal } = {}) {
	const data = await radioGet(`/json/stations/search?countrycode=${encodeURIComponent(String(code).toUpperCase())}&limit=${Math.min(100, limit * 2)}&${SEARCH_PARAMS}`, { signal });
	return { tracks: (Array.isArray(data) ? data : []).map(stationToTrack).filter(Boolean).slice(0, limit) };
}

/** Countries with the most stations: [{ code, name, stations }]. */
export async function radioCountries({ signal } = {}) {
	const data = await radioGet('/json/countries?hidebroken=true', { signal });
	return (Array.isArray(data) ? data : [])
		.filter((c) => c && c.iso_3166_1 && Number(c.stationcount) > 0)
		.map((c) => ({ code: String(c.iso_3166_1).toUpperCase(), name: cleanText(c.name, 60), stations: Number(c.stationcount) || 0 }))
		.sort((a, b) => b.stations - a.stations);
}

/** The directory counts a click when a station is played; this is that call. */
export function countStationClick(stationuuid) {
	if (!stationuuid || typeof fetch !== 'function') return;
	fetch(`${SERVERS[serverIndex]}/json/url/${encodeURIComponent(stationuuid)}`, { keepalive: true }).catch(() => {});
}
