# ESLint 10 升级

**Status**: ✅ Completed（完成时间：2026-11-29）
**Creator**: Mavis (MiniMax Code)
**来源**：2026-11-29 依赖升级任务（commit `f985e8b`）后的后续跟进项

## 任务目标与背景

`eslint@10.16.0` 是 npm latest，但本仓库按用户明确要求保留在 `9.39.5`。ESLint 10 是 major 升级，含多项 breaking change。本任务评估升级可行性并在可行时落地。

升级本身无 peer 阻碍（实测确认）：

- `typescript-eslint@8.74.0` peer：`eslint ^8.57.0 || ^9.0.0 || ^10.0.0` ✅
- `angular-eslint@22.8.0` peer：`eslint ^9.0.0 || ^10.0.0` ✅

**升级的真正阻塞点是代码本身**：`eslint:recommended` 在 v10 新增了两条规则，命中本仓库 **12 处真实问题**。

## 问题分析与现状

### 12 处命中的精确清单（2026-11-29 实测 `eslint@10.16.0 --format json` 原始输出）

**`preserve-caught-error`（7 处）** —— catch 后 `throw new Error(...)` 未挂 `cause`：

| 文件 | 行 |
|---|---|
| `electron/auto-import.ts` | 251 |
| `electron/ipc/booksource-bundle.ts` | 78 |
| `electron/ipc/booksource-bundle.ts` | 104 |
| `src/app/core/book-source/legado/legado-parser.ts` | 45 |
| `src/app/core/book-source/smart-add/smart-rules.ts` | 173 |
| `src/app/core/book-source/smart-add/smart-rules.ts` | 217 |
| `src/app/core/book-source/smart-add/smart-rules.ts` | 314 |

**`no-useless-assignment`（5 处）** —— 赋值被后续覆盖：

| 文件 | 行 | 变量 |
|---|---|---|
| `electron/ipc/booksource-migrate.ts` | 873 | `report` |
| `electron/ipc/render-handler.ts` | 182 | `text` |
| `electron/main.ts` | 120 | `allowed` |
| `electron/main.ts` | 168 | `real` |
| `src/app/core/book-source/heuristic-parser.ts` | 222 | `host` |

合计 **7 + 5 = 12 处**。全部经逐处阅读代码确认为**真实问题，非误报**。

> 计数来源为 `npx eslint --format json` 的原始 JSON 输出（按 `ruleId` 聚合），非人工目测，避免子分组计数与实际条目脱节。

### ESLint 10 其余 breaking change 的影响预判（2026-11-29 逐条实证）

| breaking change | 对本项目的影响 | 判定 | 实证依据 |
|---|---|---|---|
| `eslint:recommended` 更新（新增 3 条规则） | **有影响** —— 上述 12 处即由此产生 | ✅ 已修复 | 修完后 ESLint 10 全量 241 文件 0 error 0 warning |
| 旧配置格式（`.eslintrc`）移除 | 无 | ✅ 已验证无影响 | `ls .eslintrc*` → 不存在，本项目已是 flat config |
| 配置查找算法变更（`v10_config_lookup_from_file` 默认） | 无 | ✅ 已验证无影响 | `eslint.config.js` 位于仓库根、与 cwd 同层；从非 cwd 目录以 `--config` 显式指定运行亦正常 |
| JSX 引用追踪 | 无 | ✅ 已验证无影响 | `rg --glob '*.tsx'` → 0 命中，项目无 JSX |
| `/* eslint-env */` 注释报错 | 无 | ✅ 已验证无影响 | 全仓 `rg "eslint-env"` 仅命中本任务文档正文，无代码命中 |
| `no-shadow-restricted-names` 纳入 `globalThis` | 无 | ✅ 已验证无影响 | `rg "(const\|let\|var\|function)\s+globalThis"` → 0 命中 |
| `Program` AST range 变化 | 无 | ✅ 已验证无影响 | `eslint.config.js` 无 `createRule` / 自定义 rule，仅用预置规则集 |
| `context` / `SourceCode` 废弃成员移除 | 无 | ✅ 已验证无影响 | 同上，无自定义 rule |
| `stylish` formatter 改用 `styleText` | 仅影响着色 | ✅ 低风险 | `NO_COLOR=1 npx eslint` 实测无 ANSI 转义，判定结果不受影响 |
| `func-names` / `no-invalid-regexp` schema 收紧 | 无 | ✅ 已验证无影响 | `eslint.config.js` 未配置这两条规则 |
| Node 版本要求 `^20.19 \|\| ^22.13 \|\| >=24` | 无 | ✅ 已验证无影响 | `engines` 已要求 `^22.22.3 \|\| ^24.15.0 \|\| ^26.0.0`，实测 Node v26.10.0 |
| jiti `< 2.2.0` 不再支持 | 无 | ✅ 已验证无影响 | 配置为 CommonJS（`module.exports`），不经 jiti |
| 旧 flag 残留（`ESLINT_FLAGS` / `ESLINT_USE_FLAT_CONFIG`） | 无 | ✅ 已验证无影响 | 全仓 `rg` → 0 命中 |

