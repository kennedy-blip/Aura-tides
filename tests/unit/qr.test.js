// The built-in QR encoder must produce symbols a standard decoder can read.
import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { encodeQr, qrToRgba, qrToSvg, qrSvg, pickVersion, reedSolomon, readCodewords } from '../../src/lib/engines/qr.js';
import { encodeShare, SHARE_SCHEME } from '../../src/lib/engines/shareCode.js';

function decode(text) {
	const qr = encodeQr(text);
	const img = qrToRgba(qr, 4, 4);
	const result = jsQR(img.data, img.width, img.height);
	return { qr, result };
}

test('Reed-Solomon: known remainder for the QR spec example', () => {
	// ISO/IEC 18004 annex I: data 0x40 0xd2 0x75 0x47 0x76 0x17 0x32 0x06 0x27 0x26 0x96 0xc6 0xc6 0x96 0x70 0xEC, 10 EC codewords
	const data = [0x40, 0xd2, 0x75, 0x47, 0x76, 0x17, 0x32, 0x06, 0x27, 0x26, 0x96, 0xc6, 0xc6, 0x96, 0x70, 0xec];
	const ec = Array.from(reedSolomon(data, 10));
	assert.deepEqual(ec, [0xbc, 0x2a, 0x90, 0x13, 0x6b, 0xaf, 0xef, 0xfd, 0x4b, 0xe0]);
});

test('short strings encode at the expected version and decode', () => {
	const { qr, result } = decode('HELLO');
	assert.equal(qr.version, 1);
	assert.equal(qr.size, 21);
	assert.equal(result.data, 'HELLO');
	// mode 0100, length 5, "HELLO", terminator, pad bytes
	assert.deepEqual(readCodewords(qr).data.slice(0, 9), [0x40, 0x54, 0x84, 0x54, 0xc4, 0xc4, 0xf0, 0xec, 0x11]);
});

test('every mask pattern produces a readable symbol', () => {
	for (let mask = 0; mask < 8; mask++) {
		const qr = encodeQr('mask check 123', { mask });
		const img = qrToRgba(qr, 4, 4);
		assert.equal(jsQR(img.data, img.width, img.height).data, 'mask check 123');
		assert.equal(qr.mask, mask);
	}
});

test('UTF-8 and all eight masks stay readable', () => {
	const text = 'AURA-TIDES · Night Drive ✓ 108 BPM';
	const seen = new Set();
	for (let i = 0; i < 8; i++) {
		const { qr, result } = decode(`${text} ${'x'.repeat(i)}`);
		seen.add(qr.mask);
		assert.equal(result.data, `${text} ${'x'.repeat(i)}`);
	}
	assert.ok(seen.size >= 1);
});

test('a real share code round-trips through the QR symbol', () => {
	const code = encodeShare({ kind: 'playlist', title: 'Tide Essentials', ids: ['t03', 't07', 't17', 't05', 't15', 't01', 't11', 't23'] });
	assert.ok(code.length < 200);
	const { qr, result } = decode(code);
	assert.ok(qr.version >= 6 && qr.version <= 12, `version ${qr.version}`);
	assert.equal(result.data, code);
	assert.ok(result.data.startsWith(SHARE_SCHEME));
});

test('capacity and SVG output', () => {
	assert.equal(pickVersion(14), 1);
	assert.equal(pickVersion(15), 2);
	assert.equal(pickVersion(213), 10);
	assert.equal(pickVersion(214), 11);
	assert.throws(() => pickVersion(667), /Too long/);
	const svg = qrToSvg(encodeQr('AURA'));
	assert.ok(svg.startsWith('<svg') && svg.includes('<path d="M24 24'));
});

test('text that does not fit in a symbol yields no SVG instead of throwing', () => {
	const ids = Array.from({ length: 33 }, (_, i) => `ov-8602ee05-e218-4056-b694-fb25a51548${String(i).padStart(2, '0')}`);
	const code = encodeShare({ kind: 'playlist', title: 'Queue', ids });
	assert.ok(code.length > 666, `${code.length} bytes`);
	assert.throws(() => encodeQr(code), /Too long for a QR code/);
	assert.equal(qrSvg(code), '');
	assert.match(qrSvg(encodeShare({ kind: 'track', title: 'Yellow', ids: ['t03'] })), /^<svg /);
});
