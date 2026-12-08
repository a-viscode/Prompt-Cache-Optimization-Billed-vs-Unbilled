import test from 'node:test';
import assert from 'node:assert/strict';

import {
  orderSegments,
  estimateCost,
  createCacheGuard,
  createPrefixTracker,
  prefixFingerprint,
  stableStringify,
  COLLAPSE_CAUSES,
} from '../src/prompt-cache.js';

test('orderSegments puts every stable segment before every volatile one', () => {
  const segments = [
    { id: 'system', kind: 'stable', content: 'you are an agent' },
    { id: 'retrieved', kind: 'volatile', content: 'note about caching' },
    { id: 'tools', kind: 'stable', content: 'tool schemas' },
    { id: 'user', kind: 'volatile', content: 'hello' },
  ]

  const { ordered, prefix, tail } = orderSegments(segments)

  assert.deepEqual(prefix.map(s => s.id), ['system', 'tools'])
  assert.deepEqual(tail.map(s => s.id), ['retrieved', 'user'])
  assert.deepEqual(ordered.map(s => s.id), ['system', 'tools', 'retrieved', 'user'])
});

test('orderSegments preserves relative order inside each group', () => {
  const segments = [
    { id: 'a', kind: 'stable', content: '1' },
    { id: 'b', kind: 'stable', content: '2' },
    { id: 'c', kind: 'volatile', content: '3' },
    { id: 'd', kind: 'volatile', content: '4' },
  ]
  const { ordered } = orderSegments(segments)
  assert.deepEqual(ordered.map(s => s.id), ['a', 'b', 'c', 'd'])
});

test('orderSegments reports a volatile segment above a stable one', () => {
  const segments = [
    { id: 'retrieved', kind: 'volatile', content: 'changes every turn' },
    { id: 'system', kind: 'stable', content: 'you are an agent' },
  ]
  const { violations, ordered } = orderSegments(segments)

  assert.equal(violations.length, 1)
  assert.match(violations[0], /stable segment "system" followed volatile "retrieved"/)
  assert.deepEqual(ordered.map(s => s.id), ['system', 'retrieved'])
});

test('orderSegments drops malformed segments instead of throwing', () => {
  const segments = [
    null,
    { id: 'bad-kind', kind: 'other', content: 'x' },
    { id: 'no-content', kind: 'stable' },
    { id: 'ok', kind: 'stable', content: 'keep me' },
  ]
  const { ordered } = orderSegments(segments)
  assert.deepEqual(ordered.map(s => s.id), ['ok'])
});

test('orderSegments tolerates a non-array input', () => {
  assert.deepEqual(orderSegments(null).ordered, [])
  assert.deepEqual(orderSegments(undefined).prefix, [])
});

test('estimateCost reproduces the measured hour', () => {
  const usage = { hitTokens: 12_801_664, missTokens: 484_124, outputTokens: 21_684 };
  const rates = { hitRatePerMToken: 0.003, missRatePerMToken: 0.15, outputRatePerMToken: 0.6 };

  const { actual, noCache, savingRatio } = estimateCost(usage, rates)

  assert.ok(Math.abs(actual - 0.124034) < 1e-6, `actual was ${actual}`);
  assert.ok(Math.abs(noCache - 2.0058786) < 1e-6, `noCache was ${noCache}`);
  assert.ok(Math.abs(savingRatio - 0.9381648) < 1e-6, `ratio was ${savingRatio}`);
});

test('estimateCost treats rubbish values as zero rather than NaN', () => {
  const usage = { hitTokens: 'nonsense', missTokens: -5, outputTokens: Infinity };
  const rates = { hitRatePerMToken: 0.003, missRatePerMToken: 0.15, outputRatePerMToken: 0.6 };
  const { actual, noCache, savingRatio } = estimateCost(usage, rates);

  assert.equal(actual, 0);
  assert.equal(noCache, 0);
  assert.equal(savingRatio, 0);
});

test('the guard does not cry collapse on a cold first step', () => {
  const guard = createCacheGuard();
  const result = guard.observe({ hitTokens: 0, missTokens: 30_000 });
  assert.equal(result.collapse, false);
  assert.equal(result.ratio, 0);
});

