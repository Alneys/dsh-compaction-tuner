/**
 * Offline verification for dsh-compaction-tuner's budget model.
 *
 * Zero dependencies: plain node:assert. Run with `npm test` or
 * `node budget.test.mjs`. The dsh-semantics mirrors below are transcribed
 * from the installed @deepseek-ai/dsh-compaction-basic (resolveConfig /
 * resolveCompactSpec) so injected configs can be checked offline.
 */
import assert from 'node:assert/strict';
import {
  buildInventory,
  computeBudget,
  injectPolicy,
  readInventory,
  unwrapRatio,
  unwrapRowRatio,
  unwrapSummaryMax,
  DEFAULT_RATIO,
  HEADROOM_TOKENS,
  MAX_RATIO,
  MIN_RATIO,
  SUMMARY_DEFAULT_WINDOW_SHARE,
} from './budget.js';

const DEFAULT_RETAIN_RATIO = 0.16;
const floor = Math.floor;

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

/** Mirror of dsh resolveConfig's load-time retention validation. */
function assertLoadsLikeDsh(merged) {
  const thresholdRatio = merged.thresholdRatio ?? 0.8;
  const retainRatio = merged.retainRatio ?? DEFAULT_RETAIN_RATIO;
  assert.ok(
    retainRatio < thresholdRatio,
    `retainRatio ${retainRatio} must be < thresholdRatio ${thresholdRatio}`,
  );
}

/** Mirror of dsh resolveCompactSpec for one route; asserts its internal guards. */
function specFor(merged, provider, model, contextWindow, runtimeReserved) {
  const override =
    (merged.modelPolicies ?? []).find((p) => p.provider === provider && p.model === model) ?? {};
  const headroomTokens = override.headroomTokens ?? merged.headroomTokens ?? 65536;
  const ratio = override.thresholdRatio ?? merged.thresholdRatio ?? 0.8;
  const messageBudget = contextWindow - runtimeReserved;
  assert.ok(messageBudget > 0, 'messageBudget must be positive');
  const pressureBudget = messageBudget - headroomTokens;
  assert.ok(pressureBudget > 0, 'pressureBudget must be positive');
  const threshold = floor(Math.min(contextWindow * ratio, pressureBudget));
  const retainTokens = floor(messageBudget * (merged.retainRatio ?? DEFAULT_RETAIN_RATIO));
  assert.ok(retainTokens < threshold, 'retainTokens must be below the threshold');
  return { threshold, headroomTokens, ratio };
}

// ---------------------------------------------------------------- bounds

check('unwrapRatio accepts [0.5, 0.98] and rejects outside', () => {
  assert.equal(unwrapRatio(0.5), 0.5);
  assert.equal(unwrapRatio(0.98), 0.98);
  assert.equal(unwrapRatio(0.8), 0.8);
  assert.equal(unwrapRatio(0.49), undefined);
  assert.equal(unwrapRatio(0.99), undefined);
  assert.equal(unwrapRatio(0.16), undefined);
  assert.equal(unwrapRatio(1), undefined);
  assert.equal(unwrapRatio(NaN), undefined);
  assert.equal(unwrapRatio('0.8'), undefined);
  assert.equal(unwrapRatio(undefined), undefined);
  assert.equal(unwrapRatio(null), undefined);
  assert.equal(unwrapRatio({ get: () => 0.6 }), 0.6);
  assert.equal(unwrapRatio({ get: () => 0.3 }), undefined);
  assert.equal(DEFAULT_RATIO, 0.85);
  assert.ok(DEFAULT_RATIO >= MIN_RATIO && DEFAULT_RATIO <= MAX_RATIO);
});

check('unwrapRowRatio keeps dsh (0, 1] domain and unwraps handles', () => {
  assert.equal(unwrapRowRatio(0.05), 0.05);
  assert.equal(unwrapRowRatio(1), 1);
  assert.equal(unwrapRowRatio(0), undefined);
  assert.equal(unwrapRowRatio(1.0001), undefined);
  assert.equal(unwrapRowRatio({ get: () => 0.9 }), 0.9);
});