### B-1 预检（已完成）：Electron IPC 的 `Error.cause` 序列化风险

评审提出的关键风险：`electron/` 下 3 处 `preserve-caught-error` 修复会挂载 `cause`，若原始错误对象不可序列化，穿过 IPC 边界时可能抛 `DataCloneError`。

**实测结论：风险不成立。** 逐处核实被捕获对象的性质：

- `electron/ipc/booksource-bundle.ts:78` / `:104` —— 捕获的是 `JSON.parse` 抛出的 **`SyntaxError`**（原生错误，仅含 message/stack）
- `electron/auto-import.ts:251` —— 捕获的是 `processBuffer()` 抛出的错误；核对该函数全部 throw 点（`:65`-`:107`），抛出的均为原生 `new Error(...)`，**无 DOM 节点引用、无 Proxy、无自定义类实例**

**补充排查（覆盖全部 IPC 路径，非仅单一 handler）**：

| 排查项 | 命令 | 结果 |
|---|---|---|
| 是否有 `event.reply` / `event.sender.send` 传原始 Error | `rg "event\.(reply\|sender\.send)\(" electron/` | **0 命中** —— 主进程从不主动 push 错误对象 |
| IPC 返回的 `error` 字段形态 | `rg "error:\s*[^,)]*" electron/ipc/*.ts` | 全部为**字符串**（`'timeout'` / `'invalid-url'` / `msg` 等），无 Error 对象穿越 |
| 渲染端是否直接读 `.cause` | `rg "\.cause" src/` | **0 命中**（仅 `db.service.spec.ts` 一处测试断言，非生产代码） |
| 渲染端是否间接读 `.cause` | `rg "JSON\.stringify\([^)]*err" / "Object\.(entries\|keys\|values)\([^)]*err" / "\.\.\.err" src/` | **仅 1 处命中**：`global-error-handler.ts:33` 的 `JSON.stringify(error).slice(0, 300)` |

**`global-error-handler.ts:33` 不构成风险**，理由：该分支位于 `else` 兜底链末端，仅当 error **既非 `Error` 实例、又非字符串、又无 `message` / `ngOriginalError` / `stack`** 时才触发。挂 `cause` 的 Error 必然命中 `error instanceof Error` 分支（走 `msg = error.message`），**永远不会进入 `JSON.stringify` 分支**。

**错误传播路径确认**：

- `booksource-bundle-handler.ts:126-129` —— handler 内 `catch` 后**只取 `.message` 返回**（`return { error: (err as Error).message, entries: [] }`），错误**不穿 IPC**
- 渲染端 catch 惯例统一为 `(e as Error).message`（58 处）或 `.message ?? String(...)`（3 处）—— **无一处消费 `cause`**

**结论**：即便 `cause` 被 Structured Clone 序列化，也只会多带一个纯原生 Error 对象；渲染端不读、无格式变化、无 `DataCloneError` 风险。修复时挂 `cause: e as Error` 即可，无需降级为 `String(e)`。

## 任务拆解与子任务清单

- [x] **B-0 前置验证：`eslint.config.js` 在 ESLint 10 下的加载行为**（阻塞后续）
  本项目配置为 CommonJS（`module.exports = tseslint.config(...)`）。需验证 ESLint 10 下加载无失败、无 deprecation warning。
  **实测结果**：`eslint --version` = v10.16.0，CommonJS 配置加载成功、**无 deprecation warning**，命中数与 ESLint 9 下完全一致（12 处），确认非加载失败。
