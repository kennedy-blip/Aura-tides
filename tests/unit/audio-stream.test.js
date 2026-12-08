// Streamed tracks (live radio, podcast episodes, relayed files): an <audio> element feeds the
// mix bus, nothing is scheduled ahead, and a host that refuses a cross-origin read is retried
// directly, then on the next address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine } from '../../src/lib/engines/audioEngine.js';
import { FakeAudioContext, FakeBuffer } from './helpers/fake-audio.js';

class FakeElement {
	constructor() {
		this.listeners = {};
		this.paused = true;
		this.currentTime = 0;
		this.volume = 1;
		this.muted = false;
		this.crossOrigin = undefined;
		this.preload = '';
		this.src = '';
		this.playCalls = 0;
		this.pauseCalls = 0;
		this.loadCalls = 0;
		FakeElement.created.push(this);
	}
	addEventListener(type, fn) {
		(this.listeners[type] ||= []).push(fn);
	}
	dispatch(type) {
		for (const fn of this.listeners[type] || []) fn();
	}
	play() {
		this.playCalls += 1;
		this.paused = false;
		return Promise.resolve();
	}
	pause() {
		this.pauseCalls += 1;
		this.paused = true;
	}
	load() {
		this.loadCalls += 1;
	}
	removeAttribute(name) {
		if (name === 'src') this.src = '';
	}
}
FakeElement.created = [];
globalThis.Audio = FakeElement; // what the engine constructs for a streamed track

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

class StreamContext extends FakeAudioContext {
	constructor() {
		super();
		this.mediaNodes = [];
	}
	createMediaElementSource(element) {
		const node = new FakeNode();
		node.element = element;
		this.mediaNodes.push(node);
		return node;
	}
}

function makeEngine(t) {
	FakeElement.created = [];
	const ctx = new StreamContext();
	const events = [];
	const engine = new AudioEngine({ createContext: () => ctx, clock: () => 1000 });
	for (const type of ['track', 'state', 'ended', 'buffering', 'error']) engine.on(type, (detail) => events.push({ type, detail }));
	t.after(() => engine.dispose());
	return { engine, ctx, events, last: () => FakeElement.created[FakeElement.created.length - 1] };
}

const track = (id) => ({ id, title: id, bpm: 120, firstBeat: 0 });
const bufferHandle = (id, seconds = 10) => AudioEngine.handle(track(id), new FakeBuffer(seconds));

test('a stream plays through the mix bus and reports its own position', (t) => {
	const { engine, ctx, events, last } = makeEngine(t);
	engine.play(AudioEngine.streamHandle(track('radio'), 'https://host/stream'));
	assert.equal(engine.streaming, true);
	assert.equal(engine.current.track.id, 'radio');
	assert.equal(last().src, 'https://host/stream');
	assert.equal(last().crossOrigin, 'anonymous');
	assert.equal(last().playCalls, 1);
	assert.equal(ctx.mediaNodes.length, 1);
	assert.ok(ctx.mediaNodes[0].outputs.includes(engine._graph.mix) === false && ctx.mediaNodes[0].outputs.length === 1, 'source → fade');
	assert.deepEqual(events.map((e) => e.type), ['track', 'buffering']);

	last().currentTime = 12.5;
	assert.equal(engine.position, 12.5);

	last().dispatch('waiting');
	last().dispatch('playing');
	assert.deepEqual(events.slice(-2).map((e) => e.type), ['buffering', 'state']);
	assert.equal(events.at(-1).detail, 'playing');
	assert.equal(engine.metrics.tapToAudibleMs, 0);

	// Nothing is scheduled ahead for a stream, and a buffer never cross-fades into one.
	engine.setNext(bufferHandle('next'));
	assert.equal(engine.next, null);
	assert.equal(engine.playing, true);
});

test('pause, resume and seek use the element; a live stream cannot be seeked', (t) => {
	const { engine, ctx, last } = makeEngine(t);
	engine.play(AudioEngine.streamHandle(track('episode'), 'https://host/ep.mp3'));
	engine.pause();
	assert.equal(last().pauseCalls, 1);
	assert.equal(last().paused, true);
	assert.ok(!ctx.log.includes('suspend'), 'the context keeps running for streams');
	engine.resume();
	assert.equal(last().playCalls, 2);
	engine.seek(42);
	assert.equal(last().currentTime, 42);

	engine.play(AudioEngine.streamHandle(track('live'), 'https://host/live', { live: true }));
	const live = last();
	live.currentTime = 7;
	engine.seek(100);
	assert.equal(live.currentTime, 7, 'a live stream has no timeline');
});

