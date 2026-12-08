// Phase 1 acceptance: crossfade curve, EQ response, loudness gain, gapless continuity,
// scheduling with two alternating sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { equalPowerGains, crossfadeCurves, autoFadeSeconds, planTransition, lastBeatAtOrBefore } from '../../src/lib/engines/crossfade.js';
import { EQ_FREQUENCIES, EQ_PRESETS, normalizeEq, eqGainDb, eqSelfCheck, softClip, softClipCurve } from '../../src/lib/engines/equalizer.js';
import { loudnessGainDb, loudnessGain } from '../../src/lib/engines/loudness.js';
import { AudioEngine } from '../../src/lib/engines/audioEngine.js';
import { FakeAudioContext, FakeBuffer } from './helpers/fake-audio.js';

const track = (id, bpm = 120, firstBeat = 0.5) => ({ id, title: id, bpm, firstBeat });

function makeEngine(t) {
	const ctx = new FakeAudioContext();
	let clock = 1000;
	const engine = new AudioEngine({ createContext: () => ctx, clock: () => clock });
	t?.after(() => engine.dispose());
	return { engine, ctx, tick: (ms = 5) => (clock += ms) };
}

test('equal-power crossfade: midpoint gains are both sqrt(1/2)', () => {
	const [g1, g2] = equalPowerGains(0.5);
	assert.ok(Math.abs(g1 - 0.7071067811865476) < 1e-12);
	assert.ok(Math.abs(g2 - 0.7071067811865476) < 1e-12);
	const { outgoing, incoming } = crossfadeCurves();
	assert.equal(outgoing[0], 1);
	assert.equal(incoming[0], 0);
	assert.equal(outgoing[outgoing.length - 1], 0);
	assert.equal(incoming[incoming.length - 1], 1);
	const mid = (outgoing.length - 1) / 2;
	assert.ok(Math.abs(outgoing[mid] - 0.7071) < 0.001);
	assert.ok(Math.abs(incoming[mid] - 0.7071) < 0.001);
	// constant power through the whole fade
	for (let i = 0; i < outgoing.length; i++) {
		assert.ok(Math.abs(outgoing[i] ** 2 + incoming[i] ** 2 - 1) < 1e-6);
	}
});

test('AURA-DJ auto fade length is one bar, clamped to 2-6 s', () => {
	assert.equal(autoFadeSeconds(120), 2);
	assert.equal(autoFadeSeconds(100), 2.4);
	assert.equal(autoFadeSeconds(174), 2);
	assert.equal(autoFadeSeconds(60), 4);
	assert.equal(autoFadeSeconds(0), 4);
	assert.equal(autoFadeSeconds(40), 6);
});

test('EQ: +6 dB @ 1 kHz, Q = 1 measures +6.0 dB at 1 kHz and ~0 dB at 31 Hz / 16 kHz', () => {
	const r = eqSelfCheck(48000);
	assert.ok(Math.abs(r.at1k - 6.0) <= 0.3, `1 kHz ${r.at1k}`);
	assert.ok(Math.abs(r.at31) <= 0.3, `31 Hz ${r.at31}`);
	assert.ok(Math.abs(r.at16k) <= 0.3, `16 kHz ${r.at16k}`);
	assert.equal(r.pass, true);
	// the neighbouring bands of a 1 kHz boost stay close to flat
	const eq = { enabled: true, preampDb: 0, q: 1, bands: EQ_FREQUENCIES.map((f) => (f === 1000 ? 6 : 0)) };
	assert.ok(Math.abs(eqGainDb(eq, 62, 48000)) < 0.5);
});

