import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeShare, decodeShare, crc32, SHARE_SCHEME } from '../../src/lib/engines/shareCode.js';
import { parseLrc, activeLine, wordProgress, lineProgress } from '../../src/lib/engines/lrc.js';

test('crc32 matches the IEEE check value', () => {
	assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
	assert.equal(crc32(new Uint8Array(0)), 0);
});

test('share code round-trips', () => {
	const code = encodeShare({ kind: 'playlist', title: 'Night Drive ✓', ids: ['t03', 't07', 't17'], description: 'from the queue' });
	assert.ok(code.startsWith(SHARE_SCHEME));
	const back = decodeShare(code);
	assert.deepEqual(back, { kind: 'playlist', title: 'Night Drive ✓', ids: ['t03', 't07', 't17'], description: 'from the queue' });
	// URI schemes are case-insensitive; the base64url payload is not
	assert.equal(decodeShare(code.replace('AURA-PLAYLIST://', 'aura-playlist://')).ids.length, 3);
	assert.throws(() => decodeShare(code.toUpperCase()), /Checksum mismatch|Unsupported|Malformed/);
});

test('share code rejects tampering and foreign input', () => {
	const code = encodeShare({ title: 'x', ids: ['t01'] });
	const body = code.slice(SHARE_SCHEME.length);
	const tampered = SHARE_SCHEME + (body[0] === 'e' ? 'f' : 'e') + body.slice(1);
	assert.throws(() => decodeShare(tampered), /Checksum mismatch/);
	assert.throws(() => decodeShare('https://example.com'), /Not an AURA-PLAYLIST/);
	assert.throws(() => decodeShare(`${SHARE_SCHEME}abcd`), /Missing checksum/);
	assert.throws(() => decodeShare(`${SHARE_SCHEME}${btoa('{"v":2,"ids":[]}')}.${crc32(new TextEncoder().encode('{"v":2,"ids":[]}')).toString(16).padStart(8, '0')}`), /Unsupported share version/);
});

const LRC = `[ti:Undertow Drive]\n[ar:Mira Voss]\n\n[00:08.89]<00:08.89>Undertow <00:09.72>driving\n[00:13.33]<00:13.33>Neon <00:13.89>undertow\n[01:05.00]plain line`;

test('LRC parser keeps line and word timings', () => {
	const { meta, lines } = parseLrc(LRC);
	assert.equal(meta.ti, 'Undertow Drive');
	assert.equal(lines.length, 3);
	assert.deepEqual(lines[0].words.map((w) => w.text), ['Undertow', 'driving']);
	assert.equal(lines[0].words[1].time, 9.72);
	assert.equal(lines[0].end, 13.33);
	assert.equal(lines[1].words[1].end, lines[1].end);
	assert.equal(lines[2].text, 'plain line');
	assert.deepEqual(lines[2].words, []);
});

test('karaoke helpers', () => {
	const { lines } = parseLrc(LRC);
	assert.equal(activeLine(lines, 0), -1);
	assert.equal(activeLine(lines, 9.0), 0);
	assert.equal(activeLine(lines, 13.33), 1);
	assert.equal(activeLine(lines, 200), 2);
	assert.equal(wordProgress(lines[0].words[0], 8.5), 0);
	assert.ok(Math.abs(wordProgress(lines[0].words[0], 9.305) - 0.5) < 1e-9);
	assert.equal(wordProgress(lines[0].words[0], 20), 1);
	assert.ok(Math.abs(lineProgress(lines[0], 11.11) - 0.5) < 1e-9);
});