test('the guard reports one collapse with causes, then stays quiet', () => {
  const guard = createCacheGuard({ threshold: 0.6, baseline: 0.9 });

  const warm = guard.observe({ hitTokens: 99_000, missTokens: 1_000 });
  assert.equal(warm.collapse, false);
  assert.ok(warm.ratio > 0.9);

  const dropped = guard.observe({ hitTokens: 10_000, missTokens: 90_000 });
  assert.equal(dropped.collapse, true);
  assert.deepEqual(dropped.causes, COLLAPSE_CAUSES);
  assert.ok(dropped.warmRatio > 0.9);

  const again = guard.observe({ hitTokens: 10_000, missTokens: 90_000 });
  assert.equal(again.collapse, false, 'must warn once per episode');
});

test('the guard re-arms after the ratio recovers', () => {
  const guard = createCacheGuard();

  guard.observe({ hitTokens: 99_000, missTokens: 1_000 });   // warm
  assert.equal(guard.observe({ hitTokens: 1_000, missTokens: 99_000 }).collapse, true);
  guard.observe({ hitTokens: 99_000, missTokens: 1_000 });   // recovered
  assert.equal(guard.observe({ hitTokens: 1_000, missTokens: 99_000 }).collapse, true);
});

test('the guard ignores steps with no cacheable tokens', () => {
  const guard = createCacheGuard();
  assert.deepEqual(guard.observe({ hitTokens: 0, missTokens: 0 }), {
    ratio: 0,
    collapse: false,
    warmRatio: 0,
    causes: [],
    contextTokens: 0,
    costPerStep: null,
    bloat: false,
    bloatCauses: [],
  });
});

test('the guard reports the size of the context, not just the ratio', () => {
  const guard = createCacheGuard();
  const result = guard.observe({ hitTokens: 99_000, missTokens: 1_000, outputTokens: 500 });
  assert.equal(result.contextTokens, 100_000);
  assert.equal(result.costPerStep, null, 'no rates, no cost estimate');
});

test('the guard alerts once when the context bloats, and re-arms under the ceiling', () => {
  const guard = createCacheGuard({ maxContextTokens: 200_000 });
  const bloated = { hitTokens: 990_000, missTokens: 10_000 };

  const under = guard.observe({ hitTokens: 99_000, missTokens: 1_000 });
  assert.equal(under.bloat, false);

  const over = guard.observe(bloated);
  assert.equal(over.bloat, true);
  assert.equal(over.collapse, false, 'a big warm step is not a ratio collapse');
  assert.equal(over.bloatCauses.length, 1);
  assert.match(over.bloatCauses[0], /1000000 tokens exceeds the 200000-token ceiling/);

  assert.equal(guard.observe(bloated).bloat, false, 'one alert per episode');

  guard.observe({ hitTokens: 99_000, missTokens: 1_000 });      // back under
  assert.equal(guard.observe(bloated).bloat, true);
});

test('the guard can alert on the cost of a single step', () => {
  const rates = { hitRatePerMToken: 0.003, missRatePerMToken: 0.15, outputRatePerMToken: 0.6 };
  const guard = createCacheGuard({ maxCostPerStep: 0.05, rates });

  const cheap = guard.observe({ hitTokens: 100_000, missTokens: 1_000, outputTokens: 500 });
  assert.equal(cheap.bloat, false);
  assert.ok(cheap.costPerStep > 0 && cheap.costPerStep < 0.05);

  const dear = guard.observe({ hitTokens: 200_000, missTokens: 400_000, outputTokens: 2_000 });
  assert.equal(dear.bloat, true);
  assert.ok(dear.costPerStep > 0.05);
  assert.match(dear.bloatCauses[0], /step cost .* exceeds the 0.05 ceiling/);
});

test('a collapse and a bloat can be reported on the same step', () => {
  const guard = createCacheGuard({ maxContextTokens: 50_000 });
  const warm = guard.observe({ hitTokens: 9_000, missTokens: 1_000 });  // warm, small
  assert.equal(warm.bloat, false);
  const both = guard.observe({ hitTokens: 1_000, missTokens: 99_000 }); // cold and huge
  assert.equal(both.collapse, true);
  assert.equal(both.bloat, true);
});