test('the end of a stream ends the track and lets go of the element', (t) => {
	const { engine, events, last } = makeEngine(t);
	engine.play(AudioEngine.streamHandle(track('episode'), 'https://host/ep.mp3'));
	const element = last();
	element.dispatch('ended');
	assert.equal(element.pauseCalls, 1, 'the finished element is torn down');
	assert.equal(element.src, '');
	assert.equal(engine.current, null);
	assert.equal(engine.streaming, false);
	assert.deepEqual(events.slice(-2).map((e) => e.type), ['ended', 'state']);
	assert.equal(events.at(-1).detail, 'idle');
});

test('a failing stream tries the next address, then plays directly, then gives up', (t) => {
	const { engine, events } = makeEngine(t);
	const handle = AudioEngine.streamHandle(track('archive'), 'https://node-a/file.mp3', { alternates: ['https://archive-a.org/download/file.mp3'] });
	engine.play(handle);
	assert.equal(engine.streamPath, 'bus');
	const first = FakeElement.created[0];
	first.dispatch('error');
	assert.equal(FakeElement.created.length, 2);
	assert.equal(FakeElement.created[1].src, 'https://archive-a.org/download/file.mp3');
	assert.equal(FakeElement.created[1].crossOrigin, 'anonymous');

	FakeElement.created[1].dispatch('error');
	assert.equal(FakeElement.created.length, 3, 'no CORS header: a third element plays straight to the output');
	assert.equal(FakeElement.created[2].src, 'https://node-a/file.mp3');
	assert.equal(FakeElement.created[2].crossOrigin, undefined);
	assert.equal(engine.streaming, true);
	assert.equal(engine._slots[0].direct, true);
	assert.equal(engine.streamPath, 'direct');

	FakeElement.created[2].dispatch('error');
	assert.equal(FakeElement.created[3].src, 'https://archive-a.org/download/file.mp3', 'the other address is still tried directly');
	assert.equal(FakeElement.created[3].crossOrigin, undefined);
	FakeElement.created[3].dispatch('error');
	assert.equal(events.at(-1).type, 'error');
	assert.match(events.at(-1).detail.message, /could not be played/);
});

test('a host without CORS is played through the relay, and is not asked again', (t) => {
	const { engine } = makeEngine(t);
	const relay = '/api/proxy?kind=audio&url=https%3A%2F%2Fnode-b%2Ffile.mp3';
	engine.play(AudioEngine.streamHandle(track('archive'), 'https://node-b/file.mp3', { relay, relayBytes: 8 * 1024 * 1024 }));
	assert.equal(FakeElement.created[0].src, 'https://node-b/file.mp3');
	assert.equal(FakeElement.created[0].crossOrigin, 'anonymous');
	FakeElement.created[0].dispatch('error');
	assert.equal(FakeElement.created.length, 2);
	assert.equal(FakeElement.created[1].src, relay, 'same-origin: the mix bus still applies');
	assert.equal(FakeElement.created[1].crossOrigin, 'anonymous');
	FakeElement.created[1].dispatch('playing');
	assert.equal(engine.streamPath, 'bus');
	assert.equal(engine.streaming, true);

	// The next stream from that host starts on the relay: no failed cross-origin read first.
	const before = FakeElement.created.length;
	engine.play(AudioEngine.streamHandle(track('archive2'), 'https://node-b/other.mp3', { relay: '/api/proxy?kind=audio&url=other', relayBytes: 1024 }));
	assert.equal(FakeElement.created.length, before + 1);
	assert.equal(FakeElement.created.at(-1).src, '/api/proxy?kind=audio&url=other');
	assert.equal(FakeElement.created.at(-1).crossOrigin, 'anonymous');
});

test('live radio and very large files are never pulled through the relay', (t) => {
	const { engine } = makeEngine(t);
	engine.play(AudioEngine.streamHandle(track('live'), 'https://node-c/stream', { live: true, relay: '/api/proxy?kind=audio&url=live' }));
	FakeElement.created[0].dispatch('error');
	assert.equal(FakeElement.created[1].src, 'https://node-c/stream');
	assert.equal(FakeElement.created[1].crossOrigin, undefined);

	engine.play(AudioEngine.streamHandle(track('long'), 'https://node-d/talk.mp3', { relay: '/api/proxy?kind=audio&url=long', relayBytes: 64 * 1024 * 1024 }));
	FakeElement.created[2].dispatch('error');
	assert.equal(FakeElement.created[3].src, 'https://node-d/talk.mp3');
	assert.equal(FakeElement.created[3].crossOrigin, undefined);
});

