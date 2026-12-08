// AURA-TIDES · gapless / crossfade playback engine  (Web Audio API, ES2024)
//
// Two alternating AudioBufferSourceNodes feed one mix bus.  A hand-over is scheduled with
// sample-accurate start(when, offset):
//
//   gapless    incoming.start(endTime)            fade = 0, no stop() on the outgoing source
//   crossfade  incoming.start(endTime - fade)     equal-power curves on the two fade gains
//
// Signal chain:
//   source → fade (crossfade) → norm (loudness gain) → mix
//   mix → preamp → 10 peaking biquads → tanh soft-clip limiter → master → analyser → destination
//
// The engine only needs a small slice of the Web Audio API, so the scheduling logic can be
// exercised in Node with the fake context in tests/unit/audio-engine.test.js.

import { crossfadeCurves, planTransition, SCHEDULE_LEAD, PLAY_LEAD, DEFAULT_CROSSFADE } from './crossfade.js';
import { EQ_FREQUENCIES, DEFAULT_EQ, normalizeEq, softClipCurve, LIMITER_INPUT_RANGE, dbToGain } from './equalizer.js';

export const LOOKAHEAD = 3.0; // schedule the incoming source this many seconds ahead
export const TICK_MS = 100;
const CUT_FADE = 0.012; // de-click fade when something is stopped abruptly
const DEFAULT_VOLUME = 0.8;

// Streamed tracks: what to do when a host refuses the cross-origin read the mix bus needs.
const RELAY_STREAM_BYTES = 40 * 1024 * 1024; // bigger files are never pulled through the relay to play
const MAX_STREAM_ATTEMPTS = 6;
const NO_CORS_KEY = 'aura_tides_nocors';
const NO_CORS_TTL = 24 * 60 * 60 * 1000;
const noCorsHosts = new Map(); // host → time until which its cross-origin read is known to fail
let noCorsLoaded = false;

function hostOf(url) {
	try {
		return new URL(url, globalThis.location ? globalThis.location.href : 'https://localhost/').hostname;
	} catch {
		return '';
	}
}

function loadNoCors() {
	if (noCorsLoaded) return;
	noCorsLoaded = true;
	try {
		const raw = globalThis.localStorage ? globalThis.localStorage.getItem(NO_CORS_KEY) : null;
		const now = Date.now();
		for (const [host, until] of Object.entries(raw ? JSON.parse(raw) : {})) if (until > now) noCorsHosts.set(host, until);
	} catch {
		/* storage unavailable */
	}
}

function rememberNoCors(host) {
	if (!host) return;
	noCorsHosts.set(host, Date.now() + NO_CORS_TTL);
	try {
		if (globalThis.localStorage) globalThis.localStorage.setItem(NO_CORS_KEY, JSON.stringify(Object.fromEntries(noCorsHosts)));
	} catch {
		/* storage unavailable */
	}
}

function defaultCreateContext() {
	const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
	if (!Ctor) throw new Error('Web Audio API is not available in this environment');
	return new Ctor({ latencyHint: 'interactive' });
}

