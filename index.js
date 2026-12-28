/**
 * dsh-compaction-tuner — Host half.
 *
 * A pass-through for the two compaction knobs. It intercepts the
 * `internal/config` waterfall of every `dsh-compaction-basic` instance —
 * including the ones each agent preset mounts inside its isolate realm,
 * which no host-plane service lookup can reach — and fills the two
 * top-level fields the row leaves unset:
 *
 * - `thresholdRatio`: the pressure fraction, [0.5, 0.98], default 0.9;
 * - `headroomTokens`: the window share the trigger keeps free, a
 *   non-negative integer, default 32768.
 *
 * An empty Plugins-page field means the knob is unset: the default value is
 * what gets injected. Both defaults match dsh 0.4.0-rc.1's own native
 * defaults, so a fresh install is behaviour-neutral. A preset-explicit value
 * always wins: only `undefined` fields are filled, at the top level; the
 * plugin never writes `modelPolicies`, so per-route tuning stays the
 * preset's native responsibility. Everything else — the trigger formula
 * `floor(min(W × ratio, W − headroom))`, the summary cap defaulting to the
 * configured headroom (else 65536), the `minSummaryTokens` output-room
 * precheck above the trigger, retention and failure semantics — is
 * dsh-compaction-basic's native logic (module budget.js for the merge rules).
 *
 * Waterfall position: registered with the default (append) order, so the
 * listener sits innermost — `next()` yields the raw, uninterpolated row
 * config, and the merged candidate is interpolated and validated afterwards.
 * This mirrors the hook usage shipped in dsh-llm-pi-ai and dsh-mcp-manager.
 *
 * Because root-tree entries activate concurrently, a preset's compaction row
 * could in principle resolve before this plugin applies. A bounded startup
 * sweep re-resolves any preset compaction fiber the listener has not seen,
 * tracked by fiber uid so it stays idempotent.
 *
 * A Plugins-page edit of either knob is a volatile-only change: the Loader
 * commits it into this plugin's references in place (no restart of this
 * fiber) and emits `loader/volatile-update`, scoped to this fiber and only
 * when a value actually changed. Already mounted compaction instances keep
 * their old injection until they resolve again, so that listener re-resolves
 * every active compaction fiber — the edit applies without an app restart.
 *
 * @module dsh-compaction-tuner
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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

/** Cordis plugin name. */
export const name = 'dsh-compaction-tuner';

/** No service dependency: the plugin activates as early as the tree allows. */
export const inject = [];

/**
 * The plugin's own configuration; both fields are volatile (module header):
 * an edit commits in place and the `loader/volatile-update` listener
 * re-resolves the tuned fibers. Neither field carries a schema default — an
 * unset knob reads as empty on the Plugins page and injects the plugin
 * default (budget.js). The schemas stay lenient on purpose: a stale
 * out-of-range ratio degrades to the default with a warning (via
 * `unwrapRatio`), and a stale non-integer headroom degrades likewise (via
 * `unwrapHeadroom`), instead of failing activation.
 */
export const Config = z?.object({
  thresholdRatio: z.number().volatile(),
  headroomTokens: z.number().step(1).min(0).volatile(),
});

/** Cordis fiber state meaning "loaded". */
const FIBER_ACTIVE = 2;

/**
 * @param ctx - the plugin context.
 * @param config - raw plugin configuration (volatile handles allowed).
 */
export function apply(ctx, config) {
  const raw = config ?? {};
  /** Fibers this listener has seen, by fiber uid (module header sweep). */
  const seen = new Set();
  let warnedRatio = false;
  let warnedHeadroom = false;

  const readRatio = () => {
    const ratio = unwrapRatio(raw.thresholdRatio);
    if (ratio !== undefined) return ratio;
    const plain = plainValue(raw.thresholdRatio);
    if (plain !== undefined && plain !== null && !warnedRatio) {
      warnedRatio = true;
      ctx.logger?.warn?.(
        `compaction-tuner: thresholdRatio must be a finite number in [${MIN_RATIO}, ${MAX_RATIO}]; using ${DEFAULT_RATIO}`,
      );
    }
    return DEFAULT_RATIO;
  };

  const readHeadroom = () => {
    const headroom = unwrapHeadroom(raw.headroomTokens);
    if (headroom !== undefined) return headroom;
    const plain = plainValue(raw.headroomTokens);
    if (plain !== undefined && plain !== null && !warnedHeadroom) {
      warnedHeadroom = true;
      ctx.logger?.warn?.(
        `compaction-tuner: headroomTokens must be a non-negative integer; using ${DEFAULT_HEADROOM_TOKENS}`,
      );
    }
    return DEFAULT_HEADROOM_TOKENS;
  };

  ctx.on('internal/config', (fiber, next) => {
    const rawConfig = next();
    try {
      if (fiber?.entry?.options?.name !== COMPACTION_BASIC) return rawConfig;
      const ratio = readRatio();
      const headroom = readHeadroom();
      const merged = injectPolicy(rawConfig, ratio, headroom);
      if (fiber.uid !== null) seen.add(fiber.uid);
      if (merged === null) return rawConfig;
      ctx.logger?.info?.(
        `compaction-tuner: tuned ${fiber.entry.options.id ?? 'compaction-basic'} — ` +
          `thresholdRatio ${ratio}, headroomTokens ${headroom}`,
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
   * listener has not seen yet. Idempotent: a fiber already seen is skipped.
   */
  const sweep = () => {
    let forced = 0;
    try {
      for (const entry of activeCompactionEntries()) {
        if (seen.has(entry.fiber.uid)) continue;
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
   * Re-resolve every active compaction fiber, without the seen guard.
   * Used for this plugin's own volatile knob change (module header): the
   * Loader has already committed the new value into `raw`, so the
   * interception injects the new value on the re-resolution.
   */
  const retuneAll = (reason) => {
    let forced = 0;
    try {
      for (const entry of activeCompactionEntries()) {
        if (reresolve(entry, 'retune')) forced += 1;
      }
      if (forced > 0) {
        ctx.logger?.info?.(
          `compaction-tuner: ${reason}; re-resolved ${forced} compaction instance(s) at ratio ${readRatio()}, headroom ${readHeadroom()}`,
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
    retuneAll('compaction knobs changed');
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
