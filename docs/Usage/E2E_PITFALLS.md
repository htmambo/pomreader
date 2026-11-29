# E2E 测试避坑指南

> 记录本仓库 Playwright E2E 的环境陷阱与正确写法。每条都附**根因**与**实测依据**，
> 避免后人重构 e2e 时复发 —— 尤其是那种「改了断言就变红、但报错与真实原因无关」的问题。
>
> 收录标准：踩过一次、且**根因不在报错信息里**的坑。纯用法问题（怎么写断言）不收。

## 目录

- [P-1 Playwright 鼠标初始位置为 (0,0)](#p-1-playwright-鼠标初始位置为-00)
- [P-2 CSS transition 中间帧](#p-2-css-transition-中间帧)
- [P-3 配置文件必须在仓库根](#p-3-配置文件必须在仓库根)
- [P-4 `/search` 路由只渲染空占位组件](#p-4-search-路由只渲染空占位组件)
- [P-5 `/reader/:bookId/:chapterId` 是 lazy load + stub 数据会 404](#p-5-readerbookidchapterid-是-lazy-load--stub-数据会-404)
- [P-6 导入按书名去重](#p-6-导入按书名去重)
- [P-7 浏览器模式没有 Electron IPC](#p-7-浏览器模式没有-electron-ipc)
- [P-8 e2e 是浏览器模式，不是 Electron](#p-8-e2e-是浏览器模式不是-electron)

---

## P-1 Playwright 鼠标初始位置为 (0,0)

**症状**：断言元素「默认折叠态」宽度时读到展开态的值。

```ts
await expect(rail).toHaveCSS('width', '64px');   // 实测 200px
```

**根因**：Playwright 的鼠标初始位置是 `(0,0)`。本仓库侧栏图标轨 `.rail` 元素恰好位于
`x=0, y=0`（左上角，宽 64px）→ 页面渲染后 `mouseenter` 立即触发 → app 的
`mouseenter` handler 把 `expanded` signal 置 true → rail 展开为 200px。

**实测依据**（探针，2026-11-29）：

```
BEFORE_MOVE:  width=179.938px  class="rail expanded"  x=0 y=0
AFTER_MOVE:   width=64px       class="rail"
```

`179.938px` 是 180ms transition 的中间帧，说明它是被**动画**驱动的，不是静态状态。

**正确写法**：断言默认态前，先把鼠标移出 rail。落点选语义上确定在 rail 之外的元素 ——
本仓库侧栏恒占 64px，内容区 `nz-content` 自 `x=64` 起：

```ts
await test.step('把鼠标移到 rail 外（避免 (0,0) 误触发 mouseenter）', async () => {
  await page.locator('nz-content').first().hover();
});
```

**为什么不用视口右下角坐标**：`vp.width-10, vp.height-10` 可能命中 back-top / FAB /
cookie banner 等悬浮元素；且靠视口几何极值，跨视口回归脆弱。

**为什么不用 `page.locator('main')`**：本仓库**没有** `<main>` 标签（已 `rg` 核实），
用 `nz-content` —— 它是实际存在的内容区容器。

**失效条件**：若 Playwright 改默认鼠标位置为视口中心，本段可移除。

> 历史：此问题导致 CI 自 2026-09-29（`97cf12d`）起持续失败 15 次，直到
> 2026-11-29（`d155157`）修复才首次全绿。

---

## P-2 CSS transition 中间帧

**症状**：`toHaveCSS` 断言偶尔读到动画中间值。

**根因**：rail 有 `transition: width 180ms ease`。class 移除（`expanded` 摘掉）与宽度
收敛到目标值之间有 180ms 空档。

**实测依据**（探针，2026-11-29）：

```
类移除瞬间宽度 = 164.359px          ← class 已移除，但 transition 未结束
toHaveCSS 收敛耗时 = 211ms → 64px   ← toHaveCSS 轮询等到稳定值
```

**正确写法**：把「等 class 移除」与「等 transition 收敛」显式拆成两步 —— 前者语义清晰，
后者由 `toHaveCSS` 的轮询保证：

```ts
await expect(rail).not.toHaveClass(/expanded/);   // 先等 class 摘掉
await expect(rail).toHaveCSS('width', '64px');    // 再等宽度收敛（轮询）
```

**注意**：只写 `toHaveCSS` 也能过（它会轮询），但那把「等 transition」变成了隐性依赖；
显式写出来后人才能看懂断言在等什么。

---

## P-3 配置文件必须在仓库根

**症状**：`playwright test` 报 0 tests，或把 vitest 单测当 e2e 跑。

**根因**：找不到配置时回落默认值 —— `testDir=cwd` + 默认 `testMatch`，会**误收全部
vitest 单测**（2026-11-29 实测：`src/` + `electron/` 下共 **76 个** `*.spec.ts`）。

> `playwright.config.ts` 内的注释写的是「54 个」—— 那是写注释时的旧值，实际数量已随
> 单测增长到 76 个。**结论不变**：配置一旦失效，会把整个 vitest 套件误当 e2e 跑。

**正确写法**：`playwright.config.ts` 固定放在仓库根，且显式声明收窄范围：

```ts
testDir: './e2e',
testMatch: /.*\.spec\.ts$/,
```

**注意**：`vitest.config.ts` 与 `playwright.config.ts` 同在仓库根，两者靠 `testDir` /
`testMatch` 区分。移动任一配置都要同步另一个的排除逻辑。

---

## P-4 `/search` 路由只渲染空占位组件

**症状**：断言 `/search` 页面的搜索输入框超时失败。

**根因**：`/search` 路由的组件是 `SearchPlaceholderComponent`，其 `template: ''`（空模板）。
万能搜索已改为 **AppComponent 外壳常驻保活** —— webview 元素一旦离开 DOM 就销毁 guest，
路由切换会丢失 URL / 历史 / 滚动，因此真正的 `<app-universal-search>` 由外壳常驻挂载，
用 `display:none` 隐藏。

**实测依据**：`src/app/pages/universal-search/search-placeholder.component.ts` 的
`template: ''`；`src/app/app.routes.ts:15-21` 的路由注释；`app.component.ts:153`
的常驻挂载。

**正确写法**：断言对象是 `app-universal-search` **内部**的地址栏与按钮，不是路由占位组件：

```ts
await page.goto('#/search');
const searchPanel = page.locator('app-universal-search');
await expect(searchPanel.locator('input[placeholder="输入网址或搜索词，回车跳转"]')).toBeVisible();
```

---

## P-5 `/reader/:bookId/:chapterId` 是 lazy load + stub bookId 会被重定向回书架

**症状**：断言阅读页元素时超时失败；或 `toHaveURL(/\/reader\//)` 偶发失败。

**根因**（两层）：

1. 阅读页路由走 `loadComponent`（lazy load），组件挂载需要时间。
2. 用**不存在的 stub bookId** 访问时，`reader.component.ts` 的 `ngOnInit` 找不到书 →
   `this.router.navigate(['/bookshelf'])` → **被重定向回书架**，URL 不再是 `/reader/...`。

**实测依据**（探针，2026-11-29）：stub bookId 访问后 URL 仍是
`http://localhost:4200/#/reader/stub-book-id/0` —— 因为重定向发生在 `await
this.books.whenLoaded()` 之后，探针在重定向落地前就取到了 URL。**这意味着该断言是
竞态的**：加不加等待都可能踩到不同结果。

**正确写法**：先断言 URL 可达，再给挂载与重定向留时间；不要在 stub 路由上断言依赖真实
数据的内容：

```ts
await page.goto('#/reader/stub-book-id/0');
await expect(page).toHaveURL(/\/reader\//);
await page.waitForTimeout(3_000);   // lazy load 挂载 + 重定向判定
```

**需要真实正文时**：走「导入本地 TXT」用例的路径（见 P-6），不要在 stub 路由上等正文。

**注意**：该用例断言的是「路由可达」，不是「阅读页可用」。若需覆盖阅读页渲染，
应先造真实数据（P-6 的导入路径），而非依赖 stub 路由。

---

## P-6 导入按书名去重

**症状**：同一条用例第二次跑时，断言「书架出现书卡」失败 —— 导入被当作重复条目跳过。

**根因**：导入按**书名**去重 —— 判定依据是 `LocalTxtImportService.titleOf(fileName)`
（文件名去扩展名）派生的 title，既比对书架已有书（`hasBook`），也比对**批次内同名**。
浏览器模式的数据落在 IndexedDB，同一 context 内跨用例可见。

**实测依据**：`import-local-txt.component.ts:241` 的 `duplicateNames` computed：

```ts
const title = this.importer.titleOf(e.name);
if (seen.has(title) || this.importer.hasBook(e.name)) dups.add(e.name);
```

**正确写法**：每个用例用**唯一书名**（现有实践，参见
`e2e/import-local-txt.spec.ts:38` 的 `nextBookTitle()`）：

```ts
let titleSeq = 0;
function nextBookTitle(): string {
  titleSeq += 1;
  return `E2E导入样书_${titleSeq}_${Date.now().toString(36)}`;
}
```

序号 + 时间戳双保险：序号保证同一次运行内互不相同，时间戳保证跨次运行也不撞车。

**注意**：`retries: 0`（CI 与本地统一不重试）—— 不要靠重试掩盖去重问题，重试只会让
书名再次撞车，掩盖真实失败原因。

---

## P-7 浏览器模式没有 Electron IPC

**症状**：断言 `window.pomAPI` 相关能力时找不到对象。

**根因**：e2e 跑的是浏览器（Chromium），不是 Electron。`window.pomAPI` 由 Electron 的
preload 注册，浏览器模式下不存在。

**降级行为**：PouchDB 后端按 `window.pomAPI.dbRequest` 是否存在选择 —— Electron 走 IPC
委托给隐藏 DB 窗口，纯浏览器回落**本地 IndexedDB**。

**正确写法**：浏览器模式下不要断言 `pomAPI` 存在；需要断言它**不存在**时，显式写出来
（这正是「确实在浏览器降级路径上」的证据）：

```ts
expect(await page.evaluate(() => typeof (window as any).pomAPI)).toBe('undefined');
```

---

## P-8 e2e 是浏览器模式，不是 Electron

**症状**：以为 e2e 会走 Electron 主进程 / preload / IPC，实际不会。

**说明**：e2e 的 `webServer` 跑 `npm run start`（= `ng serve`），起的是浏览器 dev server。
`nodeIntegration`、`contextIsolation`、preload 通道、IPC 契约**都不在 e2e 覆盖范围内**。

**覆盖盲区**（e2e 绿 ≠ 这些没问题）：

- Electron 主进程逻辑（`electron/main.ts`、IPC handler）
- preload 桥接与通道白名单
- `pom-local://` 协议处理与路径穿越防护
- 打包产物（asar 内的 node_modules 闭包）
- Electron 沙箱 / `contextIsolation` 行为

这些由 **vitest 单测**（`src/` + `electron/` 两侧）+ **打包验证**（`npm run verify:package`）
覆盖。若改动落在上述范围，e2e 全绿**不构成**验证。

---

## 附：CI e2e job 的一处冗余（2026-11-29 记录，未修）

`.github/workflows/ci.yml` 的 e2e job 里有一步 `npm run build:db-window`，但：

- e2e 跑浏览器模式，`src/` 与 `angular.json` **零引用** `db-renderer.js` / `db-window.html`
- e2e 的 webServer 命令是 `npm run start`（= `build:ng-zorro-css && ng serve`），**不构建** db-window

即该步骤对 e2e 无作用。删掉可省一点 CI 时间。**未改动** —— 属于 CI 配置调整，
与本指南的测试陷阱主题无关，留待独立决策。

---

## 相关文档

- `playwright.config.ts` —— e2e 配置（含位置说明注释）
- `docs/Task/Archive/2026-11/PERFORMANCE_OPTIMIZATION_ROUND3_PLAN.md:302` —— 首次记录 P-1 的存量失败
- `docs/Task/Archive/2026-11/ESLINT_10_UPGRADE_PLAN.md` —— 同批次的 lint 升级任务
