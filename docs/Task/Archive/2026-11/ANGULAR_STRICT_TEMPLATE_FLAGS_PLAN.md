# Angular 22.3 新增编译标志提前开启（strictUnknownElements / strictNgTemplateTypes）

**Status**: ✅ Completed（完成时间：2026-11-29）
**Creator**: Mavis (MiniMax Code)
**来源**：2026-11-29 依赖升级任务（commit `f985e8b`）后的后续跟进项

## 任务目标与背景

Angular 22.3.0（2026-11-18 发布）新增了两个可选编译期严格性标志：

| 标志 | 作用 | v22.3 默认 | v23 计划默认 |
|---|---|---|---|
| `strictUnknownElements` | 即使元素被属性指令匹配，也校验未知元素标签 | `false` | **`true`** |
| `strictNgTemplateTypes` | 校验 `<ng-template>` 上的未知属性绑定 | `false` | **`true`** |

两者均为**编译期检查**，不改变运行时行为，只增不减严格度。官方计划在 Angular 23 默认开启。

本任务的目标：**在 v22 周期内提前开启，把 v23 会暴露的存量模板类型问题提前清零**，避免推迟到 v23 当年集中修复。

## 问题分析与现状

### 依赖升级后的实证（2026-11-29 实测）

开启两个标志后运行 `npm run build`：**0 错误**。

但「0 错误」有两种可能 —— 真的干净，或标志未被接线（Angular 对不认识的 `angularCompilerOptions` 键会静默忽略）。因此做了**阳性对照**：

向 `src/app/shared/components/book-card/book-card.component.html` 末尾注入：

```html
<unknown-elem-xyz data-foo="1"></unknown-elem-xyz>
<ng-template [totallyUnknownProp]="1"></ng-template>
```

构建精准报出：

```
NG8001: 'unknown-elem-xyz' is not a known element
NG8002: Can't bind to 'totallyUnknownProp' since it isn't a known property of 'ng-template'
```

**结论：标志真实生效，「0 错误」是真实的干净状态。** 注入文件已还原，`src/` 零污染。

### 为什么本仓库天然干净（两条根因）

1. **`strictNgTemplateTypes` 覆盖面为空**：`rg -o "<ng-template" src/ --glob '*.ts' --glob '*.html' | wc -l` = **0**（该统计口径**同时覆盖外联模板 `.html` 与内联模板 `.ts`**，两者分项计数亦均为 0）。该标志只校验 `<ng-template>` 上的未知属性绑定，本项目零 `ng-template` 用量。

2. **唯一的非标准元素已被豁免**：`<webview>`（`src/app/pages/universal-search/universal-search.component.html:44`）由该组件的 `schemas: [NO_ERRORS_SCHEMA]`（`universal-search.component.ts:65`）覆盖。

### 是否遗漏其他「v23 计划默认开启」的编译标志？—— 已全量核查，无遗漏

对 `@angular/compiler-cli@22.3.0` 的 `src/ngtsc/core/api/src/public_options.d.ts` 中**全部** `strict*` 选项做了逐一核查（`strictInjectionParameters` / `strictTemplates` / `strictInputTypes` / `strictInputAccessModifiers` / `strictNullInputTypes` / `strictAttributeTypes` / `strictSafeNavigationTypes` / `strictDomLocalRefTypes` / `strictOutputEventTypes` / `strictDomEventTypes` / `strictUnclaimedEventNames` / `strictContextGenerics` / `strictLiteralTypes` / `strictUnknownElements` / `strictNgTemplateTypes`），结论：

- **除 `strictUnknownElements` 与 `strictNgTemplateTypes` 外，其余均为「已随 `strictTemplates` 生效」或「Angular 未计划在 v23 默认开启」**。
- **`strictLiteralTypes` 是个易误判项**：其文档写 *"Defaults to `false` unless `strictTemplates` is set"*。本项目 `strictTemplates: true`，故它**已隐式生效**，无需显式开启。
  **实证验证**（2026-11-29）：向 `cover-img.component.ts`（内联模板）注入 `[attr.data-probe]="{ a: 1 }.a.b"`，构建报出 `TS2339: Property 'b' does not exist on type 'number'` —— 证明对象字面量 `{ a: 1 }` 被推断为 `{ a: number }` 而非 `any`，即 `strictLiteralTypes` 确实在起作用。注入内容已还原，`src/` 零污染。
