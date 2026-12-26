/**
 * Compaction budget arithmetic for dsh-compaction-tuner.
 *
 * Pure functions only — no dsh imports, no I/O — so the whole budget model is
 * testable offline with the DSH runtime executable.
 *
 * The budgets mirror `@deepseek-ai/dsh-compaction-basic`'s spec arithmetic
 * (packages/compaction/compaction-basic, `resolveCompactSpec`):
 *
 *   messageBudget   = contextWindow − reservedCompletionTokens
 *   pressureBudget  = messageBudget − headroomTokens
 *   thresholdTokens = floor(min(contextWindow × thresholdRatio, pressureBudget))
 *
 * The problem this plugin exists for: dsh-compaction-basic's stock
 * `headroomTokens` default of 65536 is window-independent, so on a small
 * context window `pressureBudget` collapses to zero or below and dsh raises a
 * `TargetPressureConfigError` — compaction is then disabled for that route
 * (warned once per route at the step boundary; a model switch onto it fails).
 * The tuner therefore injects, per route:
 *
 *   headroomTokens = HEADROOM_TOKENS (8)
 *
 * — a small constant slack in place of the window-independent 65536. It
 * keeps `pressureBudget = messageBudget − 8` positive for every route the
 * inventory can stand behind (the skip guard mirrors dsh's positivity
 * requirement), at the cost of at most 8 trigger tokens in the message-budget
 * regime. The trigger point is
 *
 *   thresholdTokens = floor(min(contextWindow × ratio, messageBudget − 8))
 *
 * — never above floor(contextWindow × ratio), and exactly at it whenever the
 * model maximum output fits in the share the ratio leaves minus the headroom
 * (messageBudget − 8 ≥ floor(contextWindow × ratio)); elsewhere it is the
 * message budget minus 8. Compared with injecting zero headroom — which
 * reproduces the largest-headroom boundary rule's trigger exactly — the
 * constant only shifts the message-budget regime down by 8 tokens, invisible
 * at real window sizes.
 *
 * The summarization cap is the configured pair:
 *
 *   maxTokens = max(summaryMaxTokens, modelMaxOutput)   // either side 0 when unset
 *   maxTokens = floor(contextWindow × 0.125)            // when both are unset
 *
 * `modelMaxOutput` — the model maximum output length — is the route's
 * declared `maxTokens` (dsh's `configuredMaxTokens` accounting, which is also
 * what the runtime reserves) falling back to the installed pi-ai catalog's
 * capability for the model; `summaryMaxTokens` is the plugin's own
 * configuration, unset by default.
 *
 * @module dsh-compaction-tuner/budget
 */

/** This plugin's default pressure ratio; dsh-compaction-basic's own default is 0.8. */
export const DEFAULT_RATIO = 0.85;

/**
 * Inclusive bounds of the operator-configurable ratio. The floor sits far
 * above dsh-compaction-basic's default retainRatio (0.16): its load-time
 * validation requires thresholdRatio > retainRatio, so a configured ratio at
 * or below it would make every compaction-basic activation fail. The ceiling
 * keeps at least 2% of the window above the trigger point.
 */
export const MIN_RATIO = 0.5;
export const MAX_RATIO = 0.98;

/**
 * The fallback share of the context window that sizes the summarization cap
 * when neither the plugin configuration nor the route (declaration or
 * installed catalog) names a model maximum output.
 */
export const SUMMARY_DEFAULT_WINDOW_SHARE = 0.125;

/**
 * The constant per-route headroom the tuner injects in place of dsh's stock
 * 65536: a small slack that keeps `messageBudget − headroom` positive for
 * every route the inventory can stand behind, without the window-independent
 * collapse the stock default causes on small windows (module header).
 */
export const HEADROOM_TOKENS = 8;

/** The plugin module this tuner intercepts, matched on the Loader row name. */
export const COMPACTION_BASIC = '@deepseek-ai/dsh-compaction-basic';

/** The provider-table row this tuner reads its route inventory from. */
export const LLM_PI_AI = '@deepseek-ai/dsh-llm-pi-ai';
export const LLM_PI_AI_ROW_ID = 'llm-pi-ai';

/** The flat provider-row module names this tuner reads per-route profiles from. */
export const LLM_PI_AI_PROVIDER_ROW = 'llm-pi-ai-provider';
export const LLM_PI_AI_PROVIDER_ROW_SPECIFIER = '@deepseek-ai/dsh-llm-pi-ai/provider';

/**
 * Unwrap one raw config value, tolerating a volatile settings handle.
 * @param value - raw config value, possibly a volatile handle.
 * @returns the plain value the handle exposes, or the value itself.
 */
export function plainValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value;
}