- [x] **B-1 修复 7 处 `preserve-caught-error`**（保持 ESLint 9 下行为等价）
  挂载 `cause`：`throw new Error(msg, { cause: err })`
  **约束**：
  - `cause` 仅作附加属性，不影响 `message` / `stack` 主链
  - 已确认 3 处 `electron/` 下的原始错误均为原生 Error，可安全序列化（见 B-1 预检）
  - `smart-rules.ts` 的 3 处在渲染进程，不经 IPC，无序列化考量
- [x] **B-2 修复 5 处 `no-useless-assignment`**（保持行为等价）
  **约束**：**逐处确认赋值右侧表达式无副作用**（函数调用、属性 getter、Proxy 等）。若有副作用，改为保留求值但消除赋值目标（如提取为独立语句），**不得直接删掉整个表达式**。
  已知各处的右侧均为纯计算（`new URL(...).origin`、`fs.realpathSync(...)`、`JSON.parse(...)`、`executeJavaScript(...)` 等），但仍需逐处确认后再改。
- [x] **B-3 升级 ESLint 版本**
  `eslint` → `10.16.0`、`@eslint/js` → `10.0.1`（同步 `eslint.config.js` 中 `require('@eslint/js')` 的引用版本）
- [x] **B-4 复跑 `eslint:recommended` 全量检查**
  确认修完 12 处后**无额外违规**（评审 B3 建议的闭环步骤）
  **实测**：241 个文件 **0 error / 0 warning**
- [x] **B-5 逐条评估上表其余 breaking change**
  每条标注「已验证无影响 / 需评估 / 需修复」
- [x] **B-6 全量验证 + CI**
- [x] **B-7 补齐 B-1 / B-2 与 B-3 之间的执行间隙防护**
  `preserve-caught-error` / `no-useless-assignment` 是 ESLint 10 新规则，ESLint 9 下不强制。若 B-1/B-2 完成后 B-3 延迟，期间新增代码可能引入新违规而不被 CI 捕获。
  **缓解**：在 B-1/B-2 所在 commit 的 code review 中人工核对这两条规则；或临时在 `eslint.config.js` 中显式开启这两条规则（ESLint 9 下规则名不存在会报配置错误，故采用前者）。
  **实际**：B-1 / B-2 / B-3 在同一 session 内连续完成，间隙窗口为零。

## 各子任务具体改动内容

### B-1 修复模式（示意，实际以逐处上下文为准）

```ts
// 修复前
} catch (err) {
  throw new Error(`content JSON 解析失败（${safe}）: ${(err as Error).message}`);
}
// 修复后
} catch (err) {
  throw new Error(`content JSON 解析失败（${safe}）: ${(err as Error).message}`, {
    cause: err,
  });
}
```

### B-2 修复模式（示意）

```ts
// 修复前
let allowed = false;
try {
  allowed = devOrigin ? new URL(url).origin === devOrigin : url.startsWith('file://');
} catch {
  allowed = false;
}
// 修复后（右侧为纯计算，无副作用）
let allowed: boolean;
try {
  allowed = devOrigin ? new URL(url).origin === devOrigin : url.startsWith('file://');
} catch {
  allowed = false;
}
```

**注意**：仅在确认右侧无副作用时才能直接去掉初始化值；否则须保留求值。

### B-3 版本改动

```jsonc
"@eslint/js": "^10.0.1",
"eslint": "^10.16.0",
```

## 预期效果与验收标准

- [x] `npm run lint` —— **241 文件 0 error / 0 warning**（ESLint 10 全量）
- [x] `npm test` —— **76 文件 / 1237 用例全绿**（B-1 / B-2 改动了业务代码，已跑全量）
- [x] `npm run build` —— 通过（0 error / 0 warning）
- [x] `npm run format:check` —— 通过
- [x] `npx tsc -p tsconfig.app.json --noEmit` —— 0 错误（无 TS2454）
- [x] `npx tsc -p electron/tsconfig.electron.json --noEmit` —— 0 错误
- [x] CI pipeline 全绿（`.github/workflows/ci.yml`，Node 24 + `npm ci`，版本由 `package-lock.json` 锁定，与本地一致）
- [x] 12 处修复逐条复核：确认 `cause` 挂载不改变现有错误信息语义；确认无用赋值消除未改变运行时行为

### Electron 运行时冒烟测试（10/10 PASS）

