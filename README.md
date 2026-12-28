# 压缩预算调优 / Compaction Budget Tuner

中文 | [English](README.en.md)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> 本版本对应 dsh 0.4.x（0.4.0-rc.1 起）。插件只做直通：把操作者配置的 `thresholdRatio` 与 `headroomTokens` 注入每条 `dsh-compaction-basic` 行的顶层，其余全部计算沿用 dsh 原生逻辑。

## 功能概览

自定义压缩触发点与余量：为所有 Agent 预设内的 `dsh-compaction-basic` 实例注入 `thresholdRatio`（压力比例）与 `headroomTokens`（触发器保留的窗口余量）两个旋钮，使触发点 `floor(min(窗口 × 比例, 窗口 − 余量))` 由操作者统一调整。dsh 的原生默认（比例 0.9、余量 32768）与窗口无关——小上下文窗口上余量会把压力预算压塌（窗口 ≤ 32768 时余量吞没整个窗口），该路由的压缩整体失效；插件提供统一入口调这两个值。

![默认 32,768 固定余量与插件注入小余量的公式差异，及 64K 窗口上的触发点对比：原版被钉在窗口的 50%（比例 0.9 永远输），插件为 90%](headroom-default-64k.png)

## 安装

```sh
dsh plugin add github:Alneys/dsh-compaction-tuner
```

## 优先级

**预设显式指明 > 插件注入**：仅顶层字段，注入只填补预设未显式给出的字段。插件永不写入 `modelPolicies`——按路由调优是预设的原生职责。

## 配置

- 入口：插件管理页 → 本插件 → `thresholdRatio` 与 `headroomTokens` 输入框（volatile 字段）。
- 输入框留空 = 使用默认值并注入：`thresholdRatio` 默认 **0.9**，`headroomTokens` 默认 **32768**——与 dsh 0.4.0 原生默认一致，全新安装即行为中性；dsh 升级后若原生默认变化，需复验插件默认值。
- 即时生效：保存后宿主立即把新值提交给本插件，并自动重新解析全部已挂载的 compaction 实例——**无需重启应用**。正在运行的会话沿用其启动时的压缩引擎，新配置对其余会话即刻生效。**如果没有生效，就重启应用**——重启会让全部实例以新配置重新激活。
- `thresholdRatio`：范围 **[0.5, 0.98]**（含端点）。
- `headroomTokens`：**非负整数**（含 0）。
- 越界处理：越界输入不会被表单暂存；宿主对越界的旧配置做降级处理（各自降级为默认值并告警一次）。

## 原生逻辑参考（dsh 0.4.0-rc.1）

设 `W` 为路由上下文窗口、`B` 为 `headroomTokens`、`r` 为 `thresholdRatio`、`O` 为请求输出上限（不参与触发计算）：

- 触发点 `T = floor(min(W × r, W − B))`；守卫 `W − B > 0`，否则该路由告警一次并跳过自动压缩，切换到它会被拒绝。
- 摘要输出上限 `maxTokens` 默认跟随已配置的 `headroomTokens`，否则 65536；显式值必须为正整数。
- 未配置 `summarizationProvider` 时，触发点之上须给摘要请求留出 `minSummaryTokens`（默认 `min(16384, maxTokens)`）的输出：`min(maxTokens, floor(room − min(32768, room ÷ 4))) ≥ minSummaryTokens`（`room = W − T`），否则该路由同样告警一次并跳过、切换被拒。
- 摘要请求的实发上限按真实输入估计再钳制一次；低于 `minSummaryTokens` 即不发请求，先截长工具结果中段、再按 `maxSummaryOmissions`（默认 3）丢弃最旧消息重试。
- 默认 `retainTail: false`：检查点以文本引用近期对话（`quoteRatio` 0.16 与 `quoteTokens` 32768 取小）；`retainTail: true` 才保留原始消息尾（`retainRatio` 0.16 按 `W − O` 缩放或 `retainTokens`）。

## 限制

- `internal/config` 为 cordis 内部 API；`loader/volatile-update` 事件与 `fiber.update()` 重解析同属 Loader/cordis 内部机制（均有 shipped 插件先例），已在 dsh 0.4.0-rc.1 复验仍在；DSH 大版本升级后需复验。
- 配置 `headroomTokens` 后，dsh 原生默认使摘要上限 `maxTokens` 跟随该余量：小余量得到小摘要上限；`headroomTokens = 0` 且预设未显式配置 `maxTokens` 时该行加载失败（原生校验，插件不拦截）。
- `headroomTokens` 大于某路由窗口、或 (比例, 余量) 组合使触发点之上摘要输出空间不足时，失败与跳过均为 dsh 原生行为，插件不拦截、不猜测。
- 不新增任何主界面 UI；唯一的界面是插件管理页的配置输入框。

## 许可

[MIT + NO CLAUDE License（MITNC-1.0）](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
