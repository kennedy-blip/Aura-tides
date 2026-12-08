// AURA-TIDES · Heritage — full-length recordings that are in the public domain in the United
// States.  Under the Music Modernization Act a sound recording published before 1923 entered the
// public domain in 2022, and recordings from 1923, 1924 and 1925 followed in 2024, 2025 and
// 2026 — so everything published up to the end of 1925 is free to play, download and keep.
// The Internet Archive's 78 rpm collection holds these discs with the label, the year and the
// complete take: blues, jazz, ragtime, waltzes, marches, early country, gospel and vaudeville.
import { getJson } from './net.js';
import { loadArchiveItem } from './archive.js';

const SEARCH = 'https://archive.org/advancedsearch.php';

/** The last publication year that is public domain in the US (as of 2026). */
export const HERITAGE_LAST_YEAR = 1925;
export const HERITAGE_LICENSE = 'Public domain (US, pre-1926)';

function words(query) {
	return String(query || '')
		.replace(/["()\\:]/g, ' ')
		.split(/\s+/)
		.filter((w) => w.length > 1)
		.slice(0, 6);
}

/** The archive.org query: 78 rpm discs dated 1880–1925 whose title, creator or subject match. */
export function heritageQuery(query) {
	const text = words(query)
		.map((w) => `"${w}"`)
		.join(' AND ');
	const scope = text ? ` AND (title:(${text}) OR creator:(${text}) OR subject:(${text}))` : '';
	return `mediatype:audio AND collection:78rpm AND date:[1880-01-01 TO ${HERITAGE_LAST_YEAR}-12-31]${scope}`;
}

/** True for a recording date that is public domain in the US today. */
export function isHeritageDate(date) {
	const year = Number(String(date || '').slice(0, 4));
	return Number.isFinite(year) && year >= 1880 && year <= HERITAGE_LAST_YEAR;
}

/** @returns {Promise<{tracks: object[], items: object[], total: number}>} */
export async function searchHeritage(query, { limit = 12, items = 5, signal } = {}) {
	const params = new URLSearchParams();
	params.set('q', heritageQuery(query));
	for (const field of ['identifier', 'title', 'creator', 'date', 'downloads', 'subject']) params.append('fl[]', field);
	params.set('rows', String(items));
	params.set('output', 'json');
	params.append('sort[]', 'downloads desc');
	const data = await getJson(`${SEARCH}?${params}`, { signal, timeout: 12000 });
	const response = (data && data.response) || {};
	// The index is not always exact about dates: keep only what the item itself dates correctly.
	const docs = (response.docs || []).filter((doc) => doc && doc.identifier && isHeritageDate(doc.date));
	const perItem = Math.max(1, Math.ceil(limit / Math.max(1, docs.length)));
	const loaded = await Promise.all(
		docs.map((doc) =>
			loadArchiveItem(doc.identifier, { doc, signal, limit: perItem, license: HERITAGE_LICENSE }).catch(() => ({ info: { identifier: doc.identifier, title: doc.identifier }, tracks: [] }))
		)
	);
	const found = loaded.filter((entry) => entry.tracks.length);
	const tracks = found
		.flatMap((entry) => entry.tracks)
		.slice(0, limit)
		.map((track) => ({ ...track, providerLabel: 'Internet Archive · 78 rpm', license: HERITAGE_LICENSE, tags: [...new Set([...(track.tags || []), 'heritage', '78 rpm'])] }));
	return { tracks, items: found.map((entry) => entry.info), total: Number(response.numFound) || 0 };
}
