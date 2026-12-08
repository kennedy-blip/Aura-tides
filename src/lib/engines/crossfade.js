// AURA-TIDES · crossfade / gapless transition planning  (pure ES2024, no DOM)
//
// Equal-power crossfade between two AudioBufferSourceNodes:
//   outgoing  g1(θ) = cos θ      incoming  g2(θ) = sin θ      θ = (π / 2) · progress
// so the midpoint is g1 = g2 = √½ ≈ 0.7071 and the summed power stays constant.
//
// The engine schedules the incoming source with sample-accurate start(when, offset):
//   gapless  → start at the exact context time the outgoing buffer ends (fade = 0)
//   crossfade → start `fadeSeconds` before that, on a beat of the outgoing track when the
//               beat grid is known, with the incoming track's first beat on the same instant.

import { clamp01 } from './beatDetect.js';

export const CURVE_POINTS = 257;
export const MIN_FADE = 0.25;
export const MAX_FADE = 12.0;
export const SKIP_FADE = 0.18;
export const SCHEDULE_LEAD = 0.03; // seconds between "now" and the earliest schedulable start
export const PLAY_LEAD = 0.012; // lead used when a track is started by the listener

export const CROSSFADE_MODES = ['gapless', 'auto', 'fixed'];
export const DEFAULT_CROSSFADE = { mode: 'auto', seconds: 4, beatAlign: true };

/** Equal-power gains at a normalised fade progress (0 → 1). */
export function equalPowerGains(progress) {
	const theta = (Math.PI / 2) * clamp01(progress);
	return [Math.cos(theta), Math.sin(theta)];
}

/** Sampled fade curves for AudioParam.setValueCurveAtTime. */
export function crossfadeCurves(points = CURVE_POINTS) {
	const outgoing = new Float32Array(points);
	const incoming = new Float32Array(points);
	for (let i = 0; i < points; i++) {
		const [g1, g2] = equalPowerGains(i / (points - 1));
		outgoing[i] = g1;
		incoming[i] = g2;
	}
	outgoing[0] = 1.0;
	outgoing[points - 1] = 0.0;
	incoming[0] = 0.0;
	incoming[points - 1] = 1.0;
	return { outgoing, incoming };
}

/** One bar of the outgoing track, clamped to a musical 2–6 s — the AURA-DJ default. */
export function autoFadeSeconds(bpm) {
	if (!(bpm > 0)) return 4.0;
	const bar = (240.0 / bpm);
	return bar < 2.0 ? 2.0 : bar > 6.0 ? 6.0 : bar;
}

/** Last beat of the grid (firstBeat + k · period) at or before `t`. */
export function lastBeatAtOrBefore(t, firstBeat, bpm) {
	if (!(bpm > 0)) return t;
	const period = 60.0 / bpm;
	const k = Math.floor((t - firstBeat) / period);
	return firstBeat + k * period;
}

/**
 * Plan the hand-over from the playing track to the next one.
 *
 * @param {object} o
 * @param {number} o.now           context time of "now" (s)
 * @param {number} o.position      playback position of the outgoing track at `now` (s)
 * @param {number} o.duration      outgoing buffer duration (s)
 * @param {number} [o.endTime]     context time at which the outgoing buffer ends (defaults to
 *                                 now + duration - position; pass startTime + duration to keep
 *                                 the hand-over sample-exact)
 * @param {number} [o.bpm]         outgoing tempo (0 = unknown)
 * @param {number} [o.firstBeat]   first beat of the outgoing track (s)
 * @param {number} [o.nextDuration]
 * @param {number} [o.nextBpm]
 * @param {number} [o.nextFirstBeat]
 * @param {string} [o.mode]        'gapless' | 'auto' | 'fixed'
 * @param {number} [o.seconds]     user crossfade length for 'fixed'
 * @param {boolean} [o.beatAlign]
 * @param {boolean} [o.force]      user skip: start as soon as possible with a short fade
 * @param {number} [o.nextOffset]  resume position inside the incoming track (default 0)
 */
export function planTransition(o) {
	const now = o.now;
	const lead = SCHEDULE_LEAD;
	const earliest = now + lead;
	const endTime = Number.isFinite(o.endTime) ? o.endTime : now + Math.max(0.0, o.duration - o.position);
	const mode = o.mode || DEFAULT_CROSSFADE.mode;
	const beatAlign = o.beatAlign !== false;
	const bpm = o.bpm > 0 ? o.bpm : 0;
	const firstBeat = Number.isFinite(o.firstBeat) ? o.firstBeat : 0.0;
	const nextFirstBeat = Number.isFinite(o.nextFirstBeat) ? o.nextFirstBeat : 0.0;
	const baseOffset = Math.max(0.0, o.nextOffset || 0.0);

	if (o.force) {
		const fade = Math.min(SKIP_FADE, Math.max(0.0, endTime - earliest));
		return {
			reason: 'skip',
			startAt: earliest,
			fadeSeconds: fade,
			endAt: earliest + fade,
			offset: baseOffset,
			beatAligned: false,
			late: false
		};
	}

	if (mode === 'gapless' || (mode === 'fixed' && !(o.seconds > 0))) {
		// Sample-continuous: the next source starts exactly where this buffer ends.
		const startAt = endTime >= earliest ? endTime : earliest;
		return {
			reason: 'gapless',
			startAt,
			fadeSeconds: 0.0,
			endAt: startAt,
			offset: baseOffset,
			beatAligned: false,
			late: startAt > endTime
		};
	}

	let wanted = mode === 'fixed' ? Math.min(MAX_FADE, Math.max(MIN_FADE, o.seconds || 4.0)) : autoFadeSeconds(bpm);
	let late = false;
	if (endTime - wanted < earliest) {
		// Not enough track left for the full fade: shorten it, or cut if nothing is left.
		const room = endTime - earliest;
		if (room >= MIN_FADE) {
			wanted = room;
		} else {
			late = true;
			const fade = Math.min(SKIP_FADE, Math.max(0.0, room));
			return {
				reason: 'late',
				startAt: earliest,
				fadeSeconds: fade,
				endAt: earliest + fade,
				offset: baseOffset,
				beatAligned: false,
				late: true
			};
		}
	}
	let startAt = endTime - wanted;
	let beatAligned = false;
	if (beatAlign && bpm > 0) {
		const period = 60.0 / bpm;
		let beat = lastBeatAtOrBefore(startAt + 1e-6, firstBeat, bpm);
		// Keep at least MIN_FADE of overlap: step one beat earlier when the tail is too short.
		if (endTime - beat < MIN_FADE) beat -= period;
		if (beat >= earliest && endTime - beat <= MAX_FADE) {
			startAt = beat;
			beatAligned = true;
		}
	}
	const fadeSeconds = Math.max(0.0, endTime - startAt);
	// Beat-match the incoming track: its first beat lands on the outgoing beat.
	let offset = baseOffset;
	if (beatAligned && baseOffset === 0.0 && nextFirstBeat > 0.0 && nextFirstBeat <= 2.0) {
		offset = nextFirstBeat;
		if (o.nextDuration > 0 && offset > Math.max(0.0, o.nextDuration - fadeSeconds - 1.0)) offset = 0.0;
	}
	return {
		reason: beatAligned ? 'beat-aligned' : mode,
		startAt,
		fadeSeconds,
		endAt: startAt + fadeSeconds,
		offset,
		beatAligned,
		late
	};
}
