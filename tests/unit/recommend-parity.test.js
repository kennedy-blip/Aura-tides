// The offline JS recommendation engine must be bit-identical to the Python server engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRecommendationParity } from '../../src/lib/engines/parity.js';

const golden = JSON.parse(readFileSync(new URL('../../public/catalog/recommendation_golden.json', import.meta.url), 'utf8'));

test('recommend / radio / search mirror matches the Python golden vectors bit for bit', () => {
	const result = checkRecommendationParity(golden);
	assert.deepEqual(result.mismatches, []);
	assert.equal(result.ok, true);
	assert.equal(result.sections, 16);
});

test('golden vectors carry every section the Inspector shows', () => {
	for (const key of ['profile', 'recommend', 'radioTrack', 'dailyMixes', 'discoverWeekly', 'search', 'explain']) {
		assert.ok(golden.expected[key], `missing ${key}`);
	}
});
