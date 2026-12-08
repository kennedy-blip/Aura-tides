// AURA-TIDES · worldwide search — every source is asked in parallel and answers on its own,
// so the page fills in as results arrive and one slow or blocked source never holds the rest.
import { searchOpenverse } from './openverse.js';
import { searchArchive } from './archive.js';
import { searchCcmixter } from './ccmixter.js';
import { searchHeritage } from './heritage.js';
import { searchItunes, searchPodcasts } from './itunes.js';
import { searchStations } from './radio.js';

export * from './track.js';
export * from './net.js';
export * from './related.js';
export { loadArchiveItem } from './archive.js';
export { searchHeritage, heritageQuery, isHeritageDate, HERITAGE_LAST_YEAR, HERITAGE_LICENSE } from './heritage.js';
export * from './fullversion.js';
export { topPodcasts, lookupShow, searchPodcasts } from './itunes.js';
export { loadEpisodes, parseRss } from './podcasts.js';
export { stationsByCountry, radioCountries, countStationClick } from './radio.js';

export const SOURCES = [
	{ id: 'openverse', label: 'Openverse', kind: 'music', hint: 'CC-licensed full tracks', run: (q, o) => searchOpenverse(q, { ...o, limit: 16 }) },
	{ id: 'archive', label: 'Internet Archive', kind: 'music', hint: 'Netlabels and CC releases', run: (q, o) => searchArchive(q, { ...o, limit: 12, items: 5 }) },
	{ id: 'ccmixter', label: 'ccMixter', kind: 'music', hint: 'CC remixes', run: (q, o) => searchCcmixter(q, { ...o, limit: 10 }) },
	{ id: 'heritage', label: 'Heritage', kind: 'music', hint: 'Public-domain recordings before 1926', run: (q, o) => searchHeritage(q, { ...o, limit: 12, items: 5 }) },
	{ id: 'itunes', label: 'Previews', kind: 'music', hint: '30-second previews of commercial songs', run: (q, o) => searchItunes(q, { ...o, limit: 10 }) },
	{ id: 'podcasts', label: 'Podcasts', kind: 'podcast', hint: 'Shows with a public feed', run: async (q, o) => ({ shows: (await searchPodcasts(q, { ...o, limit: 8 })).shows }) },
	{ id: 'radio', label: 'Radio', kind: 'radio', hint: 'Live stations', run: (q, o) => searchStations(q, { ...o, limit: 10 }) }
];

export function describeError(err) {
	if (!err) return 'unknown error';
	if (err.name === 'AbortError') return 'timed out';
	return String(err.message || err);
}

/**
 * Search the enabled sources in parallel.
 * @param {string} query
 * @param {object} [options]
 * @param {string[]} [options.sources]     ids from SOURCES (default: all)
 * @param {string} [options.country]       store region for iTunes look-ups
 * @param {boolean} [options.commercialOnly] keep only licences that allow commercial reuse
 *   (Heritage is public domain and is always included)
 * @param {AbortSignal} [options.signal]
 * @param {(snapshot: object) => void} [options.onUpdate] called after every source answers
 */
export async function searchWorld(query, options = {}) {
	const { sources, country, commercialOnly = true, signal, onUpdate } = options;
	const enabled = SOURCES.filter((s) => !sources || sources.includes(s.id));
	const state = {
		query,
		status: Object.fromEntries(enabled.map((s) => [s.id, { state: 'loading', count: 0 }])),
		tracks: [],
		shows: [],
		stations: [],
		ids: new Set()
	};
	const snapshot = () => ({
		query: state.query,
		status: { ...state.status },
		tracks: [...state.tracks],
		shows: [...state.shows],
		stations: [...state.stations]
	});
	const collect = (list, target) => {
		for (const item of list) {
			if (!item || !item.id || state.ids.has(item.id)) continue;
			state.ids.add(item.id);
			target.push(item);
		}
	};
	await Promise.all(
		enabled.map(async (source) => {
			try {
				const out = await source.run(query, { signal, country, commercialOnly });
				const tracks = out.tracks || [];
				const shows = out.shows || [];
				collect(tracks.filter((t) => t.kind !== 'radio'), state.tracks);
				collect(tracks.filter((t) => t.kind === 'radio'), state.stations);
				collect(shows, state.shows);
				state.status[source.id] = { state: 'done', count: tracks.length + shows.length };
			} catch (err) {
				if (signal && signal.aborted) return;
				state.status[source.id] = { state: 'error', count: 0, error: describeError(err) };
			}
			if (onUpdate) onUpdate(snapshot());
		})
	);
	return snapshot();
}
