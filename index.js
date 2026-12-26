/**
 * dsh-compaction-tuner — Host half.
 *
 * Intercepts the `internal/config` waterfall of every `dsh-compaction-basic`
 * instance — including the ones each agent preset mounts inside its isolate
 * realm, which no host-plane service lookup can reach — and fills the budget
 * fields the row leaves unset:
 *
 * - `thresholdRatio`: the plugin's configured ratio in [0.5, 0.98] (default
 *   0.85);
 * - `summaryMaxTokens`: the plugin's configured summary maximum length
 *   (unset by default);
 * - per-route `modelPolicies`: `headroomTokens` 8 — a small constant slack
 *   replacing the stock 65536, which is what collapses the pressure budget
 *   on small windows and disables compaction for the route — and the
 *   summarization `maxTokens` =
 *   max(summaryMaxTokens, model maximum output), contextWindow × 0.125 when
 *   both are unset,
 *   from the budget formula in `budget.js`, sized against the llm-pi-ai
 *   adapter's route windows — declared config mirrored through the installed
 *   pi-ai catalog when it is reachable.
 *
 * A preset-explicit value always wins: only `undefined` fields are filled, at
 * every level (top-level config and each `modelPolicies` entry). The injected
 * candidate continues through the Loader's interpolation and the plugin's own
 * schema validation like any declared value.
 *
 * Waterfall position: registered with the default (append) order, so the
 * listener sits innermost — `next()` yields the raw, uninterpolated row config,
 * and the merged candidate is interpolated and validated afterwards. This
 * mirrors the hook usage shipped in dsh-llm-pi-ai and dsh-mcp-manager.
 *
 * Because root-tree entries activate concurrently, a preset's compaction row
 * could in principle resolve before this plugin applies. A bounded startup
 * sweep re-resolves any preset compaction fiber the listener has not seen, or
 * one tuned before the route inventory grew (a late catalog load, a provider
 * added at runtime), tracked by fiber uid so it stays idempotent.
 *
 * A Plugins-page edit of either budget field (`thresholdRatio`,
 * `summaryMaxTokens`) is a volatile-only change: the Loader commits it into
 * this plugin's references in place (no restart of this fiber) and emits
 * `loader/volatile-update`, scoped to this fiber and only when a value
 * actually changed. Already mounted compaction instances keep their old
 * injection until they resolve again, so that listener re-resolves every
 * active compaction fiber — the edit applies without an app restart.
 *
 * @module dsh-compaction-tuner
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  COMPACTION_BASIC,
  DEFAULT_RATIO,
  MAX_RATIO,
  MIN_RATIO,
  injectPolicy,
  plainValue,
  readInventory,
  unwrapRatio,
  unwrapSummaryMax,
} from './budget.js';

/**
 * Import a host-installed package, falling back to the DSH installation anchor.
 *
 * A profile bundle's directory cannot resolve `@deepseek-ai/*` on its own; the
 * DSH installation resolves it.
 * @param specifier - the package specifier.
 * @returns the module namespace, or null when no anchor resolves it.
 */
async function importHostPackage(specifier) {
  try {
    return await import(specifier);
  } catch {
    const anchors = [
      process.argv[1],
      typeof process.resourcesPath === 'string'
        ? path.join(process.resourcesPath, 'app.asar', 'dsh', 'package.json')
        : undefined,
    ].filter((item) => typeof item === 'string' && item.length > 0);
    const searchPaths = [process.env.DSH_INSTALL_DIR].filter(
      (item) => typeof item === 'string' && item.length > 0,
    );
    for (const anchor of anchors) {
      try {
        const req = createRequire(anchor);
        const resolved =
          searchPaths.length > 0
            ? req.resolve(specifier, { paths: searchPaths })
            : req.resolve(specifier);
        return await import(pathToFileURL(resolved).href);
      } catch {
        // try next anchor
      }
    }
    return null;
  }
}

const schemasteryMod = await importHostPackage('@deepseek-ai/schemastery');
const z = schemasteryMod ? (schemasteryMod.default ?? schemasteryMod) : null;

/**
 * The installed pi-ai catalog, resolved from the same installation the llm-pi-ai
 * adapter uses: entry construction and window materialization then match the
 * runtime's. Best-effort — when it cannot be loaded, per-route sizing degrades
 * to explicitly declared values only (`buildInventory` skips instead of guessing).
 */
