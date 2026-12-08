// AURA-TIDES · QR encoder (byte mode, error-correction level M, versions 1-20)
// Written from the ISO/IEC 18004 specification: no external library.

const EC_LEVEL_BITS = 0b00; // level M
const VERSION_CAPACITY = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666];
const EC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 15];
const ALIGN = [
	[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
	[6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
	[6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90]
];

// ---------------------------------------------------------------- GF(256) + Reed-Solomon
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
	let x = 1;
	for (let i = 0; i < 255; i++) {
		EXP[i] = x;
		LOG[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
	for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
	return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGenerator(degree) {
	let poly = [1];
	for (let i = 0; i < degree; i++) {
		const next = new Array(poly.length + 1).fill(0);
		for (let j = 0; j < poly.length; j++) {
			next[j] ^= poly[j];
			next[j + 1] ^= gfMul(poly[j], EXP[i]);
		}
		poly = next;
	}
	return poly;
}

export function reedSolomon(data, ecCount) {
	const gen = rsGenerator(ecCount);
	const rem = new Uint8Array(ecCount);
	for (const byte of data) {
		const factor = byte ^ rem[0];
		rem.copyWithin(0, 1);
		rem[ecCount - 1] = 0;
		for (let i = 0; i < ecCount; i++) rem[i] ^= gfMul(gen[i + 1], factor);
	}
	return rem;
}

// ---------------------------------------------------------------- bit stream
class BitBuffer {
	constructor() {
		this.bits = [];
	}
	push(value, length) {
		for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
	}
	toBytes() {
		const out = new Uint8Array(Math.ceil(this.bits.length / 8));
		for (let i = 0; i < this.bits.length; i++) if (this.bits[i]) out[i >>> 3] |= 0x80 >>> (i & 7);
		return out;
	}
}

function encodeData(bytes, version, dataCodewords) {
	const buffer = new BitBuffer();
	buffer.push(0b0100, 4);
	buffer.push(bytes.length, version < 10 ? 8 : 16);
	for (const b of bytes) buffer.push(b, 8);
	const capacityBits = dataCodewords * 8;
	const terminator = Math.min(4, capacityBits - buffer.bits.length);
	buffer.push(0, terminator);
	while (buffer.bits.length % 8 !== 0) buffer.bits.push(0);
	const out = Array.from(buffer.toBytes());
	const pads = [0xec, 0x11];
	for (let i = 0; out.length < dataCodewords; i++) out.push(pads[i % 2]);
	return out;
}

/** Total codewords of a version = free modules (everything not reserved by a function pattern) / 8. */
function totalCodewords(matrix) {
	let reserved = 0;
	for (const row of matrix.reserved) for (const cell of row) if (cell) reserved += 1;
	return Math.floor((matrix.size * matrix.size - reserved) / 8);
}

function interleave(data, version) {
	const blocks = BLOCKS[version];
	const ecCount = EC_PER_BLOCK[version];
	const total = data.length;
	const short = Math.floor(total / blocks);
	const longCount = total % blocks;
	const dataBlocks = [];
	const ecBlocks = [];
	let offset = 0;
	for (let i = 0; i < blocks; i++) {
		const len = short + (i >= blocks - longCount ? 1 : 0);
		const block = data.slice(offset, offset + len);
		offset += len;
		dataBlocks.push(block);
		ecBlocks.push(reedSolomon(block, ecCount));
	}
	const out = [];
	for (let i = 0; i < short + 1; i++) {
		for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
	}
	for (let i = 0; i < ecCount; i++) for (const block of ecBlocks) out.push(block[i]);
	return out;
}

// ---------------------------------------------------------------- matrix
function bchFormat(data) {
	let rem = data;
	for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
	return ((data << 10) | rem) ^ 0x5412;
}

function bchVersion(version) {
	let rem = version;
	for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
	return (version << 12) | rem;
}

function buildFunctionPatterns(version) {
	const size = version * 4 + 17;
	const modules = Array.from({ length: size }, () => new Array(size).fill(false));
	const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
	const set = (r, c, dark) => {
		if (r < 0 || c < 0 || r >= size || c >= size) return;
		modules[r][c] = dark;
		reserved[r][c] = true;
	};
	const finder = (row, col) => {
		for (let r = -1; r <= 7; r++) {
			for (let c = -1; c <= 7; c++) {
				const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
				const ring = r === 0 || r === 6 || c === 0 || c === 6;
				const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
				set(row + r, col + c, inOuter && (ring || core));
			}
		}
	};
	finder(0, 0);
	finder(0, size - 7);
	finder(size - 7, 0);
	for (let i = 8; i < size - 8; i++) {
		set(6, i, i % 2 === 0);
		set(i, 6, i % 2 === 0);
	}
	const centers = ALIGN[version];
	for (const r of centers) {
		for (const c of centers) {
			const overlapsFinder = (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8);
			if (overlapsFinder) continue;
			for (let dr = -2; dr <= 2; dr++) {
				for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
			}
		}
	}
	// format information areas + dark module
	for (let i = 0; i <= 8; i++) {
		if (i !== 6) {
			reserved[8][i] = true;
			reserved[i][8] = true;
		}
	}
	for (let i = 0; i < 8; i++) {
		reserved[8][size - 1 - i] = true;
		reserved[size - 1 - i][8] = true;
	}
	set(size - 8, 8, true);
	if (version >= 7) {
		const bits = bchVersion(version);
		for (let i = 0; i < 18; i++) {
			const dark = ((bits >>> i) & 1) === 1;
			const a = size - 11 + (i % 3);
			const b = Math.floor(i / 3);
			set(a, b, dark);
			set(b, a, dark);
		}
	}
	return { size, modules, reserved };
}

function placeData(matrix, codewords) {
	const { size, modules, reserved } = matrix;
	let bit = 0;
	const totalBits = codewords.length * 8;
	let upward = true;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let v = 0; v < size; v++) {
			const row = upward ? size - 1 - v : v;
			for (let j = 0; j < 2; j++) {
				const col = right - j;
				if (reserved[row][col]) continue;
				let dark = false;
				if (bit < totalBits) {
					dark = ((codewords[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1;
					bit += 1;
				}
				modules[row][col] = dark;
			}
		}
		upward = !upward;
	}
}

function writeFormat(modules, size, mask) {
	const bits = bchFormat((EC_LEVEL_BITS << 3) | mask);
	const get = (i) => ((bits >>> i) & 1) === 1;
	for (let i = 0; i < 15; i++) {
		const bit = get(i);
		// copy 1: bits 0-7 up column 8 beside the top-left finder, bits 8-14 left along row 8
		if (i < 6) modules[i][8] = bit;
		else if (i < 8) modules[i + 1][8] = bit;
		else modules[size - 15 + i][8] = bit;
		// copy 2: bits 0-7 right along row 8, bits 8-14 down column 8
		if (i < 8) modules[8][size - i - 1] = bit;
		else if (i === 8) modules[8][7] = bit;
		else modules[8][14 - i] = bit;
	}
	modules[size - 8][8] = true;
}

const MASKS = [
	(r, c) => (r + c) % 2 === 0,
	(r) => r % 2 === 0,
	(r, c) => c % 3 === 0,
	(r, c) => (r + c) % 3 === 0,
	(r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
	(r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
	(r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
	(r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

function penalty(modules, size) {
	let score = 0;
	for (let r = 0; r < size; r++) {
		let run = 1;
		for (let c = 1; c < size; c++) {
			if (modules[r][c] === modules[r][c - 1]) {
				run += 1;
				if (run === 5) score += 3;
				else if (run > 5) score += 1;
			} else run = 1;
		}
	}
	for (let c = 0; c < size; c++) {
		let run = 1;
		for (let r = 1; r < size; r++) {
			if (modules[r][c] === modules[r - 1][c]) {
				run += 1;
				if (run === 5) score += 3;
				else if (run > 5) score += 1;
			} else run = 1;
		}
	}
	for (let r = 0; r < size - 1; r++) {
		for (let c = 0; c < size - 1; c++) {
			const v = modules[r][c];
			if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3;
		}
	}
	const pattern = [true, false, true, true, true, false, true, false, false, false, false];
	const matches = (get, i) => {
		for (let k = 0; k < 11; k++) if (get(i + k) !== pattern[k]) return false;
		return true;
	};
	for (let r = 0; r < size; r++) {
		for (let c = 0; c <= size - 11; c++) {
			if (matches((i) => modules[r][i], c)) score += 40;
			if (matches((i) => modules[i][r], c)) score += 40;
		}
	}
	let dark = 0;
	for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (modules[r][c]) dark += 1;
	const percent = (dark * 100) / (size * size);
	score += Math.floor(Math.abs(percent - 50) / 5) * 10;
	return score;
}

/** Smallest version that holds `byteLength` bytes at level M. */
export function pickVersion(byteLength) {
	for (let v = 1; v <= 20; v++) if (byteLength <= VERSION_CAPACITY[v]) return v;
	throw new Error(`Too long for a QR code (${byteLength} bytes, max ${VERSION_CAPACITY[20]})`);
}

/**
 * Encode text (UTF-8, byte mode) as a QR matrix.
 * @returns {{ size: number, modules: boolean[][], version: number, mask: number }}
 */
export function encodeQr(text, options = {}) {
	const bytes = new TextEncoder().encode(String(text));
	const version = pickVersion(bytes.length);
	const matrix = buildFunctionPatterns(version);
	const total = totalCodewords(matrix);
	const codewords = interleave(encodeData(bytes, version, total - EC_PER_BLOCK[version] * BLOCKS[version]), version);
	placeData(matrix, codewords);
	let best = null;
	const masks = options.mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [options.mask];
	for (const mask of masks) {
		const candidate = matrix.modules.map((row, r) => row.map((dark, c) => (matrix.reserved[r][c] ? dark : dark !== MASKS[mask](r, c))));
		writeFormat(candidate, matrix.size, mask);
		const score = penalty(candidate, matrix.size);
		if (!best || score < best.score) best = { score, mask, modules: candidate };
	}
	return { size: matrix.size, modules: best.modules, version, mask: best.mask };
}

/** `qrToSvg(encodeQr(text))`, or '' when the text does not fit in a symbol (never throws). */
export function qrSvg(text, module = 6, dark = '#0b0d14', light = '#ffffff') {
	try {
		return qrToSvg(encodeQr(text), module, dark, light);
	} catch {
		return '';
	}
}

/** Render a QR matrix as an SVG path string (one path, `module` px per module, 4-module quiet zone). */
export function qrToSvg(qr, module = 6, dark = '#0b0d14', light = '#ffffff') {
	const quiet = 4;
	const dim = (qr.size + quiet * 2) * module;
	let d = '';
	for (let r = 0; r < qr.size; r++) {
		for (let c = 0; c < qr.size; c++) {
			if (qr.modules[r][c]) d += `M${(c + quiet) * module} ${(r + quiet) * module}h${module}v${module}h-${module}z`;
		}
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" role="img" aria-label="QR code"><rect width="${dim}" height="${dim}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}

/** Render a QR matrix to an RGBA buffer (for canvas / decoding in tests). */
export function qrToRgba(qr, scale = 4, quiet = 4) {
	const dim = (qr.size + quiet * 2) * scale;
	const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
	for (let r = 0; r < qr.size; r++) {
		for (let c = 0; c < qr.size; c++) {
			if (!qr.modules[r][c]) continue;
			for (let y = 0; y < scale; y++) {
				for (let x = 0; x < scale; x++) {
					const i = (((r + quiet) * scale + y) * dim + (c + quiet) * scale + x) * 4;
					data[i] = 11;
					data[i + 1] = 13;
					data[i + 2] = 20;
				}
			}
		}
	}
	return { data, width: dim, height: dim };
}

/**
 * Read the codewords back out of a symbol (unmask + de-interleave).  Used by the tests to
 * prove that placement, masking and interleaving agree with the encoder's bit stream.
 */
export function readCodewords(qr) {
	const { size, modules, mask, version } = qr;
	const matrix = buildFunctionPatterns(version);
	const fn = MASKS[mask];
	const bits = [];
	let upward = true;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let v = 0; v < size; v++) {
			const row = upward ? size - 1 - v : v;
			for (let j = 0; j < 2; j++) {
				const col = right - j;
				if (matrix.reserved[row][col]) continue;
				bits.push(modules[row][col] !== fn(row, col) ? 1 : 0);
			}
		}
		upward = !upward;
	}
	const all = [];
	for (let i = 0; i + 7 < bits.length; i += 8) {
		let byte = 0;
		for (let k = 0; k < 8; k++) byte = (byte << 1) | bits[i + k];
		all.push(byte);
	}
	const blocks = BLOCKS[version];
	const ecCount = EC_PER_BLOCK[version];
	const dataCount = all.length - ecCount * blocks;
	const short = Math.floor(dataCount / blocks);
	const longCount = dataCount % blocks;
	const dataBlocks = [];
	let offset = 0;
	for (let i = 0; i < blocks; i++) {
		const len = short + (i >= blocks - longCount ? 1 : 0);
		dataBlocks.push(new Array(len).fill(0));
	}
	for (let i = 0; i <= short; i++) {
		for (let b = 0; b < blocks; b++) if (i < dataBlocks[b].length) dataBlocks[b][i] = all[offset++];
	}
	const data = dataBlocks.flat();
	const ec = [];
	for (let i = 0; i < ecCount; i++) for (let b = 0; b < blocks; b++) ec.push(all[offset++]);
	return { data, ec, all };
}