/**
 * Unwrap one configured ratio, tolerating a volatile settings reference.
 * @param value - raw config value, possibly a volatile handle.
 * @returns the ratio when it is a finite number in [MIN_RATIO, MAX_RATIO],
 *   else undefined.
 */
export function unwrapRatio(value) {
  const plain = plainValue(value);
  return typeof plain === 'number' &&
    Number.isFinite(plain) &&
    plain >= MIN_RATIO &&
    plain <= MAX_RATIO
    ? plain
    : undefined;
}

/**
 * Validate one row-declared ratio across dsh's own (0, 1] domain. A row's
 * thresholdRatio is the preset author's value, not this plugin's configurable
 * field, so it is not clamped to [MIN_RATIO, MAX_RATIO]; dsh's own load-time
 * validation (bounds, retainRatio coupling) stays the row's responsibility.
 * @param value - raw config value, possibly a volatile handle.
 * @returns the ratio when it is a finite number in (0, 1], else undefined.
 */
export function unwrapRowRatio(value) {
  const plain = plainValue(value);
  return typeof plain === 'number' && Number.isFinite(plain) && plain > 0 && plain <= 1
    ? plain
    : undefined;
}

/**
 * Unwrap one configured summary maximum length, tolerating a volatile
 * settings handle.
 * @param value - raw config value, possibly a volatile handle.
 * @returns the length when it is a positive integer, else undefined (unset).
 */
export function unwrapSummaryMax(value) {
  const plain = plainValue(value);
  return typeof plain === 'number' && Number.isInteger(plain) && plain > 0 ? plain : undefined;
}

/**
 * The budget one route receives: the constant headroom plus the summarization cap.
 *
 * The constant headroom is the whole fix for the stock 65536 default (module
 * header): dsh's pressure budget stays positive and the ratio term keeps
 * deciding the trigger except within the 8-token headroom of its boundary. The
 * cap is max(summaryMaxTokens, modelMaxOutput) with both sides 0 when unset,
 * falling back to the window share floor(contextWindow ×
 * SUMMARY_DEFAULT_WINDOW_SHARE) when neither names a length.
 * @param contextWindow - the route's context window (positive integer); sizes the both-unset fallback.
 * @param modelMaxOutput - the route's model maximum output length (positive integer, or 0 when neither the route declaration nor the installed catalog describes one).
 * @param summaryMaxTokens - the configured summary maximum length (positive integer), or undefined when unset.
 * @returns `{ headroomTokens, maxTokens }`, both non-negative integers.
 */
export function computeBudget(contextWindow, modelMaxOutput, summaryMaxTokens) {
  const configured = Math.max(summaryMaxTokens ?? 0, modelMaxOutput ?? 0);
  // 0.125 is exact in binary, so the product carries no representation noise.
  const maxTokens =
    configured > 0 ? configured : Math.floor(contextWindow * SUMMARY_DEFAULT_WINDOW_SHARE);
  return Object.freeze({ headroomTokens: HEADROOM_TOKENS, maxTokens });
}

/**
 * Merge the tuned budgets over one row's raw compaction config.
 *
 * "Preset-explicit wins" is read as *literal presence*: a field the row sets
 * at the top level, or inside the route's own `modelPolicies` entry, is never
 * touched — dsh's internal fallbacks (maxTokens defaulting to headroom) are
 * not explicit. A field is filled only when it is missing at both levels:
 *
 * - `thresholdRatio`: filled at the top level when the row leaves it unset;
 *   the top-level fill serves every route, so policy entries never carry one.
 * - per-route `headroomTokens` / `maxTokens`: filled inside an existing
 *   matching entry, or added as a new entry, only when unset at both levels.
 *   A route fully covered by explicit top-level values gets no entry at all.
 *
 * @param raw - the row's raw config (possibly undefined), as it reached the config waterfall.
 * @param inventory - `{ provider, model, contextWindow, modelMaxTokens, maxOutput }` routes:
 *   `modelMaxTokens` the model maximum output length the route explicitly
 *   declares as `maxTokens` — the runtime reservation source, mirroring dsh's
 *   `configuredMaxTokens` accounting, 0 when undeclared — and `maxOutput` the
 *   model maximum output length for the summary cap (declaration, else
 *   installed catalog capability, else 0).
 * @param ratio - the plugin's configured ratio.
 * @param summaryMaxTokens - the plugin's configured summary maximum length, or undefined.
 * @returns the merged config, or null when nothing would change.
 */
