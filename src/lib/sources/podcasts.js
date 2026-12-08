// AURA-TIDES · podcasts — episodes come from the publisher's own RSS feed (the way podcast
// apps get them); the feed is read through the API relay because most hosts send no CORS
// header on XML.  Everything else (search, charts, artwork) is plain JSON from iTunes.
import { fetchWithTimeout, proxyUrl } from './net.js';
import { lookupShow } from './itunes.js';
import { worldTrack, cleanText, decodeEntities, parseDuration, yearOf, hashId, mimeFor } from './track.js';

function escapeRe(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Text content of the first `<name>…</name>` in a block (CDATA aware). */
export function tagText(block, name) {
	const re = new RegExp(`<${escapeRe(name)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRe(name)}>`, 'i');
	const match = re.exec(block);
	if (!match) return '';
	return decodeEntities(match[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')).trim();
}

/** Value of one attribute in a start tag's attribute list. */
export function attrValue(text, name) {
	const re = new RegExp(`\\b${escapeRe(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
	const match = re.exec(text);
	return match ? decodeEntities(match[1] ?? match[2] ?? '') : '';
}

/**
 * Minimal RSS 2.0 reader: the show header plus every item that carries an audio enclosure.
 * Written without DOMParser so it also runs in the unit tests.
 */
export function parseRss(xml) {
	const text = String(xml || '');
	const cut = text.search(/<item[\s>]/i);
	const head = cut > 0 ? text.slice(0, cut) : text;
	const imageTag = /<itunes:image\b([^>]*?)\/?>/i.exec(head);
	const feed = {
		title: cleanText(tagText(head, 'title'), 120),
		author: cleanText(tagText(head, 'itunes:author') || tagText(head, 'author'), 120),
		artwork: imageTag ? attrValue(imageTag[1], 'href') : '',
		description: cleanText(tagText(head, 'description') || tagText(head, 'itunes:summary'), 400),
		items: []
	};
	const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
	let match;
	while ((match = re.exec(text)) && feed.items.length < 400) {
		const block = match[1];
		const enclosure = /<enclosure\b([^>]*?)\/?>/i.exec(block);
		const url = enclosure ? attrValue(enclosure[1], 'url') : '';
		if (!/^https?:\/\//i.test(url)) continue;
		const published = tagText(block, 'pubDate');
		const when = Date.parse(published);
		feed.items.push({
			guid: cleanText(tagText(block, 'guid'), 200),
			title: cleanText(tagText(block, 'title'), 200),
			url,
			type: enclosure ? attrValue(enclosure[1], 'type') : '',
			bytes: Number(enclosure ? attrValue(enclosure[1], 'length') : 0) || 0,
			duration: parseDuration(tagText(block, 'itunes:duration')),
			published: Number.isFinite(when) ? new Date(when).toISOString() : '',
			description: cleanText(tagText(block, 'itunes:summary') || tagText(block, 'description') || tagText(block, 'content:encoded'), 600),
			explicit: /^(yes|true|explicit)$/i.test(tagText(block, 'itunes:explicit'))
		});
	}
	return feed;
}

export function episodeToTrack(show, feed, item) {
	return worldTrack({
		id: `pod-${hashId(item.url)}`,
		title: item.title,
		artist: show.author || feed.author || show.title,
		album: show.title || feed.title,
		albumKey: show.id,
		genre: (show.genres && show.genres[0]) || 'Podcast',
		year: yearOf(item.published),
		duration: item.duration,
		src: item.url,
		mime: item.type || mimeFor(item.url),
		codec: 'Podcast',
		bytes: item.bytes,
		via: 'direct',
		license: 'Podcast episode · © its publisher',
		licenseUrl: show.url || '',
		provider: 'podcast',
		providerLabel: `Podcast · ${show.title || feed.title}`,
		sourceUrl: show.url || item.url,
		artwork: show.artwork || feed.artwork || '',
		explicit: item.explicit,
		kind: 'episode',
		publishedAt: item.published
	});
}

/** Read a show's feed and return its latest episodes as tracks. */
export async function loadEpisodes(show, { limit = 30, country, signal } = {}) {
	let target = show;
	if (!target.feedUrl) target = await lookupShow(target.collectionId, { country, signal });
	if (!/^https:\/\//i.test(target.feedUrl)) throw new Error('This feed is not served over https');
	const res = await fetchWithTimeout(proxyUrl(target.feedUrl, 'feed'), { signal, timeout: 20000, headers: { Accept: 'application/rss+xml, application/xml, text/xml' } });
	if (!res.ok) {
		// The relay says why: a web page instead of a feed, a publisher that is down, a feed
		// that is too large …
		let reason = '';
		try {
			reason = String((await res.json()).error || '');
		} catch {
			/* not a JSON answer */
		}
		throw new Error(`Feed request failed (${res.status})${reason ? `: ${reason}` : ''}`);
	}
	const feed = parseRss(await res.text());
	const tracks = feed.items.slice(0, limit).map((item) => episodeToTrack(target, feed, item));
	return { show: { ...target, title: target.title || feed.title, author: target.author || feed.author, artwork: target.artwork || feed.artwork }, tracks, feed };
}