单测无法完全覆盖主进程与渲染进程的运行时交互，故对三条被改动的关键路径做了 Electron 45 headless 实跑：

| # | 验证项 | 结果 |
|---|---|---|
| 1 | 渲染进程发起的外部导航被 `will-navigate` 拦截（main.ts `allowed`） | PASS — `prevented=1`，URL 未变为外部站点 |
| 2 | 拦截后仍停留在原页面 | PASS |
| 3 | bundle 非法 JSON 抛出且 message 不变 | PASS — `bundle JSON 解析失败: Expected property name or '}' in JSON at position 2` |
| 4 | `cause` 已挂载且为原始 `SyntaxError` | PASS — `cause=SyntaxError` |
| 5 | 合法 bundle 正常解析 | PASS |
| 6 | 迁移报告：文件不存在返回 null | PASS |
| 7 | 迁移报告：解析失败返回 null | PASS |
| 8 | 迁移报告：解析失败后文件被删除 | PASS |
| 9 | 迁移报告：解析成功返回对象 | PASS |
| 10 | 迁移报告：读取后文件被删除 | PASS |

> 冒烟脚本为临时产物，已清理，未纳入仓库。

## 遗留技术债（不在本任务范围）

代码级外部审查提出 2 条「重要」级问题。经独立核实**均为改动前既有问题，本次改动未使其恶化**，按「保持改动聚焦」原则不纳入本次修复，登记待后续处理。

### L-1 `auto-import.ts` 的 fallback 失败会吞掉原始错误

`electron/auto-import.ts:251` 附近：

```ts
} catch (e) {
  const reason = (e as Error).message;
  const saved = await fallbackSaveDialog(rawName, null, result.bytes);  // ← 可能抛
  throw new Error(..., { cause: e });
}
```

`fallbackSaveDialog`（同文件 `:130`-`:158`）内的 `fs.writeFileSync` / `fs.copyFileSync` **未包 try** —— 磁盘满、权限不足时会抛出，该异常直接向上传播，**原始错误 `e` 完全丢失**，新增的 `cause: e` 永远不会被执行。

**为何本次不做**：属既有设计缺陷，与「升级 ESLint / 修复 lint 违规」主题无关；修复会改变错误传播路径（需新增 catch 并重新组织消息），属行为改动而非 lint 整改。
**建议后续**：为 `fallbackSaveDialog` 的文件写入加 try，失败时抛出带原始 `cause` 的新错误。

### L-2 `(e as Error).message` 对非 Error 抛出值不安全

6 处使用 `(e as Error).message` 拼接错误消息（`booksource-bundle.ts:78`、`:104`，`smart-rules.ts:173`、`:217`、`:314`，`auto-import.ts:251`）。JS 允许 `throw` 任意值；若 `e` 为 `null`/`undefined`，属性访问本身会抛 `TypeError`，导致 catch 块自身崩溃。

**实测判定：本仓库当前不构成实际风险** —— 逐处核实各 catch 实际捕获的类型：

| 位置 | 捕获来源 | 实际类型 |
|---|---|---|
| `booksource-bundle.ts:78`、`:104` | `JSON.parse` | `SyntaxError`（ECMAScript 规范保证） |
| `smart-rules.ts:173` | `new RegExp` | `SyntaxError`（规范保证） |
| `smart-rules.ts:217`、`:314` | `DOMParser.querySelector*` | `DOMException`（DOM 规范保证） |
| `legado-parser.ts:45` | `fetch` 失败 | `TypeError`（规范保证，且已用 `?? e` 兜底） |
| `auto-import.ts:251` | `processBuffer` | 显式 `new Error(...)`（`:81`-`:98` 逐处核实） |

**为何本次不做**：属既有健壮性债，非 lint 违规；且当前代码路径下不可达。
**建议后续**：抽取 `errorMessage(e: unknown): string` 公共 helper，7 处统一使用，兼顾 `null`/`undefined` 与非 Error 值。

## 风险评估与缓解措施