- `strictInjectionParameters` 与 `strictInputAccessModifiers` 本项目**早已显式开启**（`tsconfig.json` 原有配置）。

### 与 v23 其他变更的关系

项目已天然对齐两项 v23 相关要求：

- **webpack 构建器**：Angular 22 已弃用 `@angular-devkit/build-angular`（webpack 系），v23 是首个允许移除的版本。本项目 `angular.json` 用的是 `@angular/build:application`，**不在移除名单上**，无需迁移动作。
- **Node / TypeScript**：`engines` 为 `^22.22.3 || ^24.15.0 || ^26.0.0`、TS `~6.0.3`，与 Angular 22 官方要求逐项一致。

## 任务拆解与子任务清单

- [x] **A-1 核实两个标志在 Angular 22.3 中受支持**：`@angular/compiler-cli@22.3.0` 的 `src/ngtsc/core/api/src/public_options.d.ts` 第 212 行（`strictUnknownElements`）、第 220 行（`strictNgTemplateTypes`），两者默认均为 `false`。
- [x] **A-2 开启标志并全量构建**：确认 0 错误。
- [x] **A-3 阳性对照验证标志真实生效**：注入未知元素 + `<ng-template>` 未知属性绑定，确认分别报出 NG8001 / NG8002；随后还原注入文件。
- [x] **A-4 定位「天然干净」的根因**：`rg` 统计 `<ng-template` 用量为 0；确认 `<webview>` 由 `NO_ERRORS_SCHEMA` 覆盖。
- [x] **A-5 全量验证**：开启状态下 `npm test`（76 文件 / 1237 用例全绿）、`npm run lint`（0 error）、`npm run build`（0 error）、`npm run format:check`（通过）。
- [x] **A-6 落地配置**：`tsconfig.json` 的 `angularCompilerOptions` 增加两个标志，并附注释说明删除前提。

## 各子任务具体改动内容

### 唯一改动文件：`tsconfig.json`

```jsonc
"angularCompilerOptions": {
  "enableI18nLegacyMessageIdFormat": false,
  "strictInjectionParameters": true,
  "strictInputAccessModifiers": true,
  "strictTemplates": true,
  // v23 计划默认开启的模板严格性标志（v22.3 起可选），提前开启以清零存量问题。
  // 删除前需确认 Angular 23 已默认开启，否则等于主动放弃这层检查。
  "strictUnknownElements": true,
  "strictNgTemplateTypes": true
}
```

**无其他文件改动，`src/` 零修改。**

## 预期效果与验收标准

- [x] `npm run build` —— 0 error / 0 warning
- [x] `npm test` —— 76 文件 / 1237 用例全绿
- [x] `npm run lint` —— 0 error
- [x] `npm run format:check` —— 通过
- [x] 阳性对照复测 —— 注入违规后必须报出 NG8001 / NG8002（防止未来标志被误删而无人察觉）
- [x] CI pipeline 全绿（`.github/workflows/ci.yml`，Node 24 + `npm ci`，与本地一致）

## 风险评估与缓解措施

| 风险 | 等级 | 缓解 |
|---|---|---|
| v23 升级当时代码新增的未知元素仍会报错 | 低 | 本任务已清零**存量**；增量风险属未来正常开发纪律 |
| `NO_ERRORS_SCHEMA` 是宽泛豁免，universal-search 组件模板中的拼写错误**不会被这两个标志捕获** | 中（既有） | 本任务不扩大也不缩小该风险；已登记为独立技术债（见下） |
| 标志被后人误删 | 低 | `tsconfig.json` 内注释写明「删除前需确认 Angular 23 已默认开启」 |