check('unwrapSummaryMax accepts positive integers only and unwraps handles', () => {
  assert.equal(unwrapSummaryMax(32768), 32768);
  assert.equal(unwrapSummaryMax(1), 1);
  assert.equal(unwrapSummaryMax(0), undefined);
  assert.equal(unwrapSummaryMax(-5), undefined);
  assert.equal(unwrapSummaryMax(1.5), undefined);
  assert.equal(unwrapSummaryMax(NaN), undefined);
  assert.equal(unwrapSummaryMax('32768'), undefined);
  assert.equal(unwrapSummaryMax(undefined), undefined);
  assert.equal(unwrapSummaryMax(null), undefined);
  assert.equal(unwrapSummaryMax({ get: () => 8192 }), 8192);
  assert.equal(unwrapSummaryMax({ get: () => 0 }), undefined);
});

// ---------------------------------------------------------------- budgets

check(
  'computeBudget: constant headroom plus max(summaryMaxTokens, modelMaxOutput) or the window-share default',
  () => {
    assert.equal(SUMMARY_DEFAULT_WINDOW_SHARE, 0.125);
    assert.equal(HEADROOM_TOKENS, 8);
    // Both unset → the window share of the context window.
    assert.deepEqual(computeBudget(262144, 0, undefined), { headroomTokens: 8, maxTokens: 32768 });
    assert.deepEqual(computeBudget(32768, 0, undefined), { headroomTokens: 8, maxTokens: 4096 });
    assert.deepEqual(computeBudget(65536, 0, undefined), { headroomTokens: 8, maxTokens: 8192 });
    assert.deepEqual(computeBudget(131072, 0, undefined), { headroomTokens: 8, maxTokens: 16384 });
    // Declared model maximum output alone.
    assert.deepEqual(computeBudget(262144, 8192, undefined), {
      headroomTokens: 8,
      maxTokens: 8192,
    });
    // Configured summary length alone.
    assert.deepEqual(computeBudget(262144, 0, 12345), { headroomTokens: 8, maxTokens: 12345 });
    // The larger of the two wins.
    assert.deepEqual(computeBudget(262144, 8192, 4096), { headroomTokens: 8, maxTokens: 8192 });
    assert.deepEqual(computeBudget(262144, 4096, 65536), { headroomTokens: 8, maxTokens: 65536 });
    // Headroom is the constant for every input: the stock 65536 is what the fix removes.
    for (const [cw, out, sum] of [
      [262144, 0, undefined],
      [32768, 8192, 4096],
      [1048576, 0, undefined],
      [131072, 65536, 131072],
    ]) {
      assert.equal(computeBudget(cw, out, sum).headroomTokens, HEADROOM_TOKENS);
    }
  },
);

check(
  'the constant headroom keeps the trigger point at the largest legal value at every ratio',
  () => {
    const inventory = [
      { provider: 'p', model: 'free', contextWindow: 262144, modelMaxTokens: 0, maxOutput: 0 },
      {
        provider: 'p',
        model: 'reserved',
        contextWindow: 65536,
        modelMaxTokens: 16384,
        maxOutput: 16384,
      },
    ];
    for (const ratio of [0.5, 0.65, 0.8, 0.9, 0.98]) {
      const merged = injectPolicy(undefined, inventory, ratio, undefined);
      assertLoadsLikeDsh(merged);
      for (const route of inventory) {
        const messageBudget = route.contextWindow - route.modelMaxTokens;
        const spec = specFor(
          merged,
          route.provider,
          route.model,
          route.contextWindow,
          route.modelMaxTokens,
        );
        assert.equal(spec.headroomTokens, HEADROOM_TOKENS, `ratio=${ratio} model=${route.model}`);
        // dsh's min(): the ratio term whenever the pressure budget allows it,
        // otherwise the pressure budget — never above floor(window × ratio).
        const expected = floor(
          Math.min(route.contextWindow * ratio, messageBudget - HEADROOM_TOKENS),
        );
        assert.equal(spec.threshold, expected, `ratio=${ratio} model=${route.model}`);
        assert.ok(
          spec.threshold <= floor(route.contextWindow * ratio),
          `ratio=${ratio} model=${route.model}: trigger above the configured share`,
        );
        // The trigger point plus the model maximum output stays one headroom below the window.
        assert.ok(
          spec.threshold + route.modelMaxTokens <= route.contextWindow - HEADROOM_TOKENS,
          `ratio=${ratio} model=${route.model}: trigger + model maximum output exceeds the window`,
        );
        // The ratio term binds exactly when the pressure budget reaches its share.
        if (messageBudget - HEADROOM_TOKENS >= floor(route.contextWindow * ratio)) {
          assert.equal(
            spec.threshold,
            floor(route.contextWindow * ratio),
            `ratio=${ratio} model=${route.model}: ratio term should decide`,
          );
        }
      }
    }
  },
);

