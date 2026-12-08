// Audio features, loudness and the EQ reference mirror the Python implementation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkFeatureParity } from '../../src/lib/engines/parity.js';
import { analyzeFeatures, goldenPcm, integratedLufs, goldenLoudnessPcm, normalizationGainDb } from '../../src/lib/engines/featureMirror.js';
import { beatsFromGrid, estimateKey } from '../../src/lib/engines/beatDetect.js';

const golden = JSON.parse(readFileSync(new URL('../../public/catalog/golden_vectors.json', import.meta.url), 'utf8'));

test('feature / loudness / EQ mirror matches the Python golden vectors', () => {
	const result = checkFeatureParity(golden);
	assert.deepEqual(result.mismatches, []);
	assert.equal(result.ok, true);
});

test('golden signal: 120 BPM A major is detected as such', () => {
	const feat = analyzeFeatures(goldenPcm(), 11025);
	assert.ok(Math.abs(feat.bpm - 120) < 1, `bpm ${feat.bpm}`);
	assert.equal(feat.key, 9);
	assert.equal(feat.mode, 1);
	assert.equal(feat.features.instrumentalness, 1);
});

test('-20 LUFS test tone normalises to -14 LUFS', () => {
	const ch = goldenLoudnessPcm(golden.loudness.amplitude);
	const lufs = integratedLufs([ch, ch], 48000);
	assert.ok(Math.abs(lufs + 20) < 0.01, `lufs ${lufs}`);
	assert.ok(Math.abs(lufs + normalizationGainDb(lufs) + 14) < 0.01);
});

test('beat grid starts on the first beat and never leaves the track', () => {
	const beats = beatsFromGrid(0.5, 120, 4);
	assert.equal(beats[0], 0.5);
	assert.equal(beats[1], 1);
	assert.equal(beats[beats.length - 1], 3.5);
	assert.equal(beats.length, 7);
});

test('key estimation prefers the tonic triad', () => {
	const chroma = [0.3, 0.01, 0.02, 0.01, 0.25, 0.02, 0.01, 0.2, 0.01, 0.02, 0.01, 0.02];
	assert.deepEqual(estimateKey(chroma).key, 0);
	assert.equal(estimateKey(chroma).mode, 1);
});