function nowMs() {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export class AudioEngine {
	/**
	 * @param {object} [options]
	 * @param {() => AudioContext} [options.createContext]
	 * @param {() => number} [options.clock]  monotonic clock in ms (for the tap→audible metric)
	 */
	constructor(options = {}) {
		this._createContext = options.createContext || defaultCreateContext;
		this._clock = options.clock || nowMs;
		this._ctx = null;
		this._graph = null;
		this._slots = [null, null];
		this._current = -1;
		this._next = null;
		this._scheduled = null;
		this._paused = false;
		this._volume = DEFAULT_VOLUME;
		this._muted = false;
		this._crossfade = { ...DEFAULT_CROSSFADE };
		this._eq = normalizeEq(DEFAULT_EQ);
		this._curves = crossfadeCurves();
		this._listeners = new Map();
		this._timer = null;
		this._tapAt = null;
		this.metrics = { tapToAudibleMs: null, lastTransition: null, transitions: 0, contextState: 'none' };
	}

	// ------------------------------------------------------------------ events
	on(type, fn) {
		if (!this._listeners.has(type)) this._listeners.set(type, new Set());
		this._listeners.get(type).add(fn);
		return () => this._listeners.get(type).delete(fn);
	}

	_emit(type, detail) {
		const set = this._listeners.get(type);
		if (set) for (const fn of set) fn(detail);
	}

	// ------------------------------------------------------------------ context / graph
	get context() {
		return this._ctx;
	}

	get analyser() {
		return this._graph ? this._graph.analyser : null;
	}

	/** Create (or resume) the AudioContext.  Call from a user gesture. */
	unlock() {
		if (!this._ctx) {
			this._ctx = this._createContext();
			this._buildGraph();
			this._ctx.onstatechange = () => {
				this.metrics.contextState = this._ctx.state;
				this._emit('context', this._ctx.state);
			};
			this.metrics.contextState = this._ctx.state;
		}
		if (this._ctx.state === 'suspended' && !this._paused && typeof this._ctx.resume === 'function') {
			this._ctx.resume().catch(() => {});
		}
		return this._ctx;
	}

	_buildGraph() {
		const ctx = this._ctx;
		const mix = ctx.createGain();
		const preamp = ctx.createGain();
		const filters = EQ_FREQUENCIES.map((freq) => {
			const f = ctx.createBiquadFilter();
			f.type = 'peaking';
			f.frequency.value = freq;
			f.Q.value = this._eq.q;
			f.gain.value = 0;
			return f;
		});
		const limiterIn = ctx.createGain();
		limiterIn.gain.value = 1.0 / LIMITER_INPUT_RANGE;
		const limiter = ctx.createWaveShaper();
		limiter.curve = softClipCurve();
		limiter.oversample = '2x';
		const master = ctx.createGain();
		const analyser = ctx.createAnalyser();
		analyser.fftSize = 2048;
		analyser.smoothingTimeConstant = 0.78;
		mix.connect(preamp);
		let node = preamp;
		for (const f of filters) {
			node.connect(f);
			node = f;
		}
		node.connect(limiterIn);
		limiterIn.connect(limiter);
		limiter.connect(master);
		master.connect(analyser);
		analyser.connect(ctx.destination);
		this._graph = { mix, preamp, filters, limiterIn, limiter, master, analyser };
		this._applyEq(0);
		this._applyVolume(0);
	}

	_applyEq(ramp = 0.015) {
		if (!this._graph) return;
		const { preamp, filters } = this._graph;
		const t = this._ctx.currentTime;
		const eq = this._eq;
		const set = (param, value) => {
			if (ramp > 0) param.setTargetAtTime(value, t, ramp);
			else param.value = value;
		};
		set(preamp.gain, eq.enabled ? dbToGain(eq.preampDb) : 1.0);
		// BiquadFilterNode 'peaking' takes the classical (linear) Q and the gain in dB.
		filters.forEach((f, i) => {
			set(f.gain, eq.enabled ? eq.bands[i] : 0.0);
			set(f.Q, eq.q);
		});
	}

	_applyVolume(ramp = 0.02) {
		if (!this._graph) return;
		const gain = this._muted ? 0.0 : this._volume * this._volume; // perceptual taper
		const param = this._graph.master.gain;
		if (ramp > 0) param.setTargetAtTime(gain, this._ctx.currentTime, ramp);
		else param.value = gain;
		// A stream that bypasses the graph (its host sends no CORS header) carries the volume itself.
		const slot = this._current >= 0 ? this._slots[this._current] : null;
		if (slot && slot.element && slot.direct) this._applyElementVolume(slot);
	}

	_applyElementVolume(slot) {
		const el = slot.element;
		if (!el) return;
		el.volume = Math.min(1, Math.max(0, this._muted ? 0 : this._volume * this._volume));
		el.muted = this._muted;
	}

	// ------------------------------------------------------------------ settings
	setEq(eq) {
		this._eq = normalizeEq(eq);
		this._applyEq();
	}

	getEq() {
		return this._eq;
	}

	setVolume(volume) {
		this._volume = Math.min(1, Math.max(0, Number(volume) || 0));
		this._applyVolume();
	}

	getVolume() {
		return this._volume;
	}

	setMuted(muted) {
		this._muted = Boolean(muted);
		this._applyVolume();
	}

	setCrossfade(settings) {
		this._crossfade = { ...this._crossfade, ...settings };
		// Re-plan a hand-over that has not started yet.
		if (this._scheduled && this._scheduled.plan.startAt > this._ctx.currentTime + 0.05) {
			this._cancelHandover();
		}
	}

	getCrossfade() {
		return { ...this._crossfade };
	}

	/** Change the loudness gain of a playing / queued handle (e.g. when normalisation is toggled). */
	setGain(handle, gainDb) {
		handle.gainDb = gainDb;
		if (!this._ctx) return;
		const t = this._ctx.currentTime;
		for (const slot of this._slots) {
			if (slot && slot.handle === handle && !slot.direct) slot.norm.gain.setTargetAtTime(dbToGain(gainDb), t, 0.05);
		}
	}

	// ------------------------------------------------------------------ handles
	/** Wrap a decoded buffer: { track, buffer, gainDb }. */
	static handle(track, buffer, gainDb = 0) {
		return { track, buffer, gainDb };
	}

	/**
	 * A track that is streamed instead of decoded (live radio, long podcast episodes, relayed
	 * files): an <audio> element feeds the same mix bus, so EQ, limiter and visualiser apply.
	 * `alternates` are tried in order when the first URL fails.
	 */
	/** Remember that `url`'s host refuses a cross-origin read (a fetch or an element failed). */
	static noteCrossOriginRefused(url) {
		rememberNoCors(hostOf(url));
	}

	/** True while `url`'s host is known to refuse a cross-origin read. */
	static crossOriginRefused(url) {
		loadNoCors();
		return noCorsHosts.get(hostOf(url)) > Date.now();
	}

	static streamHandle(track, url, options = {}) {
		return { track, url, live: Boolean(options.live), episode: Boolean(options.episode), relayed: Boolean(options.relayed), alternates: options.alternates || [], relay: options.relay || '', relayBytes: options.relayBytes || 0, gainDb: 0, stream: true };
	}

	/** Decode compressed audio (MP3 / FLAC / …) without needing a running context. */
	async decode(arrayBuffer, sampleRate = 44100) {
		if (this._ctx) {
			return await this._ctx.decodeAudioData(arrayBuffer);
		}
		const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
		if (!Offline) throw new Error('OfflineAudioContext is not available');
		const offline = new Offline(1, 1, sampleRate);
		return await offline.decodeAudioData(arrayBuffer);
	}

	// ------------------------------------------------------------------ transport
	get playing() {
		return this._current >= 0 && this._slots[this._current] !== null && !this._paused;
	}

	get paused() {
		return this._paused;
	}

	get current() {
		const slot = this._current >= 0 ? this._slots[this._current] : null;
		return slot ? slot.handle : null;
	}

	get next() {
		return this._next;
	}

	/** Playback position of the current track in seconds. */
	get position() {
		const slot = this._current >= 0 ? this._slots[this._current] : null;
		if (!slot || !this._ctx) return 0;
		if (slot.element) return Math.max(0, slot.element.currentTime || 0);
		const dur = slot.handle.buffer.duration;
		const pos = this._ctx.currentTime - slot.startTime;
		return pos < 0 ? 0 : pos > dur ? dur : pos;
	}

	/** True while the current track is a stream (no pre-scheduling, no gapless hand-over). */
	get streaming() {
		const slot = this._current >= 0 ? this._slots[this._current] : null;
		return Boolean(slot && slot.element);
	}

	/** 'bus' while the stream feeds the mix bus, 'direct' when it plays straight to the output, else ''. */
	get streamPath() {
		const slot = this._current >= 0 ? this._slots[this._current] : null;
		if (!slot || !slot.element) return '';
		return slot.direct ? 'direct' : 'bus';
	}

	/** Start `handle` immediately (replacing whatever is playing). */
	play(handle, options = {}) {
		const ctx = this.unlock();
		const now = ctx.currentTime;
		this._tapAt = options.tapAt ?? this._clock();
		this._cancelHandover();
		this._stopAll(now);
		if (handle && handle.stream) {
			this._paused = false;
			if (ctx.state === 'suspended' && typeof ctx.resume === 'function') ctx.resume().catch(() => {});
			this._slots[0] = this._startElement(handle, options.offset || 0);
			this._slots[1] = null;
			this._current = 0;
			this._next = null;
			this._emit('track', handle.track);
			this._emit('buffering', true);
			return this.metrics.tapToAudibleMs;
		}
		const when = now + PLAY_LEAD;
		const slot = this._startSource(handle, when, options.offset || 0);
		this._slots[0] = slot;
		this._slots[1] = null;
		this._current = 0;
		this._next = null;
		this._paused = false;
		this._startTimer();
		const lead = (when - now) * 1000.0;
		const out = ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000.0;
		this.metrics.tapToAudibleMs = this._clock() - this._tapAt + lead + out;
		this._emit('track', handle.track);
		this._emit('state', 'playing');
		return this.metrics.tapToAudibleMs;
	}

	pause() {
		if (!this._ctx || this._paused || this._current < 0) return;
		this._paused = true;
		const slot = this._slots[this._current];
		if (slot && slot.element) slot.element.pause();
		else this._ctx.suspend().catch(() => {});
		this._emit('state', 'paused');
	}

	resume() {
		if (!this._ctx || !this._paused) return;
		this._paused = false;
		const slot = this._current >= 0 ? this._slots[this._current] : null;
		if (slot && slot.element) {
			const started = slot.element.play();
			if (started && typeof started.catch === 'function') started.catch(() => {});
		} else {
			this._ctx.resume().catch(() => {});
		}
		this._emit('state', 'playing');
	}

	/** Jump inside the current track. */
	seek(position) {
		const cur = this.current;
		if (!cur) return;
		const active = this._slots[this._current];
		if (active && active.element) {
			if (cur.live) return; // a live stream has no timeline to jump in
			try {
				active.element.currentTime = Math.max(0, Number(position) || 0);
			} catch {
				/* not seekable yet */
			}
			this._emit('state', this._paused ? 'paused' : 'playing');
			return;
		}
		const dur = cur.buffer.duration;
		const offset = Math.min(dur, Math.max(0, Number(position) || 0));
		if (this._scheduled) this._cancelHandover();
		const ctx = this.unlock();
		const now = ctx.currentTime;
		this._stopAll(now);
		const slot = this._startSource(cur, now + PLAY_LEAD, offset);
		this._slots[0] = slot;
		this._slots[1] = null;
		this._current = 0;
		this._paused = false;
		this._startTimer();
		this._emit('state', 'playing');
	}

	/** Queue the track that follows the current one (gapless / crossfade hand-over). */
	setNext(handle) {
		// Streams cannot be scheduled ahead: the player starts the next track when this one ends.
		if (this.streaming || (handle && handle.stream)) {
			this._next = null;
			return;
		}
		if (this._scheduled && this._next !== handle && this._scheduled.plan.startAt > this._ctx.currentTime + 0.05) {
			this._cancelHandover();
		}
		this._next = handle || null;
		this._tick();
	}

	/**
	 * Swap the playing buffer for `handle` at the same audible position (fast-start upgrade
	 * from the lossy file to the lossless file).  `offsetDelta` (seconds) accounts for a decoder
	 * delay between the two buffers: the new source starts at position + offsetDelta.
	 */
	replace(handle, options = {}) {
		const cur = this._current >= 0 ? this._slots[this._current] : null;
		if (!cur || !this._ctx || cur.element) return false;
		const now = this._ctx.currentTime;
		const lead = PLAY_LEAD;
		const fade = options.fade === undefined ? 0.04 : options.fade;
		const offset = Math.max(0.0, this.position + (options.offsetDelta || 0.0) + lead);
		// A hand-over that has not started yet is re-planned against the new buffer's length.
		if (this._scheduled && this._scheduled.plan.startAt > now + 0.05) this._cancelHandover();
		const slot = this._startSource(handle, now + lead, offset);
		slot.fade.gain.setValueAtTime(0, now);
		slot.fade.gain.linearRampToValueAtTime(1, now + lead + fade);
		cur.source.onended = null;
		this._hold(cur.fade.gain, now);
		cur.fade.gain.linearRampToValueAtTime(0, now + lead + fade);
		try {
			cur.source.stop(now + lead + fade + 0.004);
		} catch {
			/* already stopped */
		}
		cur.ended = true;
		this._slots[this._current] = slot;
		this._emit('replaced', { track: handle.track, offset, fade });
		if (this._next) this._tick();
		return true;
	}

	/** User skip: hand over to `handle` right now with a short fade. */
	skipTo(handle, options = {}) {
		const ctx = this.unlock();
		const now = ctx.currentTime;
		this._tapAt = options.tapAt ?? this._clock();
		this._cancelHandover();
		const cur = this._current >= 0 ? this._slots[this._current] : null;
		this._next = handle;
		if (!cur || cur.element || (handle && handle.stream)) {
			this.play(handle, options);
			return;
		}
		const plan = planTransition({
			now,
			position: this.position,
			duration: cur.handle.buffer.duration,
			endTime: cur.startTime + cur.handle.buffer.duration,
			bpm: cur.handle.track.bpm,
			firstBeat: cur.handle.track.firstBeat,
			nextDuration: handle.buffer.duration,
			nextBpm: handle.track.bpm,
			nextFirstBeat: handle.track.firstBeat,
			mode: this._crossfade.mode,
			seconds: this._crossfade.seconds,
			beatAlign: this._crossfade.beatAlign,
			force: true,
			nextOffset: options.offset || 0
		});
		this._scheduleHandover(plan);
		this._tick();
	}

	/** Stop everything. */
	stop() {
		if (!this._ctx) return;
		const now = this._ctx.currentTime;
		this._cancelHandover();
		this._stopAll(now);
		this._current = -1;
		this._next = null;
		this._paused = false;
		this._stopTimer();
		this._emit('state', 'idle');
	}

	// ------------------------------------------------------------------ streamed tracks
	/**
	 * Streamed tracks are played by an <audio> element.  With `crossOrigin` the element feeds
	 * the mix bus through a MediaElementAudioSourceNode (EQ, limiter and visualiser apply).  A
	 * host that refuses the cross-origin read is retried through `relay` (the app's own
	 * /api/proxy, same-origin, so the mix bus still applies) and finally without `crossOrigin`,
	 * straight to the output.  A podcast episode starts on the relay instead, because its
	 * publisher almost never allows the cross-origin read.  A stream is never scheduled ahead
	 * and never cross-faded: it starts when asked and reports `ended` when it is over.
	 */
	_startElement(handle, offset) {
		const ctx = this._ctx;
		loadNoCors();
		const slot = { handle, element: null, source: null, fade: ctx.createGain(), norm: ctx.createGain(), direct: false, startTime: 0, stopAt: null, ended: false, started: false, attempts: 0, plan: this._planElement(handle), index: -1, corsRefused: false };
		slot.norm.gain.value = dbToGain(handle.gainDb || 0);
		slot.offset = offset;
		this._mountNext(slot);
		return slot;
	}

	/**
	 * The addresses to try, in order: the file cross-origin (mix bus), the relay (same-origin,
	 * so the mix bus still applies), any other address of the file, then each of them straight
	 * to the output.  An alternate usually lands on the same storage node as the first address,
	 * so it is asked only after the relay.
	 *
	 * A podcast episode is never asked for cross-origin: publishers almost never allow it, so
	 * that attempt only fails in the console.  It goes through the relay first (the mix bus
	 * still applies) and straight from the publisher only if that fails or the file is too big.
	 */
	_planElement(handle) {
		const urls = [handle.url, ...(handle.alternates || [])];
		const relay = !handle.live && handle.relay && (!handle.relayBytes || handle.relayBytes <= RELAY_STREAM_BYTES) ? handle.relay : '';
		const plan = [];
		if (handle.episode) {
			if (relay) plan.push({ url: relay, cors: true, relay: true });
			plan.push({ url: urls[0], cors: false });
			return plan;
		}
		// A host that refused a cross-origin read before is not asked again for a day.
		const known = noCorsHosts.get(hostOf(handle.url)) > Date.now();
		if (!known) plan.push({ url: urls[0], cors: true, relay: handle.relayed });
		if (relay) plan.push({ url: relay, cors: true, relay: true });
		if (!known) for (const url of urls.slice(1)) plan.push({ url, cors: true });
		for (const url of urls) plan.push({ url, cors: false });
		return plan;
	}

	_mountNext(slot) {
		slot.index += 1;
		const attempt = slot.plan[slot.index];
		this._mountElement(slot, attempt.url, attempt.cors);
	}

	_mountElement(slot, url, cors) {
		const ctx = this._ctx;
		const Ctor = globalThis.Audio || globalThis.HTMLAudioElement;
		const el = new Ctor();
		el.preload = 'auto';
		if (cors) el.crossOrigin = 'anonymous';
		slot.element = el;
		slot.direct = !cors;
		if (cors) {
			try {
				slot.source = ctx.createMediaElementSource(el);
				slot.source.connect(slot.fade);
				slot.fade.connect(slot.norm);
				slot.norm.connect(this._graph.mix);
			} catch {
				slot.direct = true; // no Web Audio routing available: play through the browser
			}
		}
		if (slot.direct) this._applyElementVolume(slot);
		el.addEventListener('playing', () => {
			if (slot.ended || slot.element !== el) return;
			slot.started = true;
			if (slot.corsRefused) rememberNoCors(hostOf(slot.handle.url));
			this.metrics.tapToAudibleMs = this._clock() - this._tapAt;
			this._emit('buffering', false);
			this._emit('state', 'playing');
		});
		el.addEventListener('waiting', () => {
			if (!slot.ended && slot.element === el) this._emit('buffering', true);
		});
		el.addEventListener('ended', () => {
			if (slot.element === el) this._onSourceEnded(slot);
		});
		el.addEventListener('error', () => this._onElementError(slot, el));
		el.src = url;
		if (slot.offset > 0 && !slot.handle.live) {
			try {
				el.currentTime = slot.offset;
			} catch {
				/* not seekable until metadata arrives */
			}
		}
		const started = el.play();
		if (started && typeof started.catch === 'function') started.catch(() => this._onElementError(slot, el));
	}

	_onElementError(slot, el) {
		if (slot.ended || slot.element !== el) return;
		if (!slot.started && slot.attempts < MAX_STREAM_ATTEMPTS && slot.index + 1 < slot.plan.length) {
			// Another address for the same file (another data node, the relay, then direct).
			const failed = slot.plan[slot.index];
			if (failed && failed.cors && !failed.relay) slot.corsRefused = true; // the host itself refused, not the relay
			slot.attempts += 1;
			this._remountElement(slot);
			return;
		}
		slot.ended = true;
		this._release(slot);
		this._emit('buffering', false);
		this._emit('error', { track: slot.handle.track, message: 'This stream could not be played (the host refused or is offline).' });
	}

	_remountElement(slot) {
		const old = slot.element;
		this._release(slot);
		slot.source = null;
		slot.fade.gain.cancelScheduledValues(0);
		slot.fade.gain.value = 1;
		this._teardownElement(old);
		this._mountNext(slot);
	}

	_teardownElement(el) {
		if (!el) return;
		try {
			el.pause();
			el.removeAttribute('src');
			el.load();
		} catch {
			/* already gone */
		}
	}

	_stopElement(slot, now, fade = CUT_FADE) {
		if (slot.ended) return;
		slot.ended = true;
		if (!slot.direct) {
			this._hold(slot.fade.gain, now);
			slot.fade.gain.linearRampToValueAtTime(0, now + fade);
		}
		const el = slot.element;
		setTimeout(() => {
			this._teardownElement(el);
			this._release(slot);
		}, fade * 1000 + 40);
	}

	// ------------------------------------------------------------------ internals
	_startSource(handle, when, offset) {
		const ctx = this._ctx;
		const source = ctx.createBufferSource();
		source.buffer = handle.buffer;
		const fade = ctx.createGain();
		const norm = ctx.createGain();
		norm.gain.value = dbToGain(handle.gainDb || 0);
		source.connect(fade);
		fade.connect(norm);
		norm.connect(this._graph.mix);
		const slot = { handle, source, fade, norm, startTime: when - offset, stopAt: null, ended: false };
		source.onended = () => this._onSourceEnded(slot);
		source.start(when, offset);
		return slot;
	}

	_onSourceEnded(slot) {
		slot.ended = true;
		this._release(slot);
		if (slot.element) this._teardownElement(slot.element); // a stream that ran to its end lets go of its buffer
		const idx = this._slots.indexOf(slot);
		if (idx === this._current && idx >= 0 && !this._scheduled) {
			this._slots[idx] = null;
			this._current = -1;
			this._stopTimer();
			this._emit('ended', slot.handle.track);
			this._emit('state', 'idle');
		} else if (idx >= 0 && this._slots[idx] === slot) {
			this._slots[idx] = null;
		}
	}

	_release(slot) {
		try {
			if (slot.source) slot.source.disconnect();
			slot.fade.disconnect();
			slot.norm.disconnect();
		} catch {
			/* already disconnected */
		}
	}

	_hold(param, t) {
		if (typeof param.cancelAndHoldAtTime === 'function') {
			param.cancelAndHoldAtTime(t);
		} else {
			const v = param.value;
			param.cancelScheduledValues(t);
			param.setValueAtTime(v, t);
		}
	}

	_stopSlot(slot, now, fade = CUT_FADE) {
		if (!slot || slot.ended) return;
		if (slot.element) {
			this._stopElement(slot, now, fade);
			return;
		}
		this._hold(slot.fade.gain, now);
		slot.fade.gain.linearRampToValueAtTime(0, now + fade);
		try {
			slot.source.stop(now + fade + 0.004);
		} catch {
			/* not started or already stopped */
		}
	}

	_stopAll(now) {
		for (let i = 0; i < this._slots.length; i++) {
			const slot = this._slots[i];
			if (slot) {
				this._stopSlot(slot, now);
				this._slots[i] = null;
			}
		}
	}

	_cancelHandover() {
		if (!this._scheduled) return;
		const { slotIndex } = this._scheduled;
		const slot = this._slots[slotIndex];
		if (slot) {
			try {
				slot.source.onended = null;
				slot.source.stop();
			} catch {
				/* already stopped */
			}
			this._release(slot);
			this._slots[slotIndex] = null;
		}
		const cur = this._current >= 0 ? this._slots[this._current] : null;
		if (cur && this._ctx) this._hold(cur.fade.gain, this._ctx.currentTime);
		this._scheduled = null;
	}

	_scheduleHandover(plan) {
		const ctx = this._ctx;
		const now = ctx.currentTime;
		const cur = this._slots[this._current];
		const handle = this._next;
		if (!cur || !handle) return;
		const slotIndex = 1 - this._current;
		const slot = this._startSource(handle, plan.startAt, plan.offset);
		if (plan.fadeSeconds > 0) {
			slot.fade.gain.setValueAtTime(0, now);
			slot.fade.gain.setValueCurveAtTime(this._curves.incoming, plan.startAt, plan.fadeSeconds);
			this._hold(cur.fade.gain, now);
			cur.fade.gain.setValueCurveAtTime(this._curves.outgoing, plan.startAt, plan.fadeSeconds);
			try {
				cur.source.stop(plan.endAt + 0.01);
			} catch {
				/* already stopped */
			}
		} else {
			// Gapless: both sources run at unity and the outgoing buffer ends on its own.
			slot.fade.gain.setValueAtTime(1, now);
		}
		cur.stopAt = plan.endAt;
		this._slots[slotIndex] = slot;
		this._scheduled = { plan, slotIndex, scheduledAt: now };
		this._emit('scheduled', plan);
	}

	_startTimer() {
		if (this._timer !== null) return;
		this._timer = setInterval(() => this._tick(), TICK_MS);
		if (this._timer && typeof this._timer.unref === 'function') this._timer.unref();
	}

	/** Release the scheduler timer and close the context (tests, hot reload). */
	dispose() {
		this._stopTimer();
		for (const slot of this._slots) if (slot && slot.element) this._teardownElement(slot.element);
		const ctx = this._ctx;
		this._ctx = null;
		this._graph = null;
		this._slots = [null, null];
		this._current = -1;
		this._next = null;
		this._scheduled = null;
		if (ctx && typeof ctx.close === 'function') ctx.close().catch(() => {});
	}

	_stopTimer() {
		if (this._timer !== null) {
			clearInterval(this._timer);
			this._timer = null;
		}
	}

	/** Scheduler step: promote finished hand-overs and schedule the next one in time. */
	_tick() {
		const ctx = this._ctx;
		if (!ctx || this._paused) return;
		if (this.streaming) return; // nothing to schedule while a stream plays
		const now = ctx.currentTime;
		if (this._scheduled && now >= this._scheduled.plan.startAt) {
			const { plan, slotIndex, scheduledAt } = this._scheduled;
			this._current = slotIndex;
			this._scheduled = null;
			this._next = null;
			const slot = this._slots[slotIndex];
			this.metrics.transitions += 1;
			this.metrics.lastTransition = {
				reason: plan.reason,
				fadeSeconds: plan.fadeSeconds,
				offset: plan.offset,
				beatAligned: plan.beatAligned,
				scheduledLeadMs: (plan.startAt - scheduledAt) * 1000.0,
				startDriftMs: (now - plan.startAt) * 1000.0
			};
			this._emit('track', slot.handle.track);
			this._emit('handover', this.metrics.lastTransition);
		}
		if (this._next && !this._scheduled && this._current >= 0) {
			const cur = this._slots[this._current];
			if (!cur) return;
			const next = this._next;
			const plan = planTransition({
				now,
				position: this.position,
				duration: cur.handle.buffer.duration,
				endTime: cur.startTime + cur.handle.buffer.duration,
				bpm: cur.handle.track.bpm,
				firstBeat: cur.handle.track.firstBeat,
				nextDuration: next.buffer.duration,
				nextBpm: next.track.bpm,
				nextFirstBeat: next.track.firstBeat,
				mode: this._crossfade.mode,
				seconds: this._crossfade.seconds,
				beatAlign: this._crossfade.beatAlign
			});
			if (plan.startAt - now <= LOOKAHEAD) this._scheduleHandover(plan);
		}
	}

	/** Test / Inspector hook: advance the scheduler without waiting for the interval. */
	pump() {
		this._tick();
	}
}