// ---------------------------------------------------------------- injectPolicy

check('injectPolicy fills the constant headroom and the formula cap per route', () => {
  const inventory = [
    { provider: 'p', model: 'm', contextWindow: 262144, modelMaxTokens: 32768, maxOutput: 32768 },
  ];
  const merged = injectPolicy(undefined, inventory, 0.8, undefined);
  assert.equal(merged.thresholdRatio, 0.8);
  const entry = merged.modelPolicies[0];
  assert.equal(entry.headroomTokens, HEADROOM_TOKENS);
  assert.equal(entry.maxTokens, 32768);
  const spec = specFor(merged, 'p', 'm', 262144, 32768);
  // floor(0.8 × 262144) = 209715 ≤ messageBudget 229376 − 8: the ratio decides.
  assert.equal(spec.threshold, 209715);
});

check('injectPolicy sizes the cap from the configured summary length and the route output', () => {
  const inventory = [
    { provider: 'p', model: 'small', contextWindow: 262144, modelMaxTokens: 2048, maxOutput: 2048 },
    {
      provider: 'p',
      model: 'declared',
      contextWindow: 262144,
      modelMaxTokens: 8192,
      maxOutput: 8192,
    },
    {
      provider: 'p',
      model: 'capability',
      contextWindow: 262144,
      modelMaxTokens: 0,
      maxOutput: 16384,
    },
    { provider: 'p', model: 'unknown', contextWindow: 262144, modelMaxTokens: 0, maxOutput: 0 },
    { provider: 'p', model: 'half-window', contextWindow: 131072, modelMaxTokens: 0, maxOutput: 0 },
  ];
  const merged = injectPolicy(undefined, inventory, 0.8, 4096);
  const byKey = new Map(merged.modelPolicies.map((entry) => [entry.model, entry]));
  assert.equal(byKey.get('small').maxTokens, 4096); // the configured length wins
  assert.equal(byKey.get('declared').maxTokens, 8192); // the route output wins
  assert.equal(byKey.get('capability').maxTokens, 16384); // catalog capability, no config
  assert.equal(byKey.get('unknown').maxTokens, 4096); // config alone
  assert.equal(byKey.get('half-window').maxTokens, 4096); // config beats the window-share default
  const unset = injectPolicy(undefined, inventory, 0.8, undefined);
  const unsetByKey = new Map(unset.modelPolicies.map((entry) => [entry.model, entry]));
  // Both unset → the window share: 256K × 0.125 reproduces the old flat 32768.
  assert.equal(unsetByKey.get('unknown').maxTokens, 32768);
  assert.equal(unsetByKey.get('half-window').maxTokens, 16384); // the default scales with the window
});

check('injectPolicy respects top-level explicit values at both levels', () => {
  const inventory = [
    { provider: 'p', model: 'm', contextWindow: 262144, modelMaxTokens: 32768, maxOutput: 32768 },
  ];
  // Both top-level budgets explicit → the route gets no entry.
  const both = injectPolicy({ headroomTokens: 1000, maxTokens: 2000 }, inventory, 0.8, undefined);
  assert.equal(both.modelPolicies, undefined);
  assert.equal(both.thresholdRatio, 0.8);
  // Only headroom explicit → the entry carries maxTokens only (the formula cap).
  const half = injectPolicy({ headroomTokens: 1000 }, inventory, 0.8, undefined);
  assert.equal(half.modelPolicies[0].maxTokens, 32768);
  assert.equal(half.modelPolicies[0].headroomTokens, undefined);
  // Only maxTokens explicit → the entry carries headroomTokens only (the constant).
  const other = injectPolicy({ maxTokens: 2000 }, inventory, 0.8, undefined);
  assert.equal(other.modelPolicies[0].headroomTokens, HEADROOM_TOKENS);
  assert.equal(other.modelPolicies[0].maxTokens, undefined);
});

