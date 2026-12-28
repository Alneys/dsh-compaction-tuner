# 压缩预算调优 / Compaction Budget Tuner

中文 | [English](README.en.md)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> 本版本对应 dsh 0.3.x，已定档。dsh 0.4.0 中 `dsh-compaction-basic` 的压缩公式已发生变化，本仓库后续用于 0.4.0 适配开发。

## 功能概览

自定义压缩触发点：为所有 Agent 预设内的 `dsh-compaction-basic` 实例注入压缩预算，使触发点由配置的比例决定，而非 dsh 默认的 65536 token 余量——后者与窗口大小无关，在小上下文窗口上会把压力预算压塌，使压缩整体失效。

Customize the compaction trigger point: the plugin injects compaction budgets into every agent preset's `dsh-compaction-basic` instance, so the trigger point is decided by the configured ratio rather than dsh's stock 65536-token headroom — the window-independent static default that collapses the pressure budget and disables compaction entirely on small context windows.

![原版 65,536 固定余量与插件常量 8 余量的公式差异，及 128K 窗口上的触发点对比：原版被压到窗口的 37.5%，插件为 85%](formula-diff.png)

## 安装

```sh
dsh plugin add github:Alneys/dsh-compaction-tuner
```

## 优先级

**预设显式指明 > 插件覆盖**：顶层与 `modelPolicies` 条目内，注入仅填补预设未显式给出的字段。

## 工作原理

- 每条路由注入 `headroomTokens = 8`——小常量余量，使 `pressureBudget = 窗口 − 模型最大输出 − 8` 对本插件担保的路由恒为正（跳过守卫与 dsh 的正数要求对齐）。
- 触发点 `thresholdTokens = floor(min(窗口 × ratio, 窗口 − 模型最大输出 − 8))`：永不超过 `窗口 × ratio`；当模型最大输出装进「比例份额减去余量」时（`模型最大输出 ≤ 窗口 − floor(窗口 × ratio) − 8`）恰好等于它，否则为消息预算减 8（与零余量值至多相差 8 token）。
- 摘要上限 `maxTokens = max(summaryMaxTokens, 模型最大输出)`，两者均未配置时为 `floor(contextWindow × 0.125)`。「模型最大输出」以路由显式声明的 `maxTokens` 为准（与 dsh 的 `configuredMaxTokens` 记账一致，运行时预留同此、未声明按 0 计）；路由未声明时，摘要上限回退到已安装 pi-ai 目录中该模型的能力值。
- 路由清单复刻 llm-pi-ai 的材质化逻辑，覆盖四类来源：`llm-pi-ai` 适配器行的 `providers` dict、独立的 `llm-pi-ai-provider` 行、目录原生模型（profile 无 `models` 列表时枚举 pi-ai 目录）、`modelOverrides` 条目。窗口按「条目声明 → 目录基线 → `defaultContextWindow` → 1000000」链路解析（与适配器一致）。pi-ai 目录不可达时仅对显式声明了 `contextWindow` 的模型定尺，其余跳过并记录原因——不猜窗口，猜错会把压力预算压成负数。

## 预算示例

下表列出不同「上下文窗口 / 模型最大输出」组合在两个 ratio 下注入的预算（1K = 1024）。「消息预算 = 窗口 − 模型最大输出」；触发点按「工作原理」的公式计算（余量 8）；「占窗口」为触发点相对上下文窗口的比例。

### thresholdRatio = 0.85

| 上下文窗口 | 模型最大输出 | 消息预算 | headroomTokens | 摘要 maxTokens | 触发点  | 占窗口 |
| ---------- | ------------ | -------- | -------------- | -------------- | ------- | ------ |
| 32K        | 8K           | 24,576   | 8              | 8,192          | 24,568  | 75%    |
| 64K        | 8K           | 57,344   | 8              | 8,192          | 55,705  | 85%    |
| 128K       | 16K          | 114,688  | 8              | 16,384         | 111,411 | 85%    |
| 256K       | 16K          | 245,760  | 8              | 16,384         | 222,822 | 85%    |
| 256K       | 32K          | 229,376  | 8              | 32,768         | 222,822 | 85%    |
| 256K       | 64K          | 196,608  | 8              | 65,536         | 196,600 | 75%    |
| 512K       | 64K          | 458,752  | 8              | 65,536         | 445,644 | 85%    |
| 1M         | 128K         | 917,504  | 8              | 131,072        | 891,289 | 85%    |
| 1M         | 256K         | 786,432  | 8              | 262,144        | 786,424 | 75%    |
| 1M         | 384K         | 655,360  | 8              | 393,216        | 655,352 | 62.5%  |