const PI_AI_PROVIDERS_ALL = '@earendil-works/pi-ai/providers/all';
const piAiMod = await importHostPackage(PI_AI_PROVIDERS_ALL);
const catalog =
  typeof piAiMod?.getBuiltinModels === 'function'
    ? { getBuiltinModels: (provider) => piAiMod.getBuiltinModels(provider) }
    : null;

/** Cordis plugin name. */
export const name = 'dsh-compaction-tuner';

/** No service dependency: the plugin activates as early as the tree allows. */
export const inject = [];

/**
 * The plugin's own configuration; both fields are volatile (module header):
 * an edit commits in place and the `loader/volatile-update` listener
 * re-resolves the tuned fibers. The schemas stay lenient on purpose: a stale
 * out-of-range ratio degrades to the default with a warning (via
 * `unwrapRatio`), and a stale non-positive-integer summary length degrades to
 * unset (via `unwrapSummaryMax`), instead of failing activation.
 */
export const Config = z?.object({
  thresholdRatio: z.number().default(DEFAULT_RATIO).volatile(),
  summaryMaxTokens: z.number().step(1).min(1).volatile(),
});

/** Cordis fiber state meaning "loaded". */
const FIBER_ACTIVE = 2;

/**
 * @param ctx - the plugin context.
 * @param config - raw plugin configuration (volatile handles allowed).
 */
