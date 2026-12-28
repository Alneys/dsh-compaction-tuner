/**
 * Config merge for dsh-compaction-tuner: the two knobs and nothing else.
 *
 * Pure functions only — no dsh imports, no I/O — so the merge is testable
 * offline with the DSH runtime executable.
 *
 * The plugin is a pass-through for `@deepseek-ai/dsh-compaction-basic`'s two
 * operator knobs, injected at the top level of every compaction row that
 * leaves them unset:
 *
 * - `thresholdRatio`: the pressure fraction, configurable in
 *   [MIN_RATIO, MAX_RATIO], defaulting to DEFAULT_RATIO;
 * - `headroomTokens`: the window share the pressure trigger keeps free, a
 *   non-negative integer, defaulting to DEFAULT_HEADROOM_TOKENS.
 *
 * An empty Plugins-page field means the knob is unset: the default value is
 * what gets injected. Both defaults match dsh 0.4.0-rc.1's own native
 * defaults (DEFAULT_THRESHOLD_RATIO 0.9, DEFAULT_HEADROOM_TOKENS 32768), so
 * a fresh install is behaviour-neutral; re-verify them after a DSH upgrade
 * that moves the native defaults.
 *
 * "Preset-explicit wins" is read as *literal presence*: a field the row sets
 * at the top level is never touched. The plugin never writes `modelPolicies`
 * — per-route tuning is the preset's native responsibility — and every other
 * computation stays dsh-native: the trigger point
 * `floor(min(contextWindow × thresholdRatio, contextWindow − headroomTokens))`
 * (dsh no longer deducts the request output cap), the summary cap
 * `maxTokens` defaulting to the configured `headroomTokens` (else 65536),
 * the `minSummaryTokens` output-room precheck above the trigger, retention
 * and failure semantics. See the package README for the native reference.
 *
 * @module dsh-compaction-tuner/budget
 */

/** This plugin's default pressure ratio; matches dsh-compaction-basic 0.4.0's native default. */
export const DEFAULT_RATIO = 0.9;

/**
 * Inclusive bounds of the operator-configurable ratio. dsh's own load-time
 * validation accepts any finite number in (0, 1]; the plugin's range keeps
 * the trigger inside a sane share of the window.
 */
export const MIN_RATIO = 0.5;
export const MAX_RATIO = 0.98;

/**
 * Default pressure headroom; matches dsh-compaction-basic 0.4.0's native
 * default. Non-negative integers are accepted — dsh validates them at load,
 * and note that dsh's native default makes the summary cap `maxTokens`
 * follow a configured headroom (0 is only loadable when the preset sets an
 * explicit positive `maxTokens`).
 */
export const DEFAULT_HEADROOM_TOKENS = 32_768;

/** The plugin module this tuner intercepts, matched on the Loader row name. */
export const COMPACTION_BASIC = '@deepseek-ai/dsh-compaction-basic';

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
 * Unwrap one configured pressure headroom, tolerating a volatile settings
 * reference.
 * @param value - raw config value, possibly a volatile handle.
 * @returns the headroom when it is a non-negative integer, else undefined.
 */
export function unwrapHeadroom(value) {
  const plain = plainValue(value);
  return Number.isInteger(plain) && plain >= 0 ? plain : undefined;
}

/**
 * Merge the two knobs over one row's raw compaction config.
 *
 * A field is filled only when the row leaves it `undefined` at the top level
 * (literal presence); dsh's internal fallbacks are not explicit. The plugin
 * never writes `modelPolicies` or any other key.
 *
 * @param raw - the row's raw config (possibly undefined), as it reached the
 *   config waterfall.
 * @param ratio - the ratio to inject, or undefined when the knob is unset and
 *   nothing should be filled. Callers pass the plugin default for an unset
 *   knob (module header).
 * @param headroomTokens - the headroom to inject, or undefined likewise.
 * @returns the merged config, or null when nothing would change.
 */
export function injectPolicy(raw, ratio, headroomTokens) {
  const config = { ...(raw ?? {}) };
  let changed = false;

  if (config.thresholdRatio === undefined && ratio !== undefined) {
    config.thresholdRatio = ratio;
    changed = true;
  }
  if (config.headroomTokens === undefined && headroomTokens !== undefined) {
    config.headroomTokens = headroomTokens;
    changed = true;
  }

  if (!changed) return null;
  return config;
}
