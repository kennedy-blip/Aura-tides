// AURA-TIDES · LRC parser (line + per-word timings) and karaoke helpers

const LINE_RE = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$/;
const WORD_RE = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)/g;

function toSeconds(min, sec, frac) {
	let f = 0;
	if (frac !== undefined) f = Number(`0.${frac}`);
	return Number(min) * 60 + Number(sec) + f;
}

/** Parse an LRC document into { meta, lines: [{ time, text, words: [{ time, text }] }] }. */
export function parseLrc(text) {
	const meta = {};
	const lines = [];
	for (const raw of String(text || '').split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		const tag = /^\[([a-zA-Z]+):(.*)\]$/.exec(line);
		if (tag && !/^\d+$/.test(tag[1])) {
			meta[tag[1].toLowerCase()] = tag[2].trim();
			continue;
		}
		const m = LINE_RE.exec(line);
		if (!m) continue;
		const time = toSeconds(m[1], m[2], m[3]);
		const body = m[4];
		const words = [];
		let w;
		WORD_RE.lastIndex = 0;
		while ((w = WORD_RE.exec(body)) !== null) {
			const text2 = w[4].trim();
			if (text2) words.push({ time: toSeconds(w[1], w[2], w[3]), text: text2 });
		}
		const plain = words.length ? words.map((x) => x.text).join(' ') : body.replace(WORD_RE, '').trim();
		if (plain) lines.push({ time, text: plain, words });
	}
	lines.sort((a, b) => a.time - b.time);
	for (let i = 0; i < lines.length; i++) {
		const next = lines[i + 1];
		lines[i].end = next ? next.time : lines[i].time + 4.0;
		for (let k = 0; k < lines[i].words.length; k++) {
			lines[i].words[k].end = k + 1 < lines[i].words.length ? lines[i].words[k + 1].time : lines[i].end;
		}
	}
	return { meta, lines };
}

/** Index of the line that is active at `position` (-1 before the first line). */
export function activeLine(lines, position) {
	let lo = 0;
	let hi = lines.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (lines[mid].time <= position) {
			found = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return found;
}

/** 0..1 progress of a word at `position`. */
export function wordProgress(word, position) {
	if (position <= word.time) return 0;
	if (position >= word.end) return 1;
	return (position - word.time) / Math.max(0.05, word.end - word.time);
}

/** 0..1 progress of a line at `position`. */
export function lineProgress(line, position) {
	if (position <= line.time) return 0;
	if (position >= line.end) return 1;
	return (position - line.time) / Math.max(0.05, line.end - line.time);
}