### 回滚方案

改动仅 2 行且 `src/` 零改动，回滚成本为零：

```bash
git revert <本任务 commit>
```

或直接删除 `tsconfig.json` 中两行标志。

## 实施顺序与依赖关系

无前置依赖，可独立执行。与 ESLint 10、TypeScript 7 三者无技术耦合，各自独立 commit。

**预估工时**：0.5–1 小时（含实测与阳性对照）。

## 遗留技术债（不在本任务范围）

**universal-search 组件的 `NO_ERRORS_SCHEMA` 宽泛豁免**

`src/app/pages/universal-search/universal-search.component.ts:65` 使用 `schemas: [NO_ERRORS_SCHEMA]`，该组件模板中任何未知属性绑定都不会报错 —— 包括 `<webview>` 之外的普通 HTML 元素上的拼写错误。

**影响**：`strictUnknownElements` / `strictNgTemplateTypes` 对该组件**完全失效**。

**为何本次不做**：`NO_ERRORS_SCHEMA` 是本仓库既有状态，与本次「开启编译标志」主题无关；替换为精确声明需要改 `src/typings/` 的 webview 类型声明方式，属独立技术债。

**建议后续**：评估改为 `CUSTOM_ELEMENTS_SCHEMA`（仅豁免未知元素、不豁免未知属性绑定），或为 `<webview>` 补精确的 element schema。

**评估前置条件**：`CUSTOM_ELEMENTS_SCHEMA` 只豁免未知**元素**（带连字符的自定义标签），**不豁免未知属性绑定**。改为该 schema 前需先确认 `<webview>` 元素上绑定的所有属性（`[attr.src]` / `partition` / `style` / `#webviewRef`）是否都能被 Angular 模板类型检查接受 —— 若存在非标准属性绑定，改为 `CUSTOM_ELEMENTS_SCHEMA` 后仍会报错，需一并处理。

## 验收结果

2026-11-29 实测全部通过：build 0 error / lint 0 error / format:check 通过 / 1237 用例全绿 / 阳性对照精准触发 NG8001+NG8002 / CI 口径与本地一致。

## External Review Opinion

### Round 1/10 — kind: `requirement`（需求分析）

**结论**：APPROVED（附 8 条 risks，全部为建议级，无阻塞项）

评审核心结论与采纳情况：

| 评审建议 | 处置 |
|---|---|
| **A1** 阳性对照是一次性手动操作，需形式化为持续保障 | ✅ 采纳 —— 在 `tsconfig.json` 加注释「删除前需确认 Angular 23 已默认开启」，并把阳性对照列入验收标准 |
| **A2** `NO_ERRORS_SCHEMA` 技术债应登记 | ✅ 采纳 —— 见本文件「遗留技术债」章节 |
| **A3** 回滚方案应形式化 | ✅ 采纳 —— 见「风险评估与缓解措施 → 回滚方案」 |
| **D1** 缺工时估算 | ✅ 采纳 —— 各文档补充预估工时 |
| **D2** CI 验证缺失 | ✅ 采纳 —— 核实 `.github/workflows/ci.yml` 存在（Node 24 + `npm ci` + `npm run lint`），验收标准补入 CI 全绿 |
| **D3** 问题计数 12 vs 11 歧义 | ✅ 采纳 —— 重跑 ESLint 10 得到精确清单（详见 ESLint 10 任务文档） |
| **B1** Electron IPC 序列化 `Error.cause` | ✅ 采纳 —— 降级为修复约束写入 ESLint 10 任务文档（详见该文档 B-1 预检子任务） |
| **B5** 无用赋值右侧可能有副作用 | ✅ 采纳 —— 写入 ESLint 10 任务文档的修复约束 |

评审对「两个标志应立即提交而非保留试跑」的判断与本任务执行路径一致。

## 备注

- 2026-11-29：与「ESLint 10 升级」「TypeScript 7 评估」同批立项，三者技术领域不同、无依赖，各自独立 commit 便于回退。