test('EQ: presets are 10 bands within +-12 dB and normalisation clamps input', () => {
	for (const [name, bands] of Object.entries(EQ_PRESETS)) {
		assert.equal(bands.length, 10, name);
		for (const b of bands) assert.ok(Math.abs(b) <= 12, name);
	}
	const eq = normalizeEq({ bands: [99, -99], q: 99, preampDb: -99, enabled: false });
	assert.deepEqual(eq.bands, [12, -12, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.equal(eq.q, 8);
	assert.equal(eq.preampDb, -12);
	assert.equal(eq.enabled, false);
	assert.equal(eqGainDb({ enabled: false, bands: EQ_PRESETS.electronic }, 1000), 0);
	// flat preset is transparent
	assert.ok(Math.abs(eqGainDb({ enabled: true, preampDb: 0, q: 1, bands: EQ_PRESETS.flat }, 997, 44100)) < 1e-9);
});

test('EQ: every band is a peaking biquad with linear Q and dB gain', (t) => {
	const { engine } = makeEngine(t);
	engine.unlock();
	engine.setEq({ bands: EQ_PRESETS.flat, q: 2.0, enabled: true });
	const q = engine._graph.filters[5].Q;
	assert.ok(Math.abs(q.valueAt(1) - 2) < 1e-9, `Q ${q.valueAt(1)}`);
	assert.equal(engine._graph.filters[0].type, 'peaking');
	assert.equal(engine._graph.filters[0].frequency.value, 31);
	assert.equal(engine._graph.filters[9].frequency.value, 16000);
	engine.setEq({ bands: EQ_PRESETS.flat, q: 1.0, enabled: true });
	assert.ok(Math.abs(q.valueAt(2) - 1) < 1e-9);
	engine.setEq({ bands: EQ_PRESETS.flat.map((_, i) => (i === 5 ? 6 : 0)), q: 1.0, enabled: true });
	assert.ok(Math.abs(engine._graph.filters[5].gain.valueAt(3) - 6) < 1e-9);
	assert.equal(engine._graph.filters.length, 10);
});

test('limiter: transparent below the knee, never exceeds the ceiling', () => {
	assert.equal(softClip(0.25), 0.25);
	assert.ok(softClip(0.9) < 0.98 && softClip(0.9) > 0.6);
	assert.ok(softClip(8) <= 0.98);
	assert.equal(softClip(-0.9), -softClip(0.9));
	const curve = softClipCurve(1025, 4);
	assert.equal(curve.length, 1025);
	assert.ok(Math.max(...curve) <= 0.9800001);
	assert.ok(Math.abs(curve[512]) < 1e-6);
});

test('loudness: a -20 LUFS track gets exactly +6 dB (to -14 LUFS)', () => {
	assert.equal(loudnessGainDb(-20), 6);
	assert.ok(Math.abs(loudnessGain(-20) - 1.9952623149688795) < 1e-12);
	assert.equal(loudnessGainDb(-14), 0);
	assert.equal(loudnessGainDb(-70), 0);
});

test('gapless: next source starts on the exact sample the current buffer ends', (t) => {
	const { engine, ctx } = makeEngine(t);
	engine.unlock();
	engine.setCrossfade({ mode: 'gapless' });
	engine.play(AudioEngine.handle(track('a'), new FakeBuffer(10)), { tapAt: 900 });
	const a = ctx.sources[0];
	const when = a.startCall.when;
	ctx.advance(5);
	engine.setNext(AudioEngine.handle(track('b'), new FakeBuffer(8)));
	assert.equal(ctx.sources.length, 1); // more than the 3 s look-ahead away: not scheduled yet
	ctx.advance(2.5);
	engine.pump();
	assert.equal(ctx.sources.length, 2);
	const b = ctx.sources[1];
	assert.equal(b.startCall.when, when + 10); // same instant, to the float
	assert.equal(b.startCall.offset, 0);
	assert.equal(b.stopCall, null); // not stopped: it ends on its own
	assert.equal(a.stopCall, null);
	assert.equal(engine._slots[1].fade.gain.valueAt(when + 10), 1);
	assert.equal(engine.next.track.id, 'b'); // still the outgoing track until the hand-over instant
	ctx.advance(2.7);
	engine.pump();
	assert.equal(engine.current.track.id, 'b');
	assert.equal(engine.metrics.lastTransition.reason, 'gapless');
	assert.equal(engine.metrics.lastTransition.fadeSeconds, 0);
	// one sample of overlap tolerance is the whole budget for sample continuity
	assert.ok(Math.abs(b.startCall.when - (a.startCall.when + 10)) * 44100 < 1);
});

test('crossfade: equal-power curves are scheduled on both fades, incoming source never stopped early', (t) => {
	const { engine, ctx } = makeEngine(t);
	engine.unlock();
	engine.setCrossfade({ mode: 'fixed', seconds: 4, beatAlign: false });
	engine.play(AudioEngine.handle(track('a', 120, 0.5), new FakeBuffer(12)));
	const a = ctx.sources[0];
	ctx.advance(6);
	engine.setNext(AudioEngine.handle(track('b', 120, 0.5), new FakeBuffer(9)));
	const b = ctx.sources[1];
	const fadeA = engine._slots[0].fade.gain;
	const fadeB = engine._slots[1].fade.gain;
	const start = a.startCall.when + 12 - 4;
	assert.equal(b.startCall.when, start);
	assert.equal(a.stopCall.when, a.startCall.when + 12 + 0.01);
	const mid = start + 2;
	assert.ok(Math.abs(fadeA.valueAt(mid) - 0.7071) < 0.001);
	assert.ok(Math.abs(fadeB.valueAt(mid) - 0.7071) < 0.001);
	assert.equal(fadeA.valueAt(start), 1);
	assert.equal(fadeB.valueAt(start), 0);
	assert.ok(fadeA.valueAt(start + 4) < 1e-6);
	assert.ok(fadeB.valueAt(start + 4) > 0.999999);
	assert.equal(b.stopCall, null);
	ctx.advance(2.5);
	engine.pump();
	assert.equal(engine.current.track.id, 'b');
	assert.equal(engine.metrics.lastTransition.fadeSeconds, 4);
});

test('beat-aligned auto crossfade starts on a beat and beat-matches the incoming track', () => {
	const plan = planTransition({ now: 0, position: 0, duration: 20, endTime: 20, bpm: 120, firstBeat: 0.5, nextBpm: 100, nextFirstBeat: 0.4, nextDuration: 180, mode: 'auto', beatAlign: true });
	// one bar at 120 BPM = 2 s (clamped minimum); latest beat at or before 18.0 is 18.0
	assert.equal(plan.startAt, 18);
	assert.equal(plan.fadeSeconds, 2);
	assert.equal(plan.beatAligned, true);
	assert.equal(plan.offset, 0.4);
	assert.equal(lastBeatAtOrBefore(18.0, 0.5, 120), 18);
	assert.equal(lastBeatAtOrBefore(17.99, 0.5, 120), 17.5);
	assert.equal(lastBeatAtOrBefore(0.4, 0.5, 120), 0);
	const fixed = planTransition({ now: 0, position: 0, duration: 20, endTime: 20, bpm: 120, firstBeat: 0.5, mode: 'fixed', seconds: 5, beatAlign: false });
	assert.equal(fixed.startAt, 15);
	assert.equal(fixed.fadeSeconds, 5);
	assert.equal(fixed.beatAligned, false);
});

test('late hand-over: a track with less than the fade left still hands over', () => {
	const plan = planTransition({ now: 19.9, position: 19.9, duration: 20, endTime: 20, bpm: 120, firstBeat: 0.5, mode: 'fixed', seconds: 4 });
	assert.equal(plan.reason, 'late');
	assert.equal(plan.late, true);
	assert.ok(plan.startAt >= 19.9);
	assert.ok(plan.fadeSeconds < 0.25);
	const skip = planTransition({ now: 5, position: 5, duration: 20, endTime: 20, bpm: 120, mode: 'gapless', force: true });
	assert.equal(skip.reason, 'skip');
	assert.equal(skip.fadeSeconds, 0.18);
});

test('skip: the outgoing source is faded and stopped, the incoming one plays at full gain', (t) => {
	const { engine, ctx } = makeEngine(t);
	engine.unlock();
	engine.play(AudioEngine.handle(track('a'), new FakeBuffer(30)));
	const a = ctx.sources[0];
	ctx.advance(5);
	engine.skipTo(AudioEngine.handle(track('b'), new FakeBuffer(10)));
	const b = ctx.sources[1];
	assert.equal(b.startCall.at, 5);
	assert.ok(b.startCall.when < 5.1);
	assert.ok(a.stopCall.when < 5.3);
	ctx.advance(0.5);
	engine.pump();
	assert.equal(engine.current.track.id, 'b');
});

test('queue changes before the hand-over cancel the scheduled source', (t) => {
	const { engine, ctx } = makeEngine(t);
	engine.unlock();
	engine.setCrossfade({ mode: 'gapless' });
	engine.play(AudioEngine.handle(track('a'), new FakeBuffer(10)));
	ctx.advance(7.1);
	engine.setNext(AudioEngine.handle(track('b'), new FakeBuffer(10)));
	assert.equal(ctx.sources.length, 2);
	engine.setNext(AudioEngine.handle(track('c'), new FakeBuffer(10)));
	assert.equal(ctx.sources.length, 3);
	const c = ctx.sources[2];
	assert.equal(c.startCall.when, 10.012);
	assert.equal(ctx.sources[1].stopCall.at, 7.1); // b was cancelled right away
	assert.equal(ctx.sources[1].stopCall.when, undefined);
	ctx.advance(3.1);
	engine.pump();
	assert.equal(engine.current.track.id, 'c');
});

test('a source that ends on its own does not cut the hand-over short', (t) => {
	const { engine, ctx } = makeEngine(t);
	engine.unlock();
	engine.setCrossfade({ mode: 'fixed', seconds: 4, beatAlign: false });
	const ended = [];
	engine.on('ended', (tr) => ended.push(tr.id));
	engine.play(AudioEngine.handle(track('a'), new FakeBuffer(10)));
	const a = ctx.sources[0];
	ctx.advance(6);
	engine.setNext(AudioEngine.handle(track('b'), new FakeBuffer(10)));
	ctx.advance(4.2); // past the hand-over instant, before the next scheduler tick
	a.finish(); // outgoing buffer ran out after the fade completed
	assert.deepEqual(ended, []); // the hand-over owns the transition, not onended
	assert.equal(engine._slots[1].handle.track.id, 'b');
	assert.equal(ctx.sources[1].stopCall, null);
	engine.pump();
	assert.equal(engine.current.track.id, 'b');
	assert.equal(engine.metrics.lastTransition.reason, 'fixed');
});

test('replace: swap to another buffer of the same track at the same audible position', (t) => {
	const { engine, ctx } = makeEngine(t);
	engine.unlock();
	engine.setCrossfade({ mode: 'gapless' });
	engine.play(AudioEngine.handle(track('a'), new FakeBuffer(10)));
	ctx.advance(4);
	engine.setNext(AudioEngine.handle(track('b'), new FakeBuffer(8)));
	engine.pump(); // hand-over to b is still 6 s away: queued, not scheduled
	const replaced = [];
	engine.on('replaced', (info) => replaced.push(info));
	const lossless = AudioEngine.handle(track('a'), new FakeBuffer(9.97));
	assert.equal(engine.replace(lossless, { offsetDelta: -0.025, fade: 0.04 }), true);
	assert.equal(replaced.length, 1);
	const src = ctx.sources[1];
	assert.equal(src.startCall.when, 4.012);
	assert.ok(Math.abs(src.startCall.offset - (3.988 - 0.025 + 0.012)) < 1e-9); // position − delay + lead
	assert.equal(engine.current, lossless);
	// the old source is faded out and stopped, the new one faded in
	assert.ok(ctx.sources[0].stopCall.when < 4.1);
	assert.equal(engine.next.track.id, 'b'); // still queued, now for the new buffer length
	assert.ok(Math.abs(engine.position - 3.963) < 1e-9); // 3.988 (old position) − 25 ms decoder delay
	ctx.advance(3.1);
	engine.pump();
	const replanned = ctx.sources[2];
	assert.ok(Math.abs(replanned.startCall.when - 10.007) < 1e-9); // startTime (0.037) + new duration
});

test('pause / resume / seek / volume and tap-to-audible accounting', (t) => {
	const { engine, ctx, tick } = makeEngine(t);
	engine.unlock();
	const ms = engine.play(AudioEngine.handle(track('a'), new FakeBuffer(60)), { tapAt: 1000 });
	tick(12);
	assert.ok(ms < 300, `tap→audible ${ms}`);
	assert.ok(ms >= 20, `tap→audible ${ms}`); // 12 ms lead + 15 ms output latency
	engine.setVolume(0.5); // perceptual taper: 0.5² = 0.25 linear
	assert.ok(Math.abs(engine._graph.master.gain.valueAt(ctx.currentTime + 1) - 0.25) < 1e-6);
	engine.setMuted(true);
	assert.ok(Math.abs(engine._graph.master.gain.valueAt(ctx.currentTime + 2)) < 1e-6);
	engine.setMuted(false);
	engine.pause();
	assert.equal(engine.paused, true);
	assert.deepEqual(ctx.log, ['suspend']);
	engine.resume();
	assert.equal(engine.paused, false);
	ctx.advance(10);
	engine.seek(30);
	assert.equal(ctx.sources[1].startCall.offset, 30);
	ctx.advance(0.012); // the 12 ms scheduling lead
	assert.ok(Math.abs(engine.position - 30) < 1e-6, `position ${engine.position}`);
	ctx.advance(5);
	assert.ok(Math.abs(engine.position - 35) < 1e-9);
	engine.stop();
	assert.equal(engine.current, null);
});
