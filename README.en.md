# Compaction Budget Tuner

[中文](README.md) | English

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> This version targets dsh 0.3.x and is now finalized: the compaction formula of `dsh-compaction-basic` changed in dsh 0.4.0. This repo will be used for 0.4.0 adaptation going forward.

## Features

Customize the compaction trigger point: the plugin injects compaction budgets into every agent preset's `dsh-compaction-basic` instance, so the trigger point is decided by the configured ratio rather than dsh's stock 65536-token headroom — the window-independent static default that collapses the pressure budget and disables compaction entirely on small context windows.

![Stock 65,536 fixed headroom vs the tuner's constant 8-token headroom: the formula difference and the trigger-point comparison on a 128K window — stock collapses to 37.5% of the window, the tuner keeps 85%](formula-diff.png)

## Installation

```sh
dsh plugin add github:Alneys/dsh-compaction-tuner
```

## Priority

**Preset-explicit values win over plugin injection**: at the top level and inside each `modelPolicies` entry, injection only fills fields the preset leaves unset.

## How it works

- Inject `headroomTokens = 8` per route — a small constant slack, keeping `pressureBudget = contextWindow − model maximum output − 8` positive for every route the tuner stands behind (its skip guard mirrors dsh's positivity requirement).
- Trigger point `thresholdTokens = floor(min(contextWindow × ratio, contextWindow − model maximum output − 8))` — never above `contextWindow × ratio`, and exactly at it whenever the model maximum output fits in the share the ratio leaves minus the headroom (`model maximum output ≤ contextWindow − floor(contextWindow × ratio) − 8`); elsewhere the message budget minus 8, within 8 tokens of the zero-headroom value.
- Summary cap `maxTokens = max(summaryMaxTokens, modelMaxOutput)`, or `floor(contextWindow × 0.125)` when both are unset. `modelMaxOutput` is the route's explicitly declared `maxTokens` (matching dsh's `configuredMaxTokens` accounting, which the runtime reservation shares — undeclared counts as 0); when the route declares none, the summary cap falls back to the installed pi-ai catalog's capability for the model.
- The route inventory replicates llm-pi-ai's materialization logic across four sources: the `llm-pi-ai` adapter row's `providers` dict, standalone `llm-pi-ai-provider` rows, catalog-native models (enumerated from the pi-ai catalog when the profile carries no `models` list), and `modelOverrides` entries. The window resolves through the "entry declaration → catalog baseline → `defaultContextWindow` → 1000000" chain (matching the adapter). When the pi-ai catalog is unreachable, only models with an explicitly declared `contextWindow` are sized; the rest are skipped with a recorded reason — never guess the window: a wrong guess can drive the pressure budget negative.

## Budget examples

The tables list the budgets injected at two ratios for different window / model-maximum-output combinations (1K = 1024). "Message budget" is the window minus the model maximum output; `thresholdTokens` follows the formula under "How it works" (headroom 8); "share of window" is the trigger point relative to the context window.

### thresholdRatio = 0.85

| Context window | Model maximum output | Message budget | headroomTokens | Summary maxTokens | Trigger point | Share of window |
| -------------- | -------------------- | -------------- | -------------- | ----------------- | ------------- | --------------- |
| 32K            | 8K                   | 24,576         | 8              | 8,192             | 24,568        | 75%             |
| 64K            | 8K                   | 57,344         | 8              | 8,192             | 55,705        | 85%             |
| 128K           | 16K                  | 114,688        | 8              | 16,384            | 111,411       | 85%             |
| 256K           | 16K                  | 245,760        | 8              | 16,384            | 222,822       | 85%             |
| 256K           | 32K                  | 229,376        | 8              | 32,768            | 222,822       | 85%             |
| 256K           | 64K                  | 196,608        | 8              | 65,536            | 196,600       | 75%             |
| 512K           | 64K                  | 458,752        | 8              | 65,536            | 445,644       | 85%             |
| 1M             | 128K                 | 917,504        | 8              | 131,072           | 891,289       | 85%             |
| 1M             | 256K                 | 786,432        | 8              | 262,144           | 786,424       | 75%             |
| 1M             | 384K                 | 655,360        | 8              | 393,216           | 655,352       | 62.5%           |

### thresholdRatio = 0.9

| Context window | Model maximum output | Message budget | headroomTokens | Summary maxTokens | Trigger point | Share of window |
| -------------- | -------------------- | -------------- | -------------- | ----------------- | ------------- | --------------- |
| 32K            | 8K                   | 24,576         | 8              | 8,192             | 24,568        | 75%             |
| 64K            | 8K                   | 57,344         | 8              | 8,192             | 57,336        | 87.5%           |
| 128K           | 16K                  | 114,688        | 8              | 16,384            | 114,680       | 87.5%           |
| 256K           | 16K                  | 245,760        | 8              | 16,384            | 235,929       | 90%             |
| 256K           | 32K                  | 229,376        | 8              | 32,768            | 229,368       | 87.5%           |
| 256K           | 64K                  | 196,608        | 8              | 65,536            | 196,600       | 75%             |
| 512K           | 64K                  | 458,752        | 8              | 65,536            | 458,744       | 87.5%           |
| 1M             | 128K                 | 917,504        | 8              | 131,072           | 917,496       | 87.5%           |
| 1M             | 256K                 | 786,432        | 8              | 262,144           | 786,424       | 75%             |
| 1M             | 384K                 | 655,360        | 8              | 393,216           | 655,352       | 62.5%           |

## Configuration

- Entry point: Plugins page → this plugin → the `thresholdRatio` and `summaryMaxTokens` inputs (volatile fields).
- Immediate effect: on save the host hands the new values to this plugin immediately and re-resolves every mounted compaction instance — **changes apply at once, no app restart needed**. Running sessions keep the compaction engine they started with; the new config takes effect for the remaining sessions immediately. **If it does not take effect, restart the app** — a restart re-activates every instance with the new config.
- `thresholdRatio`: range **[0.5, 0.98]** (inclusive). The floor sits far above dsh-compaction-basic's default `retainRatio` 0.16 — its load-time validation requires `thresholdRatio > retainRatio`, so a ratio at or below it would fail the whole compaction plugin; the ceiling keeps at least 2% of the window above the trigger point.
- `summaryMaxTokens`: a positive integer, unset by default; when left empty, the summary cap is injected per the rule in "How it works".
- Out-of-range handling: out-of-range input is not staged by the form; a stale invalid config degrades host-side (`thresholdRatio` → default 0.85 with a warning, `summaryMaxTokens` → unset).

## Limitations

- `internal/config` is a cordis internal API; the `loader/volatile-update` event and `fiber.update()` re-resolution are Loader/cordis internal mechanisms too (shipped-plugin precedent); re-verify after major DSH upgrades.
- The summary cap is not window-clamped (by design), and the both-unset default is window-relative, so it fits the trigger-point slack at every ratio. The remaining edges come from the value itself: a `summaryMaxTokens` above the model's actual output, or a route whose catalog capability exceeds the slack at the trigger point (the summarization request fits only when cap ≤ window − input, with input ≈ `thresholdTokens − retained tail`), can be rejected by the provider — compaction then fails for that step (warned, the turn continues) and the next trigger retries.
- The trigger point is computed against the declared model maximum output; if the request envelope carries its own `maxTokens` (e.g. set via agent options), the runtime difference shifts the trigger point — only knowable at request time, irreducible at configuration time.
- Inventory parsing mirrors llm-pi-ai's `resolveRouteModels` and the pi-ai catalog (resolved through the DSH installation to the same `@earendil-works/pi-ai`); the model maximum output capability comes from the same catalog; re-verify after either upgrades. Dict-vs-provider-row overrides for the same provider approximate the composition order by entry order.
- No new main-surface UI; the only interface is the configuration inputs on the Plugins page.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