### thresholdRatio = 0.9

| 上下文窗口 | 模型最大输出 | 消息预算 | headroomTokens | 摘要 maxTokens | 触发点  | 占窗口 |
| ---------- | ------------ | -------- | -------------- | -------------- | ------- | ------ |
| 32K        | 8K           | 24,576   | 8              | 8,192          | 24,568  | 75%    |
| 64K        | 8K           | 57,344   | 8              | 8,192          | 57,336  | 87.5%  |
| 128K       | 16K          | 114,688  | 8              | 16,384         | 114,680 | 87.5%  |
| 256K       | 16K          | 245,760  | 8              | 16,384         | 235,929 | 90%    |
| 256K       | 32K          | 229,376  | 8              | 32,768         | 229,368 | 87.5%  |
| 256K       | 64K          | 196,608  | 8              | 65,536         | 196,600 | 75%    |
| 512K       | 64K          | 458,752  | 8              | 65,536         | 458,744 | 87.5%  |
| 1M         | 128K         | 917,504  | 8              | 131,072        | 917,496 | 87.5%  |
| 1M         | 256K         | 786,432  | 8              | 262,144        | 786,424 | 75%    |
| 1M         | 384K         | 655,360  | 8              | 393,216        | 655,352 | 62.5%  |

## 配置

- 入口：插件管理页 → 本插件 → `thresholdRatio` 与 `summaryMaxTokens` 输入框（volatile 字段）。
- 即时生效：保存后宿主立即把新值提交给本插件，并自动重新解析全部已挂载的 compaction 实例——**无需重启应用**。正在运行的会话沿用其启动时的压缩引擎，新配置对其余会话即刻生效。**如果没有生效，就重启应用**——重启会让全部实例以新配置重新激活。
- `thresholdRatio`：范围 **[0.5, 0.98]**（含端点）。下界远高于 dsh-compaction-basic 默认 `retainRatio` 0.16——其加载校验要求 `thresholdRatio > retainRatio`，比例低于该值会使压缩插件整体激活失败；上界使触发点之上至少保留 2% 的窗口余量。
- `summaryMaxTokens`：正整数，默认未配置；留空时按「工作原理」的规则注入摘要上限。
- 越界处理：越界输入不会被表单暂存；宿主对越界的旧配置做降级处理（`thresholdRatio` → 默认 0.85 并告警，`summaryMaxTokens` → 视为未配置）。

## 限制

- `internal/config` 为 cordis 内部 API；`loader/volatile-update` 事件与 `fiber.update()` 重解析同属 Loader/cordis 内部机制（均有 shipped 插件先例），DSH 大版本升级后需复验。
- 摘要上限不做窗口钳制（设计如此），两者均未配置时的默认值为窗口相对值，在各 ratio 下都装得进触发点松弛量。剩余边缘来自配置值本身：`summaryMaxTokens` 超过模型实际输出、或路由的目录能力值超过触发点处的松弛量（摘要请求装得进窗口当且仅当上限 ≤ 窗口 − 输入，输入 ≈「触发点 − 保留尾」）时，提供商可能拒绝摘要请求——该步压缩失败（告警后继续），由下一次触发重试。
- 触发点以声明的模型最大输出计算；若请求信封自带 `maxTokens`（如 agent 选项设置），运行期差异会平移触发点——该差异只在请求期可知，属配置期不可消除的残余。
- 清单解析镜像 llm-pi-ai 的 `resolveRouteModels` 与 pi-ai 目录（经 DSH 安装解析同一份 `@earendil-works/pi-ai`），模型最大输出的能力值同样来自该目录；两者升级后需复验。dict 与 provider 行同名 provider 的覆盖按条目顺序近似合成顺序。
- 不新增任何主界面 UI；唯一的界面是插件管理页的配置输入框。

## 许可

[MIT + NO CLAUDE License（MITNC-1.0）](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)