| 风险 | 等级 | 缓解 |
|---|---|---|
| `cause` 挂载改变 Error 对象结构 | 低 | `cause` 仅为附加属性，不影响 `message`/`stack`；已确认渲染端从不消费 `.cause` |
| 消除无用赋值时误删有语义作用的赋值 | **中** | 逐处确认右侧无副作用；若有副作用则保留求值；全量测试为准 |
| Electron IPC 序列化 `cause` 触发 `DataCloneError` | 低（已排除） | B-1 预检确认 3 处原始错误均为原生 Error；且 handler 层只取 `.message`，错误不穿 IPC |
| ESLint 10 修完 12 处后仍有额外 `recommended` 违规 | 中 | B-4 专设复跑步骤，发现即追加修复 |
| ESLint 10 引入其他未预见的 breaking change | 低 | B-5 逐条清单化评估；配置为 CommonJS、不经 jiti、且已实测可正常加载 |
| CI 与本地 ESLint 版本不一致 | 低 | CI 用 `npm ci`，版本由 `package-lock.json` 锁定，与本地一致 |

### 回滚方案

「先修代码、后升版本」策略使回退解耦：

```bash
# 仅回退 ESLint 10 升级，恢复 9.39.5
git revert <B-3 版本升级 commit>
```

B-1 / B-2 的代码修复**保留不变** —— 它们在 ESLint 9 下行为等价且通过全量测试，回退版本不影响其正确性。

## 实施顺序与依赖关系

```
B-0 前置验证（阻塞）
  └→ B-1 + B-2 代码修复（可并行，无相互依赖）
        └→ B-3 版本升级
              └→ B-4 全量 recommended 复跑
                    └→ B-5 breaking change 逐条评估
                          └→ B-6 全量验证 + CI
```

**依赖外部审查**：B-1 / B-2 触及 `electron/` 主进程与 `src/` 业务代码，属跨目录改动，按仓库约定需在实施后做代码级外部审查。

**预估工时**：4–8 小时（12 处代码修复 + 版本升级 + breaking change 评估 + 回归测试）。

## 备注

- 2026-11-29：与「Angular 22.3 编译标志」「TypeScript 7 评估」同批立项。本任务独立于前者，无技术耦合。
- 2026-11-29：ESLint 保持 9.39.5 原本是用户的明确要求；其后用户指示「开始根据计划完整、全自动实施」，据此完成本任务全部 8 个子任务，ESLint 升至 10.16.0。
- 2026-11-29：代码修复（B-1/B-2）与版本升级（B-3）分两个 commit，便于独立回退。

## 验收结果

2026-11-29 实测全部通过：

- ESLint 10 全量 lint：**241 文件 0 error / 0 warning**
- vitest：**76 文件 / 1237 用例全绿**
- 双端 `tsc --noEmit`：0 错误（无 TS2454）
- `npm run build`：通过；`npm run format:check`：通过
- Electron 45 headless 冒烟测试：**10/10 PASS**
- 外部评审 3 轮（requirement / plan / code）均 APPROVED，2 条重要级既有问题已登记为 L-1 / L-2

**未验证项**：macOS / Windows 平台行为（本次仅 Linux x64 实跑）；真实 CF 过盾与远程抓取链路（未在真实网络下触发）。

## External Review Opinion

### Round 1/10 — kind: `requirement`（需求分析）

**结论**：APPROVED（附 8 条 risks，无阻塞项）

与本任务直接相关的评审建议及处置：

| 评审建议 | 处置 |
|---|---|
| **B1** Electron IPC 序列化 `Error.cause` 可能泄漏嵌套错误对象或触发 `DataCloneError` | ✅ **已完成预检** —— 确认 3 处原始错误均为原生 Error；handler 层只取 `.message` 不穿 IPC；渲染端 `rg "\.cause"` 零命中。结论：风险不成立，修复约束已写入本文件 |
| **B2** `eslint.config.js` CommonJS 加载未验证 | ✅ 已实测 —— ESLint 10 成功加载并输出 lint 结果；降级为 B-0 前置复测项 |
| **B3** 其余 breaking change 评估缺少清单化 | ✅ 采纳 —— 已建立 12 项清单表，逐项标注「已验证无影响 / 有影响 / 低风险」；并增设 B-4 复跑子任务闭环 |
| **B4** 缺回滚方案 | ✅ 采纳 —— 见「回滚方案」章节 |
| **B5** 无用赋值右侧可能含副作用 | ✅ 采纳 —— 写入 B-2 的硬约束，并给出「保留求值但消除赋值目标」的备选手法 |
| **D1** 缺工时估算 | ✅ 采纳 —— 4–8 小时 |
| **D2** CI 验证缺失 | ✅ 采纳 —— 验收标准补入 CI 全绿（已核实 `.github/workflows/ci.yml` 存在） |
| **D3** 12 vs 11 计数歧义 | ✅ 采纳 —— 重跑 ESLint 10 得到精确清单，确认为 **7 + 5 = 12**，见「问题分析与现状」 |