check('injectPolicy keeps an entry explicit ratio and fills the budgets beside it', () => {
  const inventory = [
    { provider: 'p', model: 'm', contextWindow: 262144, modelMaxTokens: 32768, maxOutput: 32768 },
  ];
  const merged = injectPolicy(
    { modelPolicies: [{ provider: 'p', model: 'm', thresholdRatio: 0.95 }] },
    inventory,
    0.8,
    undefined,
  );
  const entry = merged.modelPolicies[0];
  assert.equal(entry.thresholdRatio, 0.95); // the author's value stays untouched
  assert.equal(entry.headroomTokens, HEADROOM_TOKENS); // the budgets no longer depend on any ratio
  assert.equal(entry.maxTokens, 32768);
  assert.equal(merged.thresholdRatio, 0.8); // top level filled with the plugin ratio
  assertLoadsLikeDsh(merged);
  const spec = specFor(merged, 'p', 'm', 262144, 32768);
  // At 0.95 the pressure budget decides: floor(min(249036.8, 229368)) = 229368.
  assert.equal(spec.threshold, 229368);
});

check('injectPolicy leaves guarded routes alone', () => {
  const inventory = [
    { provider: 'p', model: 'ok', contextWindow: 262144, modelMaxTokens: 32768, maxOutput: 32768 },
    { provider: 'q', model: 'over', contextWindow: 8192, modelMaxTokens: 16384, maxOutput: 16384 }, // model maximum output exhausts the window
  ];
  const merged = injectPolicy(undefined, inventory, 0.8, undefined);
  const byKey = new Map(
    merged.modelPolicies.map((entry) => [`${entry.provider}/${entry.model}`, entry]),
  );
  assert.equal(byKey.get('p/ok').headroomTokens, HEADROOM_TOKENS);
  assert.equal(byKey.get('p/ok').maxTokens, 32768);
  assert.ok(!byKey.has('q/over'), 'a non-positive pressure budget leaves the route alone');
  assert.equal(merged.thresholdRatio, 0.8);
});

check('the skip guard mirrors dsh pressure-budget positivity (message budget − headroom)', () => {
  const inventory = [
    { provider: 'p', model: 'edge', contextWindow: 102, modelMaxTokens: 94, maxOutput: 0 }, // 102 − 94 − 8 = 0 → skipped
    { provider: 'p', model: 'tuned', contextWindow: 102, modelMaxTokens: 92, maxOutput: 0 }, // 102 − 92 − 8 = 2 → tuned
  ];
  const merged = injectPolicy(undefined, inventory, 0.8, undefined);
  const byKey = new Map(merged.modelPolicies.map((entry) => [entry.model, entry]));
  assert.ok(!byKey.has('edge'), 'a non-positive pressure budget leaves the route alone');
  assert.equal(byKey.get('tuned').headroomTokens, HEADROOM_TOKENS);
  assert.equal(byKey.get('tuned').maxTokens, 12); // floor(102 × 0.125)
});

check('injectPolicy skips routes whose window-share default floors below one token', () => {
  const inventory = [
    { provider: 'p', model: 'tiny', contextWindow: 4, modelMaxTokens: 0, maxOutput: 0 },
  ];
  const merged = injectPolicy(undefined, inventory, 0.8, undefined);
  // 4 − 0 − 8 ≤ 0 already skips it; floor(4 × 0.125) = 0 < 1 would too.
  assert.equal(merged.modelPolicies, undefined);
  assert.equal(merged.thresholdRatio, 0.8);
});

// ---------------------------------------------------------------- inventory

check('buildInventory reads declared entries with the window chain', () => {
  const { routes, skipped } = buildInventory(
    [
      {
        provider: 'p',
        profile: {
          models: [
            { id: 'm1', contextWindow: 65536, maxTokens: 8192 },
            { id: 'm2', contextWindow: 131072 },
          ],
        },
      },
    ],
    null,
  );
  assert.deepEqual(routes, [
    { provider: 'p', model: 'm1', contextWindow: 65536, modelMaxTokens: 8192, maxOutput: 8192 },
    { provider: 'p', model: 'm2', contextWindow: 131072, modelMaxTokens: 0, maxOutput: 0 },
  ]);
  assert.equal(skipped.length, 0);
});

check(
  'buildInventory enumerates the catalog, merges overrides, and falls back to capability',
  () => {
    const catalog = {
      getBuiltinModels: (provider) =>
        provider === 'p'
          ? [
              { id: 'c1', contextWindow: 100000, maxTokens: 16384 },
              { id: 'c2', contextWindow: 32768, maxTokens: 4096 },
            ]
          : [],
    };
    const { routes } = buildInventory(
      [{ provider: 'p', profile: { modelOverrides: { c1: { maxTokens: 4096 } } } }],
      catalog,
    );
    assert.deepEqual(routes, [
      // The declaration (override) wins over the catalog capability for both fields.
      { provider: 'p', model: 'c1', contextWindow: 100000, modelMaxTokens: 4096, maxOutput: 4096 },
      // No declaration: the reservation is 0, the capability sizes the summary cap.
      { provider: 'p', model: 'c2', contextWindow: 32768, modelMaxTokens: 0, maxOutput: 4096 },
    ]);
  },
);