export function injectPolicy(raw, inventory, ratio, summaryMaxTokens) {
  const config = { ...(raw ?? {}) };
  let changed = false;

  if (config.thresholdRatio === undefined) {
    config.thresholdRatio = ratio;
    changed = true;
  }
  const topHeadroomExplicit = config.headroomTokens !== undefined;
  const topMaxExplicit = config.maxTokens !== undefined;

  const existing = Array.isArray(config.modelPolicies) ? config.modelPolicies : [];
  let policies = existing;
  for (const route of inventory) {
    const { provider, model, contextWindow, modelMaxTokens, maxOutput } = route;
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) continue;
    // dsh refuses a route whose pressure budget (message budget minus the
    // headroom) is not positive; mirror that requirement exactly, or a tuned
    // route would fail dsh's guard at runtime — the failure mode this plugin
    // exists to remove.
    if (contextWindow - modelMaxTokens - HEADROOM_TOKENS <= 0) continue;
    const budget = computeBudget(contextWindow, maxOutput, summaryMaxTokens);
    // A budget this tuner cannot stand behind leaves the route alone (the
    // window-share default floors below one token only under 8-token windows).
    if (!Number.isInteger(budget.maxTokens) || budget.maxTokens < 1) continue;

    const index = policies.findIndex(
      (policy) =>
        policy !== null &&
        typeof policy === 'object' &&
        policy.provider === provider &&
        policy.model === model,
    );
    if (index === -1) {
      // The row's top level already carries both budgets: the route is
      // explicitly covered and gets no entry.
      if (topHeadroomExplicit && topMaxExplicit) continue;
      const entry = { provider, model };
      let any = false;
      if (!topHeadroomExplicit) {
        entry.headroomTokens = budget.headroomTokens;
        any = true;
      }
      if (!topMaxExplicit) {
        entry.maxTokens = budget.maxTokens;
        any = true;
      }
      if (!any) continue;
      if (policies === existing) policies = [...existing];
      policies.push(entry);
      changed = true;
      continue;
    }
    const target = policies[index];
    const filled = { ...target };
    let filledAny = false;
    if (filled.headroomTokens === undefined && !topHeadroomExplicit) {
      filled.headroomTokens = budget.headroomTokens;
      filledAny = true;
    }
    if (filled.maxTokens === undefined && !topMaxExplicit) {
      filled.maxTokens = budget.maxTokens;
      filledAny = true;
    }
    if (filledAny) {
      if (policies === existing) policies = [...existing];
      policies[index] = filled;
      changed = true;
    }
  }

  if (!changed) return null;
  if (policies.length > 0) config.modelPolicies = policies;
  return config;
}

/**
 * Build the route inventory from raw provider profiles.
 *
 * Mirrors llm-pi-ai's `resolveRouteModels` entry construction and window
 * chain so sized budgets match the runtime's materialized capacities:
 *
 * - entries: the profile's `models` list when non-empty, else the installed
 *   catalog's models for the provider with `modelOverrides` merged in;
 * - contextWindow: entry declaration → catalog entry → profile
 *   `defaultContextWindow` → 1e6, the adapter's own chain;
 * - modelMaxTokens: the model maximum output length the route explicitly
 *   declares — only an explicitly declared positive-integer `maxTokens`
 *   counts (the runtime's reservation source, mirroring dsh-compaction-basic's
 *   `configuredMaxTokens` accounting); undeclared counts as 0;
 * - maxOutput: the model maximum output length — the declaration first, the
 *   installed catalog's capability for the model otherwise, 0 when neither
 *   describes one.
 *
 * Without a catalog the baseline of an entry declaring no window is
 * unknowable, so that route is skipped rather than guessed: a wrong window
 * mis-sizes the headroom and can drive the runtime pressure budget negative.
 *
 * @param sources - `{ provider, profile }` pairs in composition order; a
 *   later pair naming the same provider overrides an earlier one.
 * @param catalog - `{ getBuiltinModels(provider) }` lookup, or null when the
 *   installed pi-ai catalog is unavailable.
 * @returns `{ routes, skipped }`; routes de-duplicated by provider and model.
 */
