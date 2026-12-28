/**
 * Offline verification for dsh-compaction-tuner's config merge.
 *
 * Zero dependencies: plain node:assert. Run with `npm test` or
 * `node budget.test.mjs`. The dsh-domain mirrors below are transcribed from
 * the installed @deepseek-ai/dsh-compaction-basic 0.4.0 (resolveConfig's
 * load-time validation) so the injected values can be checked offline.
 */
import assert from 'node:assert/strict';
import {
  COMPACTION_BASIC,
  DEFAULT_HEADROOM_TOKENS,
  DEFAULT_RATIO,
  MAX_RATIO,
  MIN_RATIO,
  injectPolicy,
  plainValue,
  unwrapHeadroom,
  unwrapRatio,
} from './budget.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

// ---------------------------------------------------------------- unwraps

check('unwrapRatio accepts [0.5, 0.98] and rejects outside', () => {
  assert.equal(unwrapRatio(0.5), 0.5);
  assert.equal(unwrapRatio(0.98), 0.98);
  assert.equal(unwrapRatio(0.9), 0.9);
  assert.equal(unwrapRatio(0.49), undefined);
  assert.equal(unwrapRatio(0.99), undefined);
  assert.equal(unwrapRatio(0), undefined);
  assert.equal(unwrapRatio(1), undefined);
  assert.equal(unwrapRatio(NaN), undefined);
  assert.equal(unwrapRatio(Infinity), undefined);
  assert.equal(unwrapRatio('0.8'), undefined);
  assert.equal(unwrapRatio(undefined), undefined);
  assert.equal(unwrapRatio(null), undefined);
  // A volatile settings handle is unwrapped like the Loader commits it.
  assert.equal(unwrapRatio({ get: () => 0.6 }), 0.6);
  assert.equal(unwrapRatio({ get: () => 0.3 }), undefined);
  assert.equal(DEFAULT_RATIO, 0.9);
  assert.ok(DEFAULT_RATIO >= MIN_RATIO && DEFAULT_RATIO <= MAX_RATIO);
});

check('unwrapHeadroom accepts non-negative integers only and unwraps handles', () => {
  assert.equal(unwrapHeadroom(0), 0);
  assert.equal(unwrapHeadroom(1), 1);
  assert.equal(unwrapHeadroom(8), 8);
  assert.equal(unwrapHeadroom(32768), 32768);
  assert.equal(unwrapHeadroom(-1), undefined);
  assert.equal(unwrapHeadroom(1.5), undefined);
  assert.equal(unwrapHeadroom(NaN), undefined);
  assert.equal(unwrapHeadroom('32768'), undefined);
  assert.equal(unwrapHeadroom(undefined), undefined);
  assert.equal(unwrapHeadroom(null), undefined);
  assert.equal(unwrapHeadroom({ get: () => 4096 }), 4096);
  assert.equal(unwrapHeadroom({ get: () => -1 }), undefined);
  assert.equal(DEFAULT_HEADROOM_TOKENS, 32768);
});

check('plainValue unwraps volatile handles and passes everything else through', () => {
  assert.equal(plainValue({ get: () => 7 }), 7);
  assert.equal(plainValue(7), 7);
  assert.equal(plainValue(undefined), undefined);
  assert.equal(plainValue(null), null);
  assert.equal(plainValue('x'), 'x');
});

check('the defaults match dsh-compaction-basic 0.4.0 native defaults', () => {
  // dsh 0.4.0-rc.1 config.ts: DEFAULT_THRESHOLD_RATIO = 0.9,
  // DEFAULT_HEADROOM_TOKENS = 32768.
  assert.equal(DEFAULT_RATIO, 0.9);
  assert.equal(DEFAULT_HEADROOM_TOKENS, 32768);
});

// ---------------------------------------------------------------- injection

check('injectPolicy fills both top-level fields when the row leaves them unset', () => {
  assert.deepEqual(injectPolicy(undefined, 0.7, 4096), {
    thresholdRatio: 0.7,
    headroomTokens: 4096,
  });
  assert.deepEqual(injectPolicy({}, 0.7, 4096), {
    thresholdRatio: 0.7,
    headroomTokens: 4096,
  });
});

check('injectPolicy never touches a preset-explicit field', () => {
  assert.deepEqual(injectPolicy({ thresholdRatio: 0.8 }, 0.7, 4096), {
    thresholdRatio: 0.8,
    headroomTokens: 4096,
  });
  assert.deepEqual(injectPolicy({ headroomTokens: 1000 }, 0.7, 4096), {
    thresholdRatio: 0.7,
    headroomTokens: 1000,
  });
  // Both explicit: nothing would change.
  assert.equal(injectPolicy({ thresholdRatio: 0.8, headroomTokens: 1000 }, 0.7, 4096), null);
});

check('injectPolicy returns null when nothing would change', () => {
  assert.equal(injectPolicy({ thresholdRatio: 0.8, headroomTokens: 1000 }, 0.7, 4096), null);
});

check('injectPolicy leaves a field alone when its knob injects nothing', () => {
  assert.deepEqual(injectPolicy(undefined, undefined, 4096), { headroomTokens: 4096 });
  assert.deepEqual(injectPolicy(undefined, 0.7, undefined), { thresholdRatio: 0.7 });
  assert.equal(injectPolicy(undefined, undefined, undefined), null);
  assert.equal(injectPolicy({}, undefined, undefined), null);
});

check('injectPolicy preserves unrelated row config and never writes modelPolicies', () => {
  const merged = injectPolicy(
    { auto: false, modelPolicies: [{ provider: 'p', model: 'm' }] },
    0.7,
    4096,
  );
  assert.equal(merged.auto, false);
  assert.deepEqual(merged.modelPolicies, [{ provider: 'p', model: 'm' }]);
  assert.equal(merged.thresholdRatio, 0.7);
  assert.equal(merged.headroomTokens, 4096);
});

check('injectPolicy treats a non-undefined explicit value as literal presence', () => {
  // dsh's internal fallbacks (maxTokens following headroom, etc.) are not
  // explicit; only the two knob fields are read here, by literal presence.
  assert.deepEqual(injectPolicy({ headroomTokens: 0 }, 0.7, 4096), {
    thresholdRatio: 0.7,
    headroomTokens: 0,
  });
});

// ---------------------------------------------------------------- dsh domains

check('injected values stay inside dsh-compaction-basic 0.4.0 load-time domains', () => {
  // Mirror of dsh config.ts validatePolicy: thresholdRatio finite in (0, 1],
  // headroomTokens a non-negative integer.
  for (const ratio of [MIN_RATIO, 0.65, 0.8, DEFAULT_RATIO, MAX_RATIO]) {
    for (const headroom of [0, 1, 8, 4096, DEFAULT_HEADROOM_TOKENS]) {
      const merged = injectPolicy(undefined, ratio, headroom);
      assert.ok(
        Number.isFinite(merged.thresholdRatio) &&
          merged.thresholdRatio > 0 &&
          merged.thresholdRatio <= 1,
        `ratio ${merged.thresholdRatio} outside dsh (0, 1]`,
      );
      assert.ok(
        Number.isInteger(merged.headroomTokens) && merged.headroomTokens >= 0,
        `headroom ${merged.headroomTokens} outside dsh non-negative integers`,
      );
    }
  }
});

check('the interception targets the compaction-basic row name', () => {
  assert.equal(COMPACTION_BASIC, '@deepseek-ai/dsh-compaction-basic');
});

console.log(`\n${passed} checks passed`);