export function apply(ctx, config) {
  const raw = config ?? {};
  /** Fibers this listener has tuned, by fiber uid, with the inventory size at injection. */
  const injected = new Map();
  let warnedRatio = false;
  let warnedSummary = false;
  if (catalog === null) {
    ctx.logger?.warn?.(
      'compaction-tuner: the pi-ai catalog could not be loaded; per-route windows fall back to declared values only',
    );
  }

  const readRatio = () => {
    const ratio = unwrapRatio(raw.thresholdRatio);
    if (ratio !== undefined) return ratio;
    if (!warnedRatio) {
      warnedRatio = true;
      ctx.logger?.warn?.(
        `compaction-tuner: thresholdRatio must be a finite number in [${MIN_RATIO}, ${MAX_RATIO}]; using ${DEFAULT_RATIO}`,
      );
    }
    return DEFAULT_RATIO;
  };

  const readSummaryMax = () => {
    const plain = plainValue(raw.summaryMaxTokens);
    // Unset is the default state, not an error: the budget falls back to the
    // model maximum output (window × 0.125 when the route names none).
    if (plain === undefined || plain === null) return undefined;
    const summaryMax = unwrapSummaryMax(plain);
    if (summaryMax !== undefined) return summaryMax;
    if (!warnedSummary) {
      warnedSummary = true;
      ctx.logger?.warn?.(
        'compaction-tuner: summaryMaxTokens must be a positive integer; falling back to the model maximum output (window × 0.125 when none)',
      );
    }
    return undefined;
  };

  const describe = (merged) => {
    const policies = Array.isArray(merged?.modelPolicies) ? merged.modelPolicies : [];
    const parts = policies.map((policy) => {
      const fields = [];
      if (policy.headroomTokens !== undefined) fields.push(`headroom=${policy.headroomTokens}`);
      if (policy.maxTokens !== undefined) fields.push(`maxTokens=${policy.maxTokens}`);
      return `${policy.provider}/${policy.model}: ${fields.join(', ')}`;
    });
    const shown = parts.length > 8 ? [...parts.slice(0, 8), `…(+${parts.length - 8} more)`] : parts;
    return shown.join('; ');
  };

  ctx.on('internal/config', (fiber, next) => {
    const rawConfig = next();
    try {
      if (fiber?.entry?.options?.name !== COMPACTION_BASIC) return rawConfig;
      const { routes: inventory, skipped } = readInventory(ctx, catalog);
      const merged = injectPolicy(rawConfig, inventory, readRatio(), readSummaryMax());
      if (merged === null) return rawConfig;
      injected.set(fiber.uid, inventory.length);
      if (skipped.length > 0) {
        ctx.logger?.debug?.(
          `compaction-tuner: ${skipped.length} route(s) skipped — ` +
            skipped
              .map((item) => `${item.provider}/${item.model ?? '?'}: ${item.reason}`)
              .slice(0, 5)
              .join('; ') +
            (skipped.length > 5 ? `; +${skipped.length - 5} more` : ''),
        );
      }
      ctx.logger?.info?.(
        `compaction-tuner: tuned ${fiber.entry.options.id ?? 'compaction-basic'} — ratio ${readRatio()}, ` +
          `summaryMax ${readSummaryMax() ?? 'unset'}, ` +
          `${inventory.length} route(s) in inventory${skipped.length > 0 ? `, ${skipped.length} skipped` : ''}${describe(merged) === '' ? '' : `; ${describe(merged)}`}`,
      );
      return merged;
    } catch (error) {
      // A tuning failure must never break the intercepted fiber's activation.
      ctx.logger?.warn?.(
        `compaction-tuner: injection skipped (${error instanceof Error ? error.message : String(error)})`,
      );
      return rawConfig;
    }
  });

  /** Every active `dsh-compaction-basic` entry the loader tree exposes right now. */
  const activeCompactionEntries = () => {
    const entries = [];
    for (const entry of ctx.loader?.entries?.() ?? []) {
      if (entry?.options?.name !== COMPACTION_BASIC) continue;
      const fiber = entry.fiber;
      if (fiber === undefined || fiber.uid === null || fiber.state !== FIBER_ACTIVE) continue;
      entries.push(entry);
    }
    return entries;
  };

  /**
   * Re-resolve one entry through `fiber.update()`: the interception listener
   * runs again on the fresh `internal/config` waterfall and the fiber restarts
   * with the newly resolved config. A fiber still waiting for its services
   * simply throws and is retried by a later trigger.
   */
  const reresolve = (entry, label) => {
    try {
      void entry.fiber.update(entry.options.config).catch((error) => {
        ctx.logger?.warn?.(
          `compaction-tuner: ${label} update failed (${error instanceof Error ? error.message : String(error)})`,
        );
      });
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Startup sweep (module header): re-resolve any preset compaction fiber the
   * listener has not seen, or one tuned before the inventory grew.
   * Idempotent: a fiber whose recorded inventory size already covers the
   * current one is skipped.
   */
  const sweep = () => {
    let forced = 0;
    try {
      const { routes: inventory } = readInventory(ctx, catalog);
      for (const entry of activeCompactionEntries()) {
        const seenCount = injected.get(entry.fiber.uid);
        if (seenCount !== undefined && seenCount >= inventory.length) continue;
        if (reresolve(entry, 'sweep')) forced += 1;
      }
      if (forced > 0)
        ctx.logger?.info?.(
          `compaction-tuner: sweep re-resolved ${forced} preset compaction instance(s)`,
        );
    } catch (error) {
      ctx.logger?.warn?.(
        `compaction-tuner: sweep skipped (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  };

  /**
   * Re-resolve every active compaction fiber, without the inventory guard.
   * Used for this plugin's own volatile budget change (module header): the
   * Loader has already committed the new value into `raw`, so the
   * interception injects the new budget on the re-resolution.
   */
  const retuneAll = (reason) => {
    let forced = 0;
    try {
      for (const entry of activeCompactionEntries()) {
        if (reresolve(entry, 'retune')) forced += 1;
      }
      if (forced > 0) {
        ctx.logger?.info?.(
          `compaction-tuner: ${reason}; re-resolved ${forced} compaction instance(s) at ratio ${readRatio()}`,
        );
      }
    } catch (error) {
      ctx.logger?.warn?.(
        `compaction-tuner: retune skipped (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  };

  // Scoped to this fiber and fired only when a value actually changed
  // (module header): instances that resolved earlier still carry the old
  // injection, so re-resolve them. Rapid consecutive saves are safe — each
  // pass reads the latest `entry.options.config` and the fiber epoch
  // machinery coalesces overlapping restarts.
  ctx.on('loader/volatile-update', () => {
    retuneAll('compaction budget changed');
  });

  void Promise.resolve(ctx.loader?.await?.()).then(sweep, () => sweep());
  const retryTimer = setTimeout(sweep, 3000);
  if (typeof retryTimer === 'object' && retryTimer !== null && 'unref' in retryTimer)
    retryTimer.unref();
  let agentSweepDone = false;
  ctx.on('agent/created', () => {
    if (agentSweepDone) return;
    agentSweepDone = true;
    sweep();
  });

  ctx.effect(
    () => () => {
      clearTimeout(retryTimer);
    },
    'compaction-tuner: lifecycle',
  );
}