test('prefixFingerprint is content-addressed and ignores segment ids', () => {
  const a = [{ id: 'system', kind: 'stable', content: 'same bytes' }];
  const b = [{ id: 'renamed', kind: 'stable', content: 'same bytes' }];
  const c = [{ id: 'system', kind: 'stable', content: 'same bytez' }];

  assert.equal(prefixFingerprint(a), prefixFingerprint(b));
  assert.notEqual(prefixFingerprint(a), prefixFingerprint(c));
  assert.match(prefixFingerprint(a), /^[0-9a-f]{16}$/);
});

test('orderSegments reports the hash of the prefix it produced', () => {
  const { prefixHash, prefix } = orderSegments([
    { id: 'system', kind: 'stable', content: 'you are an agent' },
    { id: 'user', kind: 'volatile', content: 'hello' },
  ]);
  assert.equal(prefixHash, prefixFingerprint(prefix));
});

test('the prefix tracker is quiet while the prefix is byte-stable', () => {
  const tracker = createPrefixTracker();
  const prefix = () => [
    { id: 'system', kind: 'stable', content: 'you are an agent' },
    { id: 'tools', kind: 'stable', content: 'tool schemas' },
  ];

  const first = tracker.observe(prefix());
  assert.equal(first.kind, 'first');
  assert.equal(first.changed, false);

  const again = tracker.observe(prefix());
  assert.equal(again.kind, 'unchanged');
  assert.equal(again.changed, false);
  assert.equal(again.reprimedChars, 0);
});

test('the prefix tracker names an appended segment and what it costs', () => {
  const tracker = createPrefixTracker();
  tracker.observe([{ id: 'system', kind: 'stable', content: 'you are an agent' }]);

  const grown = tracker.observe([
    { id: 'system', kind: 'stable', content: 'you are an agent' },
    { id: 'style-guide', kind: 'stable', content: 'use sentence case' },
  ]);

  assert.equal(grown.kind, 'grew');
  assert.equal(grown.changed, true);
  assert.deepEqual(grown.added, ['style-guide']);
  assert.deepEqual(grown.removed, []);
  assert.equal(grown.commonPrefixChars, 'you are an agent'.length);
  assert.equal(grown.reprimedChars, '\nuse sentence case'.length);
  assert.ok(grown.charDelta > 0);
});

test('the prefix tracker measures how much of a mid-prefix edit survives', () => {
  const tracker = createPrefixTracker();
  const before = 'you are an agent.\nuse sentence case.\nbe brief.';
  tracker.observe([{ id: 'system', kind: 'stable', content: before }]);

  const edited = before.replace('sentence case', 'title case');
  const result = tracker.observe([{ id: 'system', kind: 'stable', content: edited }]);

  assert.equal(result.kind, 'rewritten');
  assert.equal(result.commonPrefixChars, 'you are an agent.\nuse '.length);
  assert.equal(result.reprimedChars, edited.length - result.commonPrefixChars);
});

test('the prefix tracker notices a shrunken prefix', () => {
  const tracker = createPrefixTracker();
  tracker.observe([
    { id: 'system', kind: 'stable', content: 'a' },
    { id: 'extra', kind: 'stable', content: 'b' },
  ]);
  const shrank = tracker.observe([{ id: 'system', kind: 'stable', content: 'a' }]);
  assert.equal(shrank.kind, 'shrank');
  assert.deepEqual(shrank.removed, ['extra']);
});

test('stableStringify ignores object key insertion order at every depth', () => {
  const schema = { name: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } };
  const rebuilt = {
    parameters: { properties: { path: { type: 'string' } }, type: 'object' },
    name: 'read',
  };

  assert.equal(stableStringify(schema), stableStringify(rebuilt));
  assert.notEqual(JSON.stringify(schema) === JSON.stringify(rebuilt), true);
});

test('stableStringify keeps array order and matches JSON semantics', () => {
  assert.equal(stableStringify([3, 1, 2]), '[3,1,2]');
  assert.deepEqual(JSON.parse(stableStringify([3, 1, 2])), [3, 1, 2]);

  const messy = { b: undefined, a: () => 1, n: NaN, i: Infinity, d: new Date(0) };
  assert.deepEqual(JSON.parse(stableStringify(messy)), JSON.parse(JSON.stringify(messy)));
});

test('stableStringify of a parsed value round-trips through JSON', () => {
  const value = { z: 1, a: [true, null, 'x'], nested: { y: 2, x: 3 } };
  assert.deepEqual(JSON.parse(stableStringify(value)), value);
});
