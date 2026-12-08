// AURA-TIDES · AURA-PLAYLIST://v1 share codes
//   AURA-PLAYLIST://v1/<base64url(utf8 JSON)>.<crc32 of the JSON bytes, 8 hex digits>
// JSON payload: { v: 1, k: 'playlist' | 'album' | 'track' | 'queue', t: title, ids: [...], d?: description }

export const SHARE_SCHEME = 'AURA-PLAYLIST://v1/';

const TABLE = (() => {
	const t = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[i] = c >>> 0;
	}
	return t;
})();

/** CRC-32 (IEEE 802.3) of a byte array, as an unsigned 32-bit integer. */
export function crc32(bytes) {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function toBase64Url(bytes) {
	let bin = '';
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	const b64 = typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64');
	return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
	const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
	const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/** Build a share code for a collection of track ids. */
export function encodeShare({ kind = 'playlist', title = '', ids = [], description = '' }) {
	const payload = { v: 1, k: kind, t: String(title).slice(0, 120), ids: [...ids] };
	if (description) payload.d = String(description).slice(0, 240);
	const bytes = new TextEncoder().encode(JSON.stringify(payload));
	const sum = crc32(bytes).toString(16).padStart(8, '0');
	return `${SHARE_SCHEME}${toBase64Url(bytes)}.${sum}`;
}

/** Parse and verify a share code.  Throws an Error with a readable message when invalid. */
export function decodeShare(code) {
	const text = String(code || '').trim();
	if (text.slice(0, SHARE_SCHEME.length).toLowerCase() !== SHARE_SCHEME.toLowerCase()) throw new Error('Not an AURA-PLAYLIST://v1 code');
	const body = text.slice(SHARE_SCHEME.length);
	const dot = body.lastIndexOf('.');
	if (dot < 1) throw new Error('Missing checksum');
	const bytes = fromBase64Url(body.slice(0, dot));
	const expected = body.slice(dot + 1).toLowerCase();
	if (crc32(bytes).toString(16).padStart(8, '0') !== expected) throw new Error('Checksum mismatch');
	let payload;
	try {
		payload = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new Error('Malformed payload');
	}
	if (!payload || payload.v !== 1 || !Array.isArray(payload.ids)) throw new Error('Unsupported share version');
	return { kind: payload.k || 'playlist', title: String(payload.t || ''), ids: payload.ids.map(String), description: payload.d ? String(payload.d) : '' };
}
