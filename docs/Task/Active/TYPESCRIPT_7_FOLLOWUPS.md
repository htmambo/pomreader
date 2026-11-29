# 待办：TypeScript 7 升级评估（阻塞中 · 监控项）

**Status**: ⏸️ Blocked（等待 Angular 23 解锁 peer 约束）
**Creator**: Mavis (MiniMax Code)
**来源**：2026-11-29 依赖升级任务（commit `f985e8b`）后的后续跟进项
**文件后缀说明**：沿用 `Active/` 目录既有的 `_FOLLOWUPS.md`（待办清单形态）约定，而非 `_PLAN.md` —— 本项无可执行实施方案

> **为何是监控项而非独立 task**：本项当前**无可执行内容** —— TS 7 被 `@angular/compiler-cli` 的 peer 约束硬阻塞，在 Angular 23 发布前无法推进。为避免在 `docs/Task/Active/` 长期挂一个无法开工的任务，按 2026-11-29 需求评审的建议降级为本记录。解锁后转为独立 task 文档（`_PLAN.md`）。

## 背景

`typescript@7.0.2` 是 npm latest（2026-11-19 发布），本仓库固定在 `~6.0.3`（6.0.x 已是该分支最新补丁，无可升项）。

## 阻塞原因

`@angular/compiler-cli@22.3.0` 声明 peer：

```
typescript >=6.0 <6.1
```

这是**硬约束**，非配置问题。绕过方式（`--force` / `--legacy-peer-deps`）会掩盖真实不兼容 —— TS 7 与 Angular 22.3 的 ngp 新预处理器之间存在未知交互风险，强行绕过可能让编译期错误在运行时才暴露。

## 事实基线（2026-11-29 实测）

| 项 | 值 |
|---|---|
| `npm view typescript version` | `7.0.2` |
| `npm view @angular/compiler-cli@22.3.0 peerDependencies.typescript` | `>=6.0 <6.1` |
| `@typescript-eslint/parser@8.74.0` peerDependencies.typescript | `>=4.8.4 <6.1.0` —— **第二条独立阻塞** |
| 本仓库当前 TS | `~6.0.3`（截至 2026-11-29 核查，6.0.x 已是该分支最新补丁，无可升项） |

**注**：除 Angular 外，TypeScript 生态自身（`typescript-eslint`）也尚未支持 TS 7。两条约束同时解除是解锁前提。

## 解锁条件与预期时间

| 条件 | 预期 |
|---|---|
| Angular 23.0 发布（官方排期 **~2027 年 6 月**）并放宽 TS peer | 2027-06 |
| `typescript-eslint` 发布支持 TS 7 的版本 | 跟随 Angular 23 节奏 |
| Angular 23 的 TS peer 范围确认 | 同上 |

**依据**：`angular.dev/reference/releases` 官方发布排期表明确列出 `v23.0 — ~ June 2027`。同时 Angular 已把 major 周期从 6 个月改为 **12 个月**（v22 起，每个 major 4–6 个 minor），v23 是新周期下的第一个 major。

## 监控方式

**两条阻塞必须同时解除**，缺一不可 —— Angular 23 解锁 ≠ TypeScript 生态同步就绪。

```bash
# 阻塞 1：Angular 侧
npm view @angular/core versions --json | rg '"23\.'            # 出现 23.x 即为信号
npm view @angular/compiler-cli@latest peerDependencies --json   # 确认 typescript peer 上限

# 阻塞 2：TypeScript 生态侧
npm view @typescript-eslint/parser@latest peerDependencies --json  # 确认 typescript peer 上限
npm view @typescript-eslint/parser versions --json | rg '"9\.'    # 9.x 通常伴随 TS 7 支持
```

- **触发式检查**：每次执行依赖升级检查时执行上述命令，确认两条 peer 是否同时放开
- **关注信号**：出现 23.0.0-next.0 时，Angular 的 TS peer 要求通常已在 `compiler-cli` 的 `peerDependencies` 中定型，可提前评估
- **决策点**：两条 peer 均解除后 1–2 个月内完成评估

**注**：`@typescript-eslint/parser` 当前最新为 8.74.0（peer `typescript >=4.8.4 <6.1.0`）。若 Angular 23 已支持 TS 7 但 parser 尚未放开上限，**本项仍为阻塞态**，不得单方面启动升级。

## 解锁后的评估步骤

1. 单独验证 TS 7 在 `@angular/compiler-cli@23.x` 下的行为，重点是 **ngp 新预处理器**（Rust 实现）与 TS 7 的交互 —— 22.3 的编译期性能优化大量来自 ngp，TS 7 是 TS 首个 Rust 原生实现大版本，二者叠加是新变量
2. 复核 `typescript-eslint` 支持情况（lint 规则集需同步）
3. 复核 `@types/node` 版本对齐策略（当前 `^24.19.4`，仓库 `engines` 允许 Node 22/24/26）
4. 若 Angular 23 同时要求 Node 大版本跃迁，需一并评估 Electron 45 内嵌 Node 的匹配度

## 风险与缓解

| 风险 | 缓解 |
|---|---|
| 为赶进度绕过 peer 约束 | **不做**。peer 冲突是真实不兼容信号，绕过会把编译期错误推迟到运行时 |
| TS 7 大版本引入 breaking change 超出预期 | 独立 task 立项，先评估再实施，不与依赖升级批次混做 |
| 长期监控项被遗忘 | 每次依赖升级检查时按「监控方式」执行一次触发式检查 |

## 备注

- 2026-11-29：原计划为独立 task，经 2026-11-29 需求评审（Round 1，APPROVED）建议降级为监控项 —— 理由：当前无可执行内容，占用 Active 槽位无收益；与 ESLint 10 合并会使那个可立即执行的 task 变成「半阻塞」。

## External Review Opinion

### Round 1/10 — kind: `requirement`（需求分析）

**结论**：APPROVED（附 8 条 risks，无阻塞项）

与本项直接相关的评审建议及处置：

| 评审建议 | 处置 |
|---|---|
| **C1** 本项无可执行内容，建议降级为监控项而非正式 task | ✅ 采纳 —— 本文档即为降级后的监控记录，标注 `⏸️ Blocked` 并写明「解锁后转为独立 task」 |
| **C2** 监控形式应具体化 | ✅ 采纳 —— 「监控方式」章节给出可执行的触发式检查命令与决策点 |
| **D1** 缺工时估算 | ✅ 采纳 —— 监控项本身 0 工时；解锁后评估工时在转 task 时补充 |
| **D3** 问题计数歧义 | ✅ 采纳 —— 已在 ESLint 10 任务文档中修正为精确的 6 + 6 = 12 清单 |