export function buildInventory(sources, catalog) {
  const hasCatalog =
    catalog !== null && catalog !== undefined && typeof catalog.getBuiltinModels === 'function';
  const routes = new Map();
  const skipped = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    const provider = typeof source?.provider === 'string' ? source.provider : undefined;
    if (provider === undefined || provider.length === 0) continue;
    const profile = source.profile;
    if (profile === null || typeof profile !== 'object') continue;
    const declared = plainValue(profile.models);
    const models = Array.isArray(declared) ? declared : [];
    const overridesRaw = plainValue(profile.modelOverrides);
    const overrides =
      overridesRaw !== null && typeof overridesRaw === 'object' && !Array.isArray(overridesRaw)
        ? overridesRaw
        : {};
    const defaultContextWindow = plainValue(profile.defaultContextWindow);
    let catalogModels = [];
    if (hasCatalog) {
      try {
        const listed = catalog.getBuiltinModels(provider);
        catalogModels = Array.isArray(listed) ? listed : [];
      } catch {
        // A provider the installed catalog cannot describe contributes
        // nothing beyond its declared entries.
        catalogModels = [];
      }
    }
    // llm-pi-ai rejects `models` beside `modelOverrides`; the declared list
    // replaces the served catalog, so overrides apply to the catalog path only.
    const entries =
      models.length > 0
        ? models
        : catalogModels.map((model) => ({
            id: model?.id,
            ...overrides[typeof model?.id === 'string' ? model.id : ''],
          }));
    if (entries.length === 0) {
      skipped.push({
        provider,
        model: undefined,
        reason: hasCatalog ? 'no catalog models' : 'no declared models and catalog unavailable',
      });
      continue;
    }
    for (const entry of entries) {
      const modelId = plainValue(entry?.id);
      if (typeof modelId !== 'string' || modelId.length === 0) {
        skipped.push({ provider, model: undefined, reason: 'entry without a model id' });
        continue;
      }
      const base = catalogModels.find((model) => model?.id === modelId);
      const declaredWindow = plainValue(entry?.contextWindow);
      let contextWindow;
      if (Number.isInteger(declaredWindow) && declaredWindow > 0) {
        contextWindow = declaredWindow;
      } else if (
        base !== undefined &&
        Number.isInteger(base?.contextWindow) &&
        base.contextWindow > 0
      ) {
        contextWindow = base.contextWindow;
      } else if (!hasCatalog) {
        // The entry's catalog baseline is unknowable without the catalog;
        // guessing it is worse than leaving the route untuned.
        skipped.push({
          provider,
          model: modelId,
          reason: 'no declared contextWindow and catalog unavailable',
        });
        continue;
      } else if (Number.isInteger(defaultContextWindow) && defaultContextWindow > 0) {
        contextWindow = defaultContextWindow;
      } else {
        contextWindow = 1e6; // the adapter's DEFAULT_CONTEXT_WINDOW
      }
      const declaredMax = plainValue(entry?.maxTokens);
      const modelMaxTokens = Number.isInteger(declaredMax) && declaredMax > 0 ? declaredMax : 0;
      const catalogMax = plainValue(base?.maxTokens);
      const catalogOutput = Number.isInteger(catalogMax) && catalogMax > 0 ? catalogMax : 0;
      // The model maximum output length: the declaration first, the
      // installed catalog's capability for the model otherwise.
      const maxOutput = modelMaxTokens > 0 ? modelMaxTokens : catalogOutput;
      routes.set(`${provider}\u0000${modelId}`, {
        provider,
        model: modelId,
        contextWindow,
        modelMaxTokens,
        maxOutput,
      });
    }
  }
  return { routes: [...routes.values()], skipped };
}

/**
 * Read the route inventory from the composed llm-pi-ai rows, synchronously.
 *
 * Collects the adapter row's `providers` dict and every flat
 * `llm-pi-ai-provider` row, then mirrors the adapter's materialization via
 * `buildInventory`. Raw values that are volatile handles are unwrapped; a
 * value that is not a plain finite number (including an unevaluated `!!js`
 * expression node) skips its route with a recorded reason — never guessed.
 * @param ctx - the plugin context.
 * @param catalog - `{ getBuiltinModels }` lookup, or null.
 * @returns `{ routes, skipped }`; degrades to empty routes on failure.
 */
export function readInventory(ctx, catalog) {
  const sources = [];
  try {
    const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined;
    const entries = typeof editor?.entries === 'function' ? editor.entries() : [];
    for (const candidate of entries) {
      const options = candidate?.options;
      const config = options?.config;
      if (options?.name === LLM_PI_AI || options?.id === LLM_PI_AI_ROW_ID) {
        const providers =
          config?.providers !== undefined ? plainValue(config.providers) : undefined;
        if (providers === null || typeof providers !== 'object' || Array.isArray(providers))
          continue;
        for (const [provider, profile] of Object.entries(providers))
          sources.push({ provider, profile });
      } else if (
        options?.name === LLM_PI_AI_PROVIDER_ROW ||
        options?.name === LLM_PI_AI_PROVIDER_ROW_SPECIFIER
      ) {
        const provider = config?.provider !== undefined ? plainValue(config.provider) : undefined;
        if (typeof provider === 'string' && provider.length > 0)
          sources.push({ provider, profile: config });
      }
    }
  } catch (error) {
    // An unreadable inventory degrades to thresholdRatio-only tuning.
    ctx.logger?.warn?.(
      `compaction-tuner: route inventory read failed (${error instanceof Error ? error.message : String(error)}); tuning with ratio only`,
    );
    return { routes: [], skipped: [] };
  }
  return buildInventory(sources, catalog ?? null);
}