check('buildInventory falls back through defaultContextWindow then 1e6', () => {
  const catalog = { getBuiltinModels: () => [] };
  const { routes: withDefault } = buildInventory(
    [{ provider: 'p', profile: { defaultContextWindow: 200000, models: [{ id: 'm' }] } }],
    catalog,
  );
  assert.equal(withDefault[0].contextWindow, 200000);
  const { routes: withMillion } = buildInventory(
    [{ provider: 'p', profile: { models: [{ id: 'm' }] } }],
    catalog,
  );
  assert.equal(withMillion[0].contextWindow, 1e6);
});

check('buildInventory skips instead of guessing without a catalog', () => {
  const { routes, skipped } = buildInventory(
    [{ provider: 'p', profile: { models: [{ id: 'm1', contextWindow: 65536 }, { id: 'm2' }] } }],
    null,
  );
  assert.deepEqual(routes, [
    { provider: 'p', model: 'm1', contextWindow: 65536, modelMaxTokens: 0, maxOutput: 0 },
  ]);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].model, 'm2');
  assert.match(skipped[0].reason, /catalog unavailable/);
});

check('buildInventory lets a later source override an earlier provider', () => {
  const { routes } = buildInventory(
    [
      { provider: 'p', profile: { models: [{ id: 'm', contextWindow: 65536 }] } },
      { provider: 'p', profile: { models: [{ id: 'm', contextWindow: 131072 }] } },
    ],
    null,
  );
  assert.equal(routes.length, 1);
  assert.equal(routes[0].contextWindow, 131072);
});

check('buildInventory survives a throwing catalog', () => {
  const catalog = {
    getBuiltinModels: () => {
      throw new Error('boom');
    },
  };
  const { routes, skipped } = buildInventory(
    [{ provider: 'p', profile: { models: [{ id: 'm', contextWindow: 65536 }] } }],
    catalog,
  );
  assert.equal(routes.length, 1); // the declared entry still sizes
  assert.equal(routes[0].maxOutput, 0); // no catalog capability to fall back to
  assert.equal(skipped.length, 0);
});

// ---------------------------------------------------------------- readInventory

check('readInventory collects dict and flat provider rows', () => {
  const warnings = [];
  const ctx = {
    get: () => ({
      entries: () => [
        {
          options: {
            name: '@deepseek-ai/dsh-llm-pi-ai',
            config: {
              providers: { p: { models: [{ id: 'm1', contextWindow: 65536, maxTokens: 8192 }] } },
            },
          },
        },
        {
          options: {
            name: 'llm-pi-ai-provider',
            config: { provider: 'q', models: [{ id: 'm2', contextWindow: 131072 }] },
          },
        },
      ],
    }),
    logger: { warn: (message) => warnings.push(message) },
  };
  const { routes } = readInventory(ctx, null);
  assert.equal(routes.length, 2);
  assert.deepEqual(routes.map((route) => `${route.provider}/${route.model}`).sort(), [
    'p/m1',
    'q/m2',
  ]);
  assert.deepEqual(
    routes.find((route) => route.model === 'm1'),
    { provider: 'p', model: 'm1', contextWindow: 65536, modelMaxTokens: 8192, maxOutput: 8192 },
  );
  assert.deepEqual(
    routes.find((route) => route.model === 'm2'),
    { provider: 'q', model: 'm2', contextWindow: 131072, modelMaxTokens: 0, maxOutput: 0 },
  );
  assert.equal(warnings.length, 0);
});

check('readInventory degrades with a warning when the editor throws', () => {
  const warnings = [];
  const ctx = {
    get: () => {
      throw new Error('editor down');
    },
    logger: { warn: (message) => warnings.push(message) },
  };
  const { routes, skipped } = readInventory(ctx, null);
  assert.deepEqual(routes, []);
  assert.deepEqual(skipped, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /editor down/);
});

console.log(`\n${passed} checks passed`);
