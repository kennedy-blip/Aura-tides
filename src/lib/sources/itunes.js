// AURA-TIDES · Apple iTunes — song previews (30 s, stream only) and podcast discovery.
// The Search API is the only keyless way to find a commercial song; its terms allow playing
// the preview with a link to the store, never downloading or caching it, so previews carry
// `downloadable: false` and a "courtesy of iTunes" credit.  Podcast shows are looked up here
// only to find the publisher's RSS feed — the episodes themselves come from that feed.
import { getJson, regionCode } from './net.js';
import { worldTrack, cleanText, yearOf } from './track.js';

const SEARCH = 'https://itunes.apple.com/search';
const LOOKUP = 'https://itunes.apple.com/lookup';

export const ITUNES_CREDIT = 'Preview provided courtesy of iTunes';

function biggerArtwork(url, size = 300) {
	return String(url || '').replace(/\/\d+x\d+bb\.(jpg|png)$/i, `/${size}x${size}bb.$1`);
}

export function itunesToTrack(item) {
	if (!item || !item.trackId || !item.previewUrl) return null;
	return worldTrack({
		id: `it-${item.trackId}`,
		title: item.trackName,
		artist: item.artistName,
		album: item.collectionName || 'Single',
		albumKey: item.collectionId || item.trackId,
		genre: item.primaryGenreName || 'Pop',
		year: yearOf(item.releaseDate),
		duration: 30,
		src: item.previewUrl,
		mime: 'audio/mp4',
		codec: 'AAC preview',
		bytes: 0,
		via: 'direct',
		license: ITUNES_CREDIT,
		licenseUrl: item.trackViewUrl || '',
		provider: 'itunes',
		providerLabel: 'iTunes preview',
		sourceUrl: item.trackViewUrl || '',
		artwork: biggerArtwork(item.artworkUrl100 || item.artworkUrl60),
		explicit: item.trackExplicitness === 'explicit',
		preview: true,
		downloadable: false,
		kind: 'song'
	});
}

export function itunesToShow(item) {
	if (!item || !item.collectionId) return null;
	return {
		id: `show-${item.collectionId}`,
		collectionId: item.collectionId,
		title: cleanText(item.collectionName || item.trackName, 120),
		author: cleanText(item.artistName, 120),
		feedUrl: item.feedUrl || '',
		artwork: item.artworkUrl600 || biggerArtwork(item.artworkUrl100),
		genres: (item.genres || []).filter((g) => g && g !== 'Podcasts'),
		episodes: Number(item.trackCount) || 0,
		url: item.collectionViewUrl || item.trackViewUrl || '',
		summary: ''
	};
}

/** Songs with a 30-second preview. */
export async function searchItunes(query, { limit = 10, country, signal } = {}) {
	const params = new URLSearchParams({ term: query, media: 'music', entity: 'song', limit: String(limit), country: regionCode(country) });
	const data = await getJson(`${SEARCH}?${params}`, { signal, timeout: 10000 });
	return { tracks: (data.results || []).map(itunesToTrack).filter(Boolean), total: Number(data.resultCount) || 0 };
}

/** Podcast shows matching a term. */
export async function searchPodcasts(query, { limit = 8, country, signal } = {}) {
	const params = new URLSearchParams({ term: query, media: 'podcast', entity: 'podcast', limit: String(limit), country: regionCode(country) });
	const data = await getJson(`${SEARCH}?${params}`, { signal, timeout: 10000 });
	return { shows: (data.results || []).map(itunesToShow).filter(Boolean) };
}

/** The top chart of a store region (JSON RSS feed). */
export async function topPodcasts(country, { limit = 12, signal } = {}) {
	const code = regionCode(country).toLowerCase();
	const res = await fetch(`https://itunes.apple.com/${code}/rss/toppodcasts/limit=${Math.min(50, limit)}/json`, { signal });
	if (!res.ok) throw new Error(`Chart request failed (${res.status})`);
	const data = await res.json();
	const entries = (data.feed && data.feed.entry) || [];
	const list = Array.isArray(entries) ? entries : [entries];
	return {
		shows: list
			.map((entry) => {
				const id = entry.id && entry.id.attributes && entry.id.attributes['im:id'];
				if (!id) return null;
				const images = Array.isArray(entry['im:image']) ? entry['im:image'] : [];
				return {
					id: `show-${id}`,
					collectionId: Number(id),
					title: cleanText(entry['im:name'] && entry['im:name'].label, 120),
					author: cleanText(entry['im:artist'] && entry['im:artist'].label, 120),
					feedUrl: '',
					artwork: biggerArtwork(images.length ? images[images.length - 1].label : '', 300),
					genres: entry.category && entry.category.attributes ? [entry.category.attributes.label] : [],
					episodes: 0,
					url: entry.link && entry.link.attributes ? entry.link.attributes.href : '',
					summary: cleanText(entry.summary && entry.summary.label, 400)
				};
			})
			.filter(Boolean)
	};
}

/** Fill in a show's feed URL (chart entries only carry the store id). */
export async function lookupShow(collectionId, { country, signal } = {}) {
	const params = new URLSearchParams({ id: String(collectionId), entity: 'podcast', country: regionCode(country) });
	const data = await getJson(`${LOOKUP}?${params}`, { signal, timeout: 10000 });
	const show = (data.results || []).map(itunesToShow).find(Boolean);
	if (!show || !show.feedUrl) throw new Error('This show does not publish a public feed');
	return show;
}
