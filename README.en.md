# Compaction Budget Tuner

[中文](README.md) | English

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> This version targets dsh 0.4.x (from 0.4.0-rc.1). The plugin is a pass-through: it injects the operator-configured `thresholdRatio` and `headroomTokens` at the top level of every `dsh-compaction-basic` row; all remaining arithmetic stays dsh-native.

## Features

Customize the compaction trigger point and headroom: the plugin injects two knobs — `thresholdRatio` (the pressure fraction) and `headroomTokens` (the window share the trigger keeps free) — into every agent preset's `dsh-compaction-basic` instance, so the trigger point `floor(min(window × ratio, window − headroom))` can be tuned from one place. dsh's native defaults (ratio 0.9, headroom 32768) are window-independent — on small context windows the headroom collapses the pressure budget (a window of at most 32768 is swallowed whole by the headroom) and compaction for that route is disabled entirely; the plugin gives a unified entry point for these two values.

![Stock 32,768 fixed headroom vs the plugin-injected small headroom: the formula difference and the trigger-point comparison on a 64K window — stock is pinned at 50% of the window (ratio 0.9 never wins), the plugin keeps 90%](headroom-default-64k.png)

## Installation

```sh
dsh plugin add github:Alneys/dsh-compaction-tuner
```

## Priority

**Preset-explicit values win over plugin injection**: top-level fields only — injection fills fields the preset leaves unset. The plugin never writes `modelPolicies`; per-route tuning is the preset's native responsibility.

## Configuration

- Entry point: Plugins page → this plugin → the `thresholdRatio` and `headroomTokens` inputs (volatile fields).
- An empty input means the default value is used and injected: `thresholdRatio` defaults to **0.9**, `headroomTokens` to **32768** — matching dsh 0.4.0's native defaults, so a fresh install is behaviour-neutral; re-verify the plugin defaults after a DSH upgrade that moves the native ones.
- Immediate effect: on save the host hands the new values to this plugin immediately and re-resolves every mounted compaction instance — **changes apply at once, no app restart needed**. Running sessions keep the compaction engine they started with; the new config takes effect for the remaining sessions immediately. **If it does not take effect, restart the app** — a restart re-activates every instance with the new config.
- `thresholdRatio`: range **[0.5, 0.98]** (inclusive).
- `headroomTokens`: a **non-negative integer** (0 included).
- Out-of-range handling: out-of-range input is not staged by the form; a stale invalid config degrades host-side (each degrades to its default with one warning).

## Native logic reference (dsh 0.4.0-rc.1)

Let `W` be the route's context window, `B` the `headroomTokens`, `r` the `thresholdRatio`, and `O` the request output cap (not part of the trigger computation):

- Trigger point `T = floor(min(W × r, W − B))`; guard `W − B > 0`, otherwise the route is warned once and skips automatic compaction, and switching to it is rejected.
- The summary output cap `maxTokens` defaults to the configured `headroomTokens`, else 65536; an explicit value must be a positive integer.
- With no `summarizationProvider` configured, the room above the trigger must leave `minSummaryTokens` (default `min(16384, maxTokens)`) of output for the summary request: `min(maxTokens, floor(room − min(32768, room ÷ 4))) ≥ minSummaryTokens` (`room = W − T`), otherwise the route is warned once and skips, and switching is rejected.
- The summary request's actually sent cap is clamped once more against the real input estimate; below `minSummaryTokens` the request is not sent — long tool-result middles are cut first, then the oldest messages are dropped up to `maxSummaryOmissions` (default 3) and the request retried.
- Default `retainTail: false`: the checkpoint quotes recent dialogue as text (`quoteRatio` 0.16 and `quoteTokens` 32768, whichever is smaller); only `retainTail: true` keeps a verbatim tail (`retainRatio` 0.16 scaled by `W − O`, or `retainTokens`).

## Limitations

- `internal/config` is a cordis internal API; the `loader/volatile-update` event and `fiber.update()` re-resolution are Loader/cordis internal mechanisms too (shipped-plugin precedent); verified still present in dsh 0.4.0-rc.1 — re-verify after major DSH upgrades.
- Once `headroomTokens` is configured, dsh's native default makes the summary cap `maxTokens` follow that headroom: a small headroom yields a small summary cap; `headroomTokens = 0` without an explicit preset `maxTokens` fails the row at load (native validation — the plugin does not intercept).
- When `headroomTokens` exceeds a route's window, or the (ratio, headroom) pair leaves too little summary output room above the trigger, the failures and skips are dsh-native behaviour — the plugin neither intercepts nor guesses.
- No new main-surface UI; the only interface is the configuration inputs on the Plugins page.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
