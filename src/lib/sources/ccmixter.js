// AURA-TIDES · ccMixter — remixes and samples published under Creative Commons.
// The query API sends no CORS header and the files are hotlink-protected, so both are read
// through the API relay (`/api/proxy?kind=json|audio`), which adds the Referer ccMixter wants.
import { getJson, proxyUrl } from './net.js';
import { worldTrack, cleanText, parseDuration, parseSize } from './track.js';

const API = 'https://ccmixter.org/api/query';

const SYSTEM_TAGS = new Set(['media', 'remix', 'trackback', 'in_web', 'in_video', 'in_podcast', 'audio', 'mp3', 'ogg', 'flac', 'stereo', 'mono', 'cbr', 'vbr', 'non_commercial', 'attribution', 'editorial_pick', 'reuse_aloud', 'how_i_did_it', 'secret_mixter', 'mixup']);

function userTags(upload) {
	return String((upload.upload_extra && upload.upload_extra.usertags) || '')
		.split(',')
		.map((tag) => tag.trim().replace(/_/g, ' '))
		.filter((tag) => tag && !SYSTEM_TAGS.has(tag.replace(/ /g, '_')) && !/^bpm_/.test(tag.replace(/ /g, '_')));
}

export function ccmixterToTrack(upload) {
	if (!upload || !upload.upload_id) return null;
	const files = Array.isArray(upload.files) ? upload.files : [];
	const file = files.find((f) => f && f.download_url && /^audio\//i.test((f.file_format_info && f.file_format_info.mime_type) || ''));
	if (!file) return null;
	const info = file.file_format_info || {};
	const tags = userTags(upload);
	return worldTrack({
		id: `cc-${upload.upload_id}`,
		title: upload.upload_name,
		artist: upload.user_real_name || upload.user_name,
		album: 'ccMixter',
		albumKey: 'ccmixter',
		genre: tags[0] || 'ccMixter',
		duration: parseDuration(info.ps),
		bpm: Number(upload.upload_extra && upload.upload_extra.bpm) || 0,
		src: proxyUrl(file.download_url, 'audio'),
		upstream: file.download_url,
		mime: info.mime_type || 'audio/mpeg',
		codec: info.mime_type === 'audio/ogg' ? 'Vorbis' : info.mime_type === 'audio/flac' ? 'FLAC' : 'MP3',
		bytes: Number(file.file_rawsize) || parseSize(file.file_filesize),
		via: 'proxy',
		license: cleanText(upload.license_name, 80) || 'Creative Commons',
		licenseUrl: upload.license_url || '',
		provider: 'ccmixter',
		providerLabel: 'ccMixter',
		sourceUrl: upload.file_page_url || '',
		artwork: '',
		explicit: Boolean(upload.upload_extra && upload.upload_extra.nsfw),
		tags,
		kind: 'song'
	});
}

/** @returns {Promise<{tracks: object[]}>} */
export async function searchCcmixter(query, { limit = 10, signal, commercialOnly = true } = {}) {
	const params = new URLSearchParams({ search: query, limit: String(limit), f: 'json', sort: 'rank', ord: 'DESC' });
	if (commercialOnly) params.set('lic', 'by'); // CC BY only: free to reuse, with credit
	const data = await getJson(proxyUrl(`${API}?${params}`, 'json'), { signal, timeout: 13000 });
	const uploads = Array.isArray(data) ? data : [];
	return { tracks: uploads.map(ccmixterToTrack).filter(Boolean) };
}