test('a podcast episode starts on the relay and is never asked cross-origin from its publisher', (t) => {
	const { engine, ctx } = makeEngine(t);
	const relay = '/api/proxy?kind=audio&url=https%3A%2F%2Fanchor.fm%2Fplay%2F1';
	engine.play(AudioEngine.streamHandle(track('episode'), 'https://anchor.fm/play/1', { episode: true, relay, relayBytes: 40 * 1024 * 1024 }));
	assert.equal(FakeElement.created.length, 1);
	assert.equal(FakeElement.created[0].src, relay, 'the publisher would refuse the cross-origin read');
	assert.equal(FakeElement.created[0].crossOrigin, 'anonymous');
	FakeElement.created[0].dispatch('playing');
	assert.equal(engine.streamPath, 'bus', 'the mix bus still applies');
	assert.equal(ctx.mediaNodes.length, 1);

	// The relay is down: the episode plays straight from the publisher, without a failed attempt.
	engine.play(AudioEngine.streamHandle(track('episode2'), 'https://anchor.fm/play/2', { episode: true, relay: '/api/proxy?kind=audio&url=2', relayBytes: 1024 }));
	FakeElement.created[1].dispatch('error');
	assert.equal(FakeElement.created.length, 3);
	assert.equal(FakeElement.created[2].src, 'https://anchor.fm/play/2');
	assert.equal(FakeElement.created[2].crossOrigin, undefined);
	assert.equal(engine.streamPath, 'direct');
	assert.equal(AudioEngine.crossOriginRefused('https://anchor.fm/play/2'), false, 'the publisher was never asked');

	// An episode too big for the relay goes straight to the publisher.
	engine.play(AudioEngine.streamHandle(track('long'), 'https://anchor.fm/play/3', { episode: true, relay: '/api/proxy?kind=audio&url=3', relayBytes: 64 * 1024 * 1024 }));
	assert.equal(FakeElement.created.length, 4);
	assert.equal(FakeElement.created[3].src, 'https://anchor.fm/play/3');
	assert.equal(FakeElement.created[3].crossOrigin, undefined);
});

test('a failed relay is not blamed on the publisher', (t) => {
	const { engine } = makeEngine(t);
	// A file that is already relayed (ccMixter): the relay is the first address.
	const relayed = '/api/proxy?kind=audio&url=https%3A%2F%2Fnode-g%2Ffile.mp3';
	engine.play(AudioEngine.streamHandle(track('ccmixter'), relayed, { relayed: true }));
	FakeElement.created[0].dispatch('error');
	assert.equal(FakeElement.created[1].src, relayed);
	assert.equal(FakeElement.created[1].crossOrigin, undefined);
	FakeElement.created[1].dispatch('playing');
	assert.equal(AudioEngine.crossOriginRefused('https://node-g/file.mp3'), false);
	assert.equal(AudioEngine.crossOriginRefused('/api/proxy?kind=audio&url=x'), false, 'nor is the app itself');

	// A host that refused the read itself is still remembered.
	engine.play(AudioEngine.streamHandle(track('archive'), 'https://node-e/file.mp3', { relay: '/api/proxy?kind=audio&url=node-e', relayBytes: 1024 }));
	FakeElement.created[2].dispatch('error'); // the host refused
	FakeElement.created[3].dispatch('error'); // the relay is down as well
	assert.equal(FakeElement.created[4].src, 'https://node-e/file.mp3');
	FakeElement.created[4].dispatch('playing');
	assert.equal(AudioEngine.crossOriginRefused('https://node-e/file.mp3'), true);
});

test('a decoded track after a stream starts normally; skipping to a stream starts it at once', async (t) => {
	const { engine, ctx } = makeEngine(t);
	engine.play(AudioEngine.streamHandle(track('radio'), 'https://host/stream'));
	const element = FakeElement.created[0];
	engine.play(bufferHandle('song'));
	assert.equal(engine.streaming, false);
	assert.equal(engine.current.track.id, 'song');
	await new Promise((resolve) => setTimeout(resolve, 90)); // the outgoing stream fades out first
	assert.equal(element.pauseCalls, 1, 'the old element is stopped');
	assert.equal(element.src, '');

	engine.skipTo(AudioEngine.streamHandle(track('radio2'), 'https://host/stream2'));
	assert.equal(engine.streaming, true);
	assert.equal(engine.current.track.id, 'radio2');
	assert.equal(ctx.sources.filter((s) => s.startCall).length, 1, 'the buffer source was not scheduled for a hand-over');
	assert.equal(engine.replace(bufferHandle('x')), false, 'there is no buffer to swap');
});
