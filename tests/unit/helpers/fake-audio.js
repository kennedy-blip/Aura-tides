// Minimal Web Audio stand-in for Node: records scheduling calls and evaluates AudioParam
// automation so the engine's timing can be asserted without a browser.

export class FakeParam {
	constructor(value = 0) {
		this.value = value;
		this.events = [];
	}
	setValueAtTime(v, t) {
		this.events.push({ type: 'set', v, t });
		return this;
	}
	linearRampToValueAtTime(v, t) {
		this.events.push({ type: 'linear', v, t });
		return this;
	}
	setTargetAtTime(v, t, tc) {
		this.events.push({ type: 'target', v, t, tc });
		return this;
	}
	setValueCurveAtTime(curve, t, dur) {
		for (const e of this.events) {
			if (e.type === 'curve' && t < e.t + e.dur && e.t < t + dur) {
				throw new Error('NotSupportedError: setValueCurveAtTime overlaps another curve');
			}
			if ((e.type === 'set' || e.type === 'linear') && e.t >= t && e.t <= t + dur) {
				throw new Error('NotSupportedError: setValueCurveAtTime overlaps another event');
			}
		}
		this.events.push({ type: 'curve', curve, t, dur });
		return this;
	}
	cancelScheduledValues(t) {
		this.events = this.events.filter((e) => e.t < t);
		return this;
	}
	cancelAndHoldAtTime(t) {
		return this.cancelScheduledValues(t);
	}
	/** Value the param takes at time t (same semantics as the Web Audio automation timeline). */
	valueAt(t) {
		const ev = this.events.slice().sort((a, b) => a.t - b.t);
		let v = this.value;
		let lastT = -Infinity;
		for (const e of ev) {
			if (e.type === 'set') {
				if (e.t <= t) v = e.v;
				lastT = e.t;
			} else if (e.type === 'linear') {
				if (e.t <= t) {
					const span = e.t - lastT;
					const k = span > 0 ? Math.min(1, (t - lastT) / span) : 1;
					v = v + (e.v - v) * k;
					lastT = e.t;
				}
			} else if (e.type === 'target') {
				if (e.t <= t) v = e.v + (v - e.v) * Math.exp(-(t - e.t) / e.tc);
			} else if (e.type === 'curve') {
				if (t >= e.t && t <= e.t + e.dur) {
					const x = ((t - e.t) / e.dur) * (e.curve.length - 1);
					const i = Math.floor(x);
					const f = x - i;
					const a = e.curve[i];
					const b = e.curve[Math.min(e.curve.length - 1, i + 1)];
					return a + (b - a) * f;
				}
				if (t > e.t + e.dur) v = e.curve[e.curve.length - 1];
			}
		}
		return v;
	}
}

class FakeNode {
	constructor() {
		this.outputs = [];
	}
	connect(node) {
		this.outputs.push(node);
		return node;
	}
	disconnect() {
		this.outputs = [];
	}
}

export class FakeGain extends FakeNode {
	constructor() {
		super();
		this.gain = new FakeParam(1);
	}
}

export class FakeBiquad extends FakeNode {
	constructor() {
		super();
		this.type = 'lowpass';
		this.frequency = new FakeParam(350);
		this.Q = new FakeParam(1);
		this.gain = new FakeParam(0);
	}
}

export class FakeWaveShaper extends FakeNode {
	constructor() {
		super();
		this.curve = null;
		this.oversample = 'none';
	}
}

export class FakeAnalyser extends FakeNode {
	constructor() {
		super();
		this.fftSize = 2048;
		this.smoothingTimeConstant = 0.8;
	}
}

export class FakeBuffer {
	constructor(duration, sampleRate = 44100, channels = 2) {
		this.duration = duration;
		this.sampleRate = sampleRate;
		this.numberOfChannels = channels;
		this.length = Math.round(duration * sampleRate);
	}
	getChannelData() {
		return new Float32Array(this.length);
	}
}

export class FakeSource extends FakeNode {
	constructor(ctx) {
		super();
		this.ctx = ctx;
		this.buffer = null;
		this.onended = null;
		this.calls = [];
	}
	start(when = 0, offset = 0) {
		if (this.calls.some((c) => c.type === 'start')) throw new Error('InvalidStateError: already started');
		this.calls.push({ type: 'start', when, offset, at: this.ctx.currentTime });
	}
	stop(when) {
		if (!this.calls.some((c) => c.type === 'start')) throw new Error('InvalidStateError: not started');
		if (this.calls.some((c) => c.type === 'stop')) throw new Error('InvalidStateError: already stopped');
		this.calls.push({ type: 'stop', when, at: this.ctx.currentTime });
	}
	get startCall() {
		return this.calls.find((c) => c.type === 'start') || null;
	}
	get stopCall() {
		return this.calls.find((c) => c.type === 'stop') || null;
	}
	/** Simulate the buffer running out (fires onended like the browser does). */
	finish() {
		if (this.onended) this.onended();
	}
}

export class FakeAudioContext {
	constructor() {
		this.currentTime = 0;
		this.state = 'running';
		this.destination = new FakeNode();
		this.baseLatency = 0.005;
		this.outputLatency = 0.01;
		this.onstatechange = null;
		this.sources = [];
		this.log = [];
	}
	createGain() {
		return new FakeGain();
	}
	createBiquadFilter() {
		return new FakeBiquad();
	}
	createWaveShaper() {
		return new FakeWaveShaper();
	}
	createAnalyser() {
		return new FakeAnalyser();
	}
	createBufferSource() {
		const s = new FakeSource(this);
		this.sources.push(s);
		return s;
	}
	async resume() {
		this.state = 'running';
		this.log.push('resume');
	}
	async suspend() {
		this.state = 'suspended';
		this.log.push('suspend');
	}
	/** Move the context clock forward. */
	advance(seconds) {
		this.currentTime += seconds;
	}
}