评审对「ESLint 10 与 TS 7 应各自独立 task、TS 7 降级为监控项」的判断已采纳 —— 见 TypeScript 7 监控记录。

### Round 2/10 — kind: `plan`（实施计划，编码前）

**结论**：APPROVED（3 条 risks，无阻塞项）

| 评审建议 | 处置 |
|---|---|
| B-5 知识盲区前置化（12 项 breaking change 清单未在评审材料中列出） | ✅ 说明：清单实际完整存在于本文件「ESLint 10 其余 breaking change 的影响预判」表（13 行），评审材料为节选所致；本次已把该表更新为**逐条实证结论**（新增「实证依据」列） |
| 补充手工冒烟测试（Electron 主进程与渲染进程交互难被单测覆盖） | ✅ 采纳 —— 已增加 Electron 45 headless 冒烟测试，覆盖 3 条改动路径共 10 项断言，全部 PASS（见「验收标准」章节） |
| 增量类型检查（B-1/B-2 后立即跑 tsc，尽早暴露 TS2454） | ✅ 采纳 —— B-1/B-2 完成后立即执行双端 `tsc --noEmit`，均 0 错误 |
| Commit 提交粒度细化 | ✅ 采纳 —— B-1/B-2（代码修复）与 B-3（版本升级）分两个 commit，便于独立回退 |

### Round 3/10 — kind: `code`（代码审查，实施后）

**结论**：无阻断问题，建议合入。回归风险评估：B-1「极低」、B-2「极低」、B-3「低」。

评审逐项确认：

- **7 处 `cause` 挂载全部正确指向原始 catch 变量**（无一处指错变量）
- **Error 链深度恒为 1** —— 每处均为 `catch (e) → throw new Error(..., { cause: e })`，新 Error 是全新对象，无自引用、无环
- **类型安全** —— `ErrorOptions.cause` 为 `unknown`，catch 变量在 `strict` 下亦为 `unknown`，赋值安全；运行时 `cause` 只是普通属性引用，不遍历不序列化
- **5 处 `no-useless-assignment` 的控制流逐条复核通过** —— TS CFA 对两种形态均正确建模：catch 中 `continue`/`return`（不落后续代码）与 catch 中直接赋值（落到后续代码）；`tsc --noEmit` 0 错误佐证
- **被删初始值均为无副作用字面量**（`null` / `''` / `false`），无一处有语义含义
- **`main.ts:168` 的 `pom-local` 路径遍历防护**：删除初始值在安全性上更优 —— 初始值 `''` 若被误用反而可能使安全校验通过空字符串

评审提出 2 条「重要」级问题，经独立核实**均为改动前既有问题，本次未使其恶化**，已登记为遗留技术债（见「遗留技术债」章节 L-1 / L-2）：

| 评审意见 | 处置 |
|---|---|
| **I-1** `auto-import.ts:251` 的 `fallbackSaveDialog` 自身抛出时会吞掉原始错误 `e`，`cause: e` 永不执行 | ✅ 登记为 **L-1** —— 核实 `fallbackSaveDialog`（`:130`-`:158`）的 `fs.writeFileSync`/`copyFileSync` 未包 try，缺陷成立；属既有设计缺陷，非 lint 违规，不纳入本次 |
| **I-2** `(e as Error).message` 对非 Error 抛出值不安全（`throw null` 时属性访问会抛 TypeError） | ✅ 登记为 **L-2** —— 逐处核实 7 处 catch 实际捕获类型（`SyntaxError` / `DOMException` / `TypeError` / 显式 `new Error`），**当前代码路径不可达**；属既有健壮性债，不纳入本次 |
| **I-6** 错误消息含用户文件路径，`cause` 链可能引入额外敏感信息 | ✅ 已确认项目**无错误上报机制**（仅 `console.error` + Toast），`global-error-handler.ts` 只取 `message`/`stack`，不递归打印 `cause` 链 —— 不构成风险 |
