# 安全与性能加固（审计整改）

**Status**: ✅ Completed (completion time: 2026-12-05) (start time: 2026-12-05)
**创建时间**: 2026-12-05
**创建者**: 果农 / MCode

## 1. 任务目标与背景

2026-12-05 对本仓库做了一次静态安全/性能审计（源码阅读 + `npm audit`，未做运行时压测）。结论：安全基线在同类 Electron 应用里偏高，**无高危问题**；发现 4 项中优先（均需"渲染进程已被注入"或"用户访问恶意站点/安装恶意书源"为前提）与若干低优先项，性能侧 4 项可落地优化。

本任务目标：把审计中**可安全自动化**的项全部实施，并为 4 项架构级改造（DNS rebinding 彻底闭合、规则引擎 Worker 隔离、asar 完整性 fuses、electron-builder 大版本升级）实现可行的缓解版本 + 明确记录残余风险。

约束（沿用仓库规则）：

- 未经用户显式动词指示，**不执行 `git commit` / `git push`**。
- 计划先行：本文件落地后才开始改代码；子任务状态随实施更新。
- 死代码删除按 `docs/CONVENTIONS.md §7.2` 留痕。

## 2. 问题分析与现状（已验证基线）

以下事实均在本次任务中**实测或读码确认**，不是推测：

- `electron/db/db-window.ts:44-48` 隐藏 DB 窗口 `nodeIntegration:true` / `contextIsolation:false`；`db-window.ts:95` 的 `pom:db-request` 无 valibot schema、无 `event.sender` 校验；`electron/db/db-renderer.ts:19` op 白名单含 `destroy` 且 `db[op].apply(db,args)`；渲染端 `DbService.destroy()`（`src/app/core/services/db.service.ts:928`）**零生产调用方**。
- `electron/auto-import.ts:83-94` zip 分支先按 `entry.header.size > 200MB` 限流、再 `entry.getData()` 全量解压、之后才复核 `data.length`；触发链是**自动**的（`auto-import.ts:195-214` 的 `will-download` 把 webview 里任意站点的 `.zip/.txt` 静默落盘并送进 `processBuffer`）。
- `electron/ipc/net-guard.ts:98` 的 `isPrivateHost` 只判定主机名字符串；实测它对**裸 IP 字面量**判定完全正确（25 例探针：私网/公网、IPv4-mapped、6to4、NAT64、CGNAT 全部符合预期），因此 DNS 预解析结果可直接复用。
- `src/app/core/book-source/json-rule/guard.ts:188` 的 `assertRegexSafe` 只拦"空分支/重复分支/单原子重复分支"；实测 V8 non-u 模式下 `(\u{2,}a)+` **可编译**（`\u` 退化为字面 `u` + `{2,}` 量词），而 `(\u{41}+)+` 是 SyntaxError；`(第.+?章)+` / `(\w+\s)+` / `(a+?b)+` 均为**二次增长**（8k=16ms → 80k=1526ms），按引擎 5MB HTML 上限外推约 6000 秒主线程阻塞。
- `src/app/core/book-source/legado/legado-parser.ts:43` 的 `fetchAndParseLegadoUrl` 在 Electron 里也直接 `fetch()` 远端 URL（**绕过 SSRF 守卫与大小上限**）；`page-fetcher.service.ts:103,171` 的 `fetch()` 仅在 `window.pomAPI` 缺失时作为浏览器降级；`src/app` 内无 WebSocket / EventSource / HttpClient 用法。
- 生产 CSP 由 `scripts/csp-hash.ts` 构建后改写（`script-src` 去 `'unsafe-inline'`）；当前 `connect-src 'self' file: ws: wss: http: https:`。
- `electron/main.ts:189-197` 权限锁只覆盖 `defaultSession` + `persist:fetch`；`main.ts:93-105` 的 `will-attach-webview` 已剥离 preload 并强制 sandbox，但未校验 `params.partition`；`main.ts:119-126` 主窗口未显式声明 `sandbox`（Electron 20+ 在 `nodeIntegration:false` 时默认已沙箱）。
- `electron/` 全树唯一的 `webRequest.onHeadersReceived` 注册点是 `electron/ipc/fetch-handler.ts:129`（每次调用都新注册、从不注销）。
- `electron/ipc/booksource-handler.ts:62` 的 `resolveSourceDir` 接受 userData 下**任意**目录；合法 `sourceDir` 生产者只有 `<userData>/booksources`（JSON 列表 meta）与 `<userData>/booksources_legacy`（legacy 列表）。现有 spec `booksource-handler.spec.ts:68-73,106-111` 断言"任意 userData 子目录放行"，收紧后需按新契约更新。
- 6 个裸 `ipcMain.handle` 未纳入 `schema.ts` 的 safeHandle 工厂：`pom:db-request`、`pom:fetch-rendered`、`pom:cf-pass-manual`、`pom:cover-resolve-cache` / `-size` / `-clear`、`pom:booksource-http-proxy`、`pom:auto-import-from-url` / `-read-text`。
- 性能基线：书架 `@for` 全量渲染（`bookshelf.component.html:48`）+ 每卡片 `CoverService.resolve()`（`cover-img.component.ts:159`），CoverService 已有 6 并发闸门 / 同 URL 去重 / 500 条 LRU；阅读器整章按行渲染块级 `span`（`reader.component.ts:430` + `reader.component.html:46,59`）；`DbService.chapterPutMany`（`db.service.ts:679`）单次 `bulkDocs` 过 IPC（隐藏窗口 5 分钟超时）；封面磁盘缓存无配额且 `pom:cover-cache-size` 用同步 `statSync` 递归（`cover-handler.ts:107,181`）。产物：首屏 `main` ≈807KB + CSS 386KB，opencc / pouchdb 已懒加载，图标已具名导入。
- `npm audit`：`--omit=dev` 2 moderate（`uuid<11.1.1` via `pouchdb-browser@9`，无非破坏性修复）；dev 1 critical + 1 high + 8 moderate（`cross-spawn` / `node-tar` / `minimatch` via `electron-builder@26.18.0`），仅构建期、不进产物。

## 3. 范围与不做项

**做**：S1、S2、S3（缓解版）、S4、S5、S6、S7、S8、S9、S10（缩减 fuse 集）、S11、P1、P2、P3、P4。

**不做（记录残余风险，不静默跳过）**：

- DNS rebinding 彻底闭合（按已校验 IP 直连 + Host 头）：`net.request` 不支持，需换 `http` 模块并自行处理 TLS SNI —— 架构级改造。本次只做预解析复核（缩小窗口）。
- 规则引擎 Worker 隔离（可超时终止）：架构级改造。本次只扩展静态护栏。
- asar 完整性 fuses（`EnableEmbeddedAsarIntegrityValidation` / `OnlyLoadAppFromAsar`）：可能让打包产物拒绝启动，需真实 dist 冒烟验证 —— 列为用户侧验收步骤。
- `electron-builder` 大版本升级：需人工验证 pacman/deb `afterInstall`、mac universal dmg。
- 书架 / 阅读器 DOM 虚拟滚动：本次只做视口驱动封面解析与 CSS containment。

## 4. 里程碑与子任务

每个里程碑末尾设**全量验证门**（见 §5），并尝试一次外部代码审查（`mcp__coding-bridge__review_code`）。

### 4.1 里程碑 A — IPC 加固

**S1 DB 代理加固**（状态：✅ 2026-12-05）

- 变更：`db-renderer.ts` 白名单移除 `destroy`；删除 `PouchBackend.destroy` 接口成员、`IpcPouchBackend.destroy`、`BrowserPouchBackend.destroy`、`DbService.destroy`，以及 `db.service.spec.ts` 的 mock bridge `'destroy'` case、`destroy / seedIfEmpty` describe 的 2 个用例、浏览器后端 destroy 用例；`pom:db-request` 改走 safeHandle + schema（`op` picklist `allDocs|get|put|bulkDocs`、`args` 数组 `maxLength 2`，并对 `bulkDocs` 首参数组与 `allDocs` 的 `options.keys` 施加 `≤ 50_000` 上限）；safeHandle/safeHandleWithMeta 增加可选 trusted-sender 守卫，`pom:db-request` 校验 `event.sender === mainWindow.webContents`（动态比较，不缓存 id）。
- 验收：`rg "destroy" src/app/core/services/db.service.ts electron/db/` 零业务命中；vitest 全绿；`npm run test:ipc` 新增的 db-request 正向冒烟通过。
- 留痕：`docs/CONVENTIONS.md §exceptions` 死代码删除条目。
- 实施记录：op 清单抽到新文件 `electron/db/db-ops.ts`（`DB_OPS`），`schema.ts` 的 picklist 与 `db-renderer.ts` 的 `ALLOWED_OPS` 共用同一份真相源（审查 R5 采纳项）。守卫实现见 `electron/ipc/trust.ts`（fail-closed：未登记 getter / 窗口已销毁 / 读 webContents 抛错 → null），`schema.ts` 守卫按**对象身份**比较 sender 并额外拒绝子 frame（`event.senderFrame !== event.sender.mainFrame`，缺 `senderFrame` 亦拒）。新增 `electron/ipc/trust.spec.ts`。

**S6 裸通道迁移 safeHandle**（状态：✅ 2026-12-05）

- 变更与上限（全部按真实数据定标）：

  - `pom:fetch-rendered` / `pom:cf-pass-manual`：`url` string，minLength 1，maxLength 4096。
  - `pom:booksource-http-proxy`：`url` maxLength 4096；`method` 走 `v.pipe(v.string(), v.maxLength(16), v.transform(s => s.toUpperCase()), v.picklist(['GET','POST','PUT','DELETE','PATCH','HEAD']))`（**归一发生在 IPC schema 层**，保证 Legado 小写 method 不回归）；`headers` 可选 record，≤64 项、键值各 ≤8192；`body` 可选/nullish string ≤8MB（对齐响应上限）。
  - `pom:cover-resolve-cache`：`url` minLength 1 maxLength 4_000_000（保留既有 2MB data: URL 检查为权威）；`referer` 可选 ≤4096；`headers` 同上。
  - `pom:cover-cache-size` / `pom:cover-cache-clear`：`strictTuple([])`。
  - `pom:auto-import-from-url`：`url` minLength 1 maxLength 4096；`pom:auto-import-read-text`：`txtName` minLength 1 maxLength 255。
  - 以上通道全部启用 trusted-sender 守卫（已核实调用方只有主窗口：guest 的 preload 在 `will-attach-webview` 被剥离，隐藏/CF 窗口创建时无 preload）。
- 验收：既有错误语义不变；非法 payload 由"未定义行为"变为 `IpcValidationError`（记入本文件作为已接受变更）。
- 实施记录：同文件内 `fetch-handler` 其余 4 个通道与 `booksource-handler` 其余 7 个通道也一并加守卫（共 8 处 `TRUSTED_SENDER_OPTION`）。审查核实：`auto-import-read-text` 载荷是**文件名**（preload.ts:217-219，255 上限正确）；`booksource-http-proxy` 全部调用方只发 `GET`/`POST` + string body（page-fetcher.service.ts:162 / rule-engine.service.ts:161-171），无需放宽；零参通道 preload 元数与 `strictTuple([])` 逐一匹配。

**S8 书源目录白名单收敛**（状态：✅ 2026-12-05）

- 变更：`resolveSourceDir` 只接受 realpath **等于** `<userData>/booksources` 或 `<userData>/booksources_legacy` 的目录（指向这两个目录的符号链接按 realpath 比较自然放行；指向外部的符号链接、相对路径一律拒绝，fail-closed）。
- 验收：更新 `booksource-handler.spec.ts:68-73,106-111` 为新契约并新增"userData 内其它子目录应拒绝"用例；`npm run test:ipc` 既有断言（userData 外被拒 / `/etc` 被拒 / 符号链接不可读 / legacy 目录可用）保持通过。
- 实施记录：新增**第二道判定** `isPathWithin(userData, allowed)`（白名单目录自身被换成指向外部的符号链接时拒绝）；按审查意见**移除** win32 大小写宽松分支（两个合法生产者用同一常量构造路径，精确相等恒成立；宽松比较反而会在大小写敏感卷放行 `BOOKSOURCES` 这类不同目录）。`booksources_drafts` 不入白名单（草稿只经无 sourceDir 入参的 `pom:booksource-save-draft` 写入）。spec 新增 5 例：非白名单目录拒绝 / 穿越回白名单放行 / 指向白名单的符号链接放行 / 白名单目录被换成外部符号链接拒绝 / `<userData>-evil` 段边界拒绝 / userData 本身为符号链接放行。

**S7 webview 编码监听器去重**（状态：✅ 2026-12-05）

- 变更：改为模块级 `Map<partition, EncodingMode>` + **每个 session 只注册一次** `onHeadersReceived`，监听器在请求时读 map（彻底绕开"清除语义"问题；已实测 `electron/` 内无其它 `onHeadersReceived` 注册）。注册用超集 filter `{ urls: ['*://*/*'] }`。
- 实施记录：实际用 `WeakMap<Session, EncodingMode>` + `WeakSet<Session>` 按 **session 实例**去重（同一 partition 恒返回同一实例；session 销毁后条目随 GC 释放）。filter 与旧实现一致，无 `file://` 覆盖回归。spec 新增"同一 session 重复设置只注册一次且读最新 mode"用例。

### 4.2 里程碑 B — 运行时加固（按可利用性排序）

**S2 自动导入 zip 有界解压**（状态：✅ 2026-12-05）

- 变更：`processBuffer` zip 分支改用 `entry.getCompressedData()` + `zlib.inflateRawSync(raw, { maxOutputLength: MAX_TXT_BYTES })`（method 0 = stored 走长度检查）；实测溢出抛 `ERR_BUFFER_TOO_LARGE`，内存有界。保留解压后长度复核与既有报错文案。
- 实施记录：新增 `electron/ipc/zip-entry.ts`（`inflateZipEntryBounded`，三道判定：header 声明 / zlib `maxOutputLength` / 解压后长度复核；stored 走长度检查，加密条目与未知 method 明确报错，**不回落**到无界 `getData()`）。新增 `electron/ipc/zip-entry.spec.ts` 9 例（含「header 撒谎仍被 maxOutputLength 拦住」；spec 顶部 `@vitest-environment node` —— 实测 jsdom 下 adm-zip 返回 0 个条目）。

**S5 权限锁覆盖动态 session**（状态：✅ 2026-12-05）

- 变更：`app.on('session-created')` 统一套用 `lockDownPermissions`；`will-attach-webview` 在 `params.partition` 存在且 `!== 'persist:fetch'` 时 `event.preventDefault()`。
- 实施记录：`app.on('session-created')` 统一套 `lockDownPermissions`；`will-attach-webview` 在 `params.partition` 存在且 `!== persist:fetch` 时 preventDefault（已核实应用唯一 webview 是 universal-search.component.html:44 的 `partition="persist:fetch"`）。

**S11 主窗口显式 sandbox**（状态：✅ 2026-12-05）

- 变更：`main.ts` 主窗口 `webPreferences` 显式 `sandbox: true`（已核实 preload 只 import `electron` 的 contextBridge/ipcRenderer）。
- 实施记录：`main.ts` 主窗口 `webPreferences.sandbox = true`；preload 仅 import `electron` 的 contextBridge/ipcRenderer（已核实 preload.ts:1），沙箱内可用。

**S3 SSRF：DNS 预解析私网复核**（状态：✅ 2026-12-05）

- 变更：`net-guard.ts` 新增异步 `assertPublicHostResolution(hostname)`（`dns.promises.lookup(host, { all: true })`，任一地址 `isPrivateHost` 为真即拒绝）；在 `safe-net.ts` `followRedirect`（使用代理 session 时跳过 —— 名字由代理解析）、`render-handler.ts` `renderOnce` / `cfFetchHtmlOnce`、`cf-guard.ts` `cfPassManual` 的 `loadURL` 前调用。**lookup 失败 fail-open**（不因 DNS 故障打断正常取书），首次触发 `console.warn` 一次并带 hostname。
- 验收：`electron/ipc/net-guard.spec.ts` 增 25 例 IP 表驱动测试 + stub lookup 混合应答用例（一私网一公网 → 拒绝）。
- 残余风险：预解析**缩小**而非闭合 rebinding 窗口（lookup 与 connect 之间仍有 TOCTOU；`loadURL` 路径的重定向由 `guardRemoteNavigation` 兜，但 DNS 由 Chromium 自行解析）。
- 实施记录：`net-guard.ts` 新增 `assertPublicHostResolution`（`dns.lookup(host,{all:true,verbatim:true})`，空 hostname/字面量私网 IP 直接拒，lookup 失败 fail-open 且按 hostname 只告警一次）；接入 `safe-net.followRedirect`（**走代理且不在 bypass 名单时跳过**）、`render-handler.renderOnce` / `cfFetchHtmlOnce`、`cf-guard.cfPassManual`。`net-guard.spec.ts` 新增 5 例 stub lookup（混合应答拒绝 / IPv6 私网拒绝 / 字面量私网不查 DNS / fail-open）。fetch-handler / safe-net / render-handler 三个 spec 顶部 stub `dns/promises`，不打真实网络。

**S4 正则护栏扩展**（状态：✅ 2026-12-05）

- 变更：`assertRegexSafe` 增加"外层无界量词 + 组体内任意深度存在内层无界量词（贪婪或懒惰）→ 拒绝"。扫描器镜像 V8 **non-u** 解析：escape 消费 `\`+1 字符，但 `\u` 仅在后跟**恰好 4 个 hex** 时消费 4 字符、`\x` 仅在后跟恰好 2 个 hex 时消费 2 字符，否则视为 identity-escape 原子，其后的 `{...}` 按量词判定；无界量词仅 `+` / `*` / `{n,}`（`{n}`、`{n,m}`、`{,}`、`{,m}`、`{x}` 有界或字面）；字符类 `[...]` 整体跳过（含类内转义）。既有检查不变。
- 单测（期望值均经实测）：REJECT `(a+b)+`、`(?:a+)+`、`(a|b+)+`、`(\w+\s)+`、`(第.+?章)+`、`(a+?b)+`、`(a+){2,}`、`(\u{2,}a)+`、`(\u0041+)+`；ACCEPT `[+*]+`、`\++`、`(a+){0,6}`、`(a+){1,3}`、`a{,}`、`a{x}`、`(ab)+`、未量化的 `(第.+?章)`、`(?:\d+)`、`(第[^章]+章)`。
- 已接受变更（记录在案）：此前可用的嵌套量词规则现在在**规则编译期**报既有文案 `正则存在灾难性回溯风险：<field>（<摘要>）`，搜索/导入 UI 已有错误呈现路径；**不**新增导入期整包拒绝（会打断存量安装）。受影响规则需改写（如去掉外层量词）。
- 实施记录：新增 `hasUnboundedQuantifier`（镜像 V8 non-u：\u/\x 恰好 4/2 hex 才消费、字符类整体跳过、字面 `{` 后仍正常解析）+ **定界豁免** `isLinearlyDelimitedBody`（组体为无嵌套组/无顶层 `|` 的线性序列，唯一允许的量词是「否定字符类 + 紧随其后且被该类排除的强制定界字面量」，其余任何量词一律不豁免）。豁免理由：`(?:<[^>]+>)*` 是 DEFAULT_PATTERNS 与 Legado 书源常用写法，一刀切会误杀存量（计划外发现，已按实测修正计划）。外部审查两轮各抓到一个真实漏洞并修复：① 定界符可选（`a?`/`a{0,1}`）→ 指数级（实测 n=20→7ms / n=22→28ms，强制定界 10 万字符 0ms）；② 组体其它位置的可选/区间量词（`a?`、`{0,3}`、`\d?`）→ 同样指数级。spec 新增 REJECT 19 例 / ACCEPT 13 例，DEFAULT_PATTERNS 全表仍放行。

### 4.3 里程碑 C — 网络面

**S9 Legado 抓取改 IPC + 生产 CSP 收紧**（状态：✅ 2026-12-05）

- 变更：`fetchAndParseLegadoUrl` 在 `window.pomAPI.booksourceHttpProxy` 存在时走 IPC（获得 SSRF 守卫 + 8MB 上限 + 编码探测），浏览器降级分支不变；随后 `scripts/csp-hash.ts` 在生产产物上把 `connect-src` 改写为 `'self' file:`（去掉 `ws: wss: http: https:`），并新增该指令的自检；dev CSP 不动。`frame-src` 保持不动（是否管辖 `<webview>` 存在版本差异，需实测后再议）。
- 因果说明（便于后人理解）：CSP 收窄不影响主进程发起的请求，因此本地 fixture server 的 e2e 仍可覆盖该链路。

### 4.4 里程碑 D — 打包加固
- 实施记录：`fetchLegadoText` 在 `window.pomAPI.booksourceHttpProxy` 存在时走 IPC（`method:'GET'`），`cfChallenge` 给出人工过盾提示，非 2xx 抛 `订阅源 HTTP <status>`；浏览器降级路径逐字不变。`csp-hash.ts` 新增 `connect-src` 重写为 `'self' file:` + 精确自检 + 缺指令即 exit 1；dev 不经本脚本。审查 R1 驳回（证据：`safe-net.ts` 未传 encoding → `decodeBuffer(...,'auto',headers)`，charset 归一 gbk/gb2312/gb18030 → gb18030，已有 encoding.spec 覆盖；重定向由 safeNetRequest 手动跟随 ≤10 跳）。验证：fixture 正向 / 幂等 / 缺 connect-src → exit 1；真实 `npm run build` 产物自检通过。

**S10 Electron Fuses（缩减集）**（状态：✅ 2026-12-05）

- 变更：新增 `@electron/fuses` devDependency + electron-builder `afterPack` 钩子，只翻转三个 node 逃逸 fuse：`RunAsNode=false`、`EnableNodeCliInspectArguments=false`、`EnableNodeOptionsEnvironmentVariable=false`。
- **不**启用 `EnableEmbeddedAsarIntegrityValidation` / `OnlyLoadAppFromAsar`（可能让产物拒绝启动，需真实 dist 冒烟 —— 列为用户侧验收）。
- 验证：翻转 `node_modules/electron/dist/electron` 的**副本**并读回 fuse；打包产物冒烟列为用户侧验收步骤。
- 已知代价：打包后无法用 `--inspect` attach（dev 环境不受影响）。

### 4.5 里程碑 E — 性能
- 实施记录（**与计划不同的实现**）：未新增 devDependency、未写 afterPack 钩子 —— electron-builder 26 原生支持 `build.electronFuses`（configuration.d.ts:260），直接在 package.json 配置 `runAsNode:false / enableNodeCliInspectArguments:false / enableNodeOptionsEnvironmentVariable:false`，零新依赖、零新脚本。已核实 `electron/` 无 child_process / process.fork / utilityProcess（runAsNode=false 的唯一功能代价不存在）。验证：在 `node_modules/electron/dist/electron` 的**副本**上用 @electron/fuses 翻转并读回 —— 仅 3 个目标字节变化（49→48），其余 fuse 与版本不变。**已验证（2026-12-05 追加）**：真实打包产物启动 + IPC 冒烟 27/27，详见 §12。

**P1 封面视口驱动解析**（状态：✅ 2026-12-05）

- 变更：`cover-img.component.ts` 用 IntersectionObserver（rootMargin ≈200px）门控 `CoverService.resolve()`，进入视口才解析；无 IntersectionObserver 时退化为立即解析；`ngOnDestroy` 断开。zoneless 下通过既有 signal 触发变更检测。
- 实施记录：远程 http(s) 封面经 `IntersectionObserver`（rootMargin 200px）门控，视口外停留 skeleton（不给 `<img>` 远程 URL，避免绕过缓存直连）；无 IO 环境退化为立即解析；`ngOnDestroy` 断开。审查 R2 修复：新增 `resolveSeq` 代币守卫，src 变化后在途旧请求的结果/failed/loading 一律不回写。spec 6 例（含换 src 竞态）。

**P2 阅读器滚动模式 containment**（状态：✅ 2026-12-05）

- 变更：仅在**滚动模式**给 `.read-content .line` 加 `content-visibility: auto` + `contain-intrinsic-size: auto 1.8em`；**绝不**加到 `.paged-content`（翻页模式靠 `content.scrollWidth` 测量分页）。
- 实施记录：选择器 `.reader-page .read-content:not(.paged-content) .line`（模板里翻页模式元素是 `class="read-content paged-content"`），`content-visibility:auto` + `contain-intrinsic-size:auto 1.8em`。已知代价：首布局按 1.8em 估高，长文滚动条长度可能跳变。

**P3 chapterPutMany 保序分批**（状态：✅ 2026-12-05）

- 变更：`db.service.ts:679` 的 `batch`（newDocs → bodyDocs → orphan tombstones）按**原始拼接顺序**每 500 条切一批 `bulkDocs`（不按类别重分组）；每批按全局索引区间区分 create / delete 语义并用既有 `classifyBulkResults` 归类，跨批合并；每批独立 IPC（各自 5 分钟超时）。
- 明确决策：某批出现 fatal **不中止**后续批次，循环结束后合并全部 fatal（贴近 bulkDocs 逐文档语义）。
- 实施记录：每 500 条一批、按原始拼接顺序切片；结果按全局顺序 push 合并后沿用**同一份**分类逻辑（与逐批评判后合并等价，orphan 段仍按 `newDocs.length+bodyDocs.length` 全局切片）。fatal 不中止后续批次，最后统一抛出；IPC 层拒绝（传输失败/超时）仍中断循环。spec 2 例：2400 条 → 500/500/500/500/400 且保序；首批 fatal 仍跑满 3 批。

**P4 封面缓存配额 + 异步统计**（状态：✅ 2026-12-05）

- 变更：抽出纯函数模块 `electron/ipc/cover-cache.ts`（最旧优先淘汰至配额内）并配 vitest spec；`cover-handler.ts` 写入后按配额（≈256MB）淘汰，跳过 10 分钟内写入的文件，淘汰单飞；`pom:cover-cache-size` 改 `fs.promises` 异步遍历；淘汰与批次失败打主进程日志。
- 实施记录：新模块 `electron/ipc/cover-cache.ts`（`selectEvictions` 纯函数 + `collectCoverFiles`/`dirSizeAsync` 异步遍历），配额 256MB、保护窗口 10 分钟、最旧优先；`cover-handler.ts` 写入后 `scheduleEviction` 单飞，审查 R3 修复为 dirty 标记 + 结束后补跑一轮；`pom:cover-cache-size` / `-clear` 改 `fs.promises`。spec 10 例。

## 5. 验收标准与验证门

单元级（每次改动后）：受影响的 vitest 文件 + `npx eslint`（改动文件）+ `npx tsc -p tsconfig.app.json --noEmit` 与 `npx tsc -p electron/tsconfig.electron.json --noEmit`。

里程碑级（全量门）：

1. `npm run lint`
2. `npm run format:check`（必要时 `npm run format`）
3. `npx vitest run`（全量）
4. `npm run build`（含 `csp-hash.ts` 自检）
5. `npm run build:electron`
6. `npm run test:ipc`（**强制**：唯一能覆盖真实主进程/preload/IPC 的自动化；里程碑 A 起新增 db-request 正向冒烟 + `destroy` 被拒 + `fetch-rendered` 本地 URL 返回 `invalid-url`）
7. Playwright e2e：S8（书源导入）、S9（Legado URL 导入）、P1（书架封面）、P2（阅读器滚动模式）各至少一条。

若本环境无法运行 Electron / Playwright，**如实标记为 unverified**，不得静默跳过。

## 6. 风险评估与缓解

- **S4 误杀存量规则**：已用实测曲线证明目标形态在 5MB HTML 上限下是真实 DoS（二次增长），拒绝是正确的；失败发生在规则编译期且有既有 UI 错误呈现，用户可改写规则恢复。
- **S8 破坏既有行为**：仅两个合法 `sourceDir` 生产者，已核对；spec 与 `test:ipc` 同步更新。
- **S6 上限过紧**：上限按真实数据定标（8MB body / 4M url 字符 / 50k 文档），并在计划中显式记录；`method` 大小写归一避免回归。
- **S10 发布阻断**：只翻转三个 node 逃逸 fuse（零启动风险），asar 完整性延后。
- **S3 fail-open**：DNS 故障不阻断取书；残余 rebinding 窗口写入 §10。
- **回滚**：无 commit 授权，故每个里程碑落 `git diff > tmp/milestone-<X>.patch`（根 `tmp/` 已实测被 `.gitignore:5:/tmp` 忽略）。

## 7. 实施顺序与依赖

A（S1 → S6 → S8 → S7）→ B（S2 → S5 → S11 → S3 → S4）→ C（S9，依赖 S6 的 proxy 通道与 S3 的守卫）→ D（S10）→ E（P1 → P2 → P3 → P4）→ 最终验证审查。

## 8. 外部审查意见

- **需求轮 #1（`mcp__coding-bridge__review_plan`，kind=requirement）**：Round 1 = NEEDS_CHANGES（8 条风险）。处置：6 条采纳；1 条**以实测证据驳回**（"isPrivateHost 无法判定 DNS 返回的 IP" —— 25 例探针证明判定正确）；1 条（R11 guest 弹窗审计）核实为已实现、无需改动。
- Round 2 = NEEDS_CHANGES（2 必改 + 1 门禁缺口 + 1 回滚路径）。全部采纳：`\u{...}` Annex B 语义（实测确认 `(\u{2,}a)+` 可编译）、`method` 大小写归一、里程碑 A 增加 db-request 真进程冒烟、回滚目录改 `tmp/`。
- Round 3（确认轮）：**未完成** —— `mcp__coding-bridge__review_plan` 连续超时（600s）后连接断开，重试两次均 `MCP error -32000: Connection closed`；`codex` provider 未配置。按 `~/.minimax/EXTERNAL_REVIEW.md` 的第三优先级转入本地交叉验证（eslint / tsc / vitest / 实测探针）。**本任务的里程碑代码审查与最终验证审查若仍不可用，将在验收记录中如实声明。**
- **里程碑 A 代码审查（`mcp__coding-bridge__review_code`，session `bede6e0d-85ee-4bce-b364-257326f999d0`，2026-12-05，MCP 已恢复）**：
  - Round 1 = NEEDS_CHANGES（7 项）。采纳：R1 守卫加固（销毁窗口 fail-closed + 对象身份比较 + 子 frame 拒绝）、R5 op 清单单一真相源（`db-ops.ts`）、R6 第二道白名单判定。以仓库证据驳回：R2（`auto-import-read-text` 载荷是文件名，preload.ts:217-219）、R3（调用方只有 GET/POST + string body）、R4（`rg onHeadersReceived electron/` 唯一注册点；filter 未变更）、R5 字节级上限（结构化克隆成本发生在 schema 之前，字节上限无法回收；且需对数十 MB 的 bulkDocs 额外全量序列化）、R7（preload 元数与 `strictTuple([])` 逐一匹配）。
  - Round 2 = NEEDS_CHANGES（2 项）。采纳：R1 出示并核验 `isPathWithin`（两侧 realpath + `realRoot + path.sep` 段边界 + fail-closed）并补两个**判别性**用例（userData 本身为符号链接 → 放行；`booksources` → `<userData>-evil` 段边界逃逸 → 拒绝）；R2 子 frame 检查改严格 fail-closed（缺 `senderFrame` 亦拒，3 个 handler spec 显式补 `senderFrame`）。
  - Round 3 = **APPROVED**（无必改项，里程碑 A）。非阻塞观察：N1 `realpathBestEffort` 的 catch 可收窄到 `ENOENT`（当前设计下无安全影响）、N2 `senderFrame === mainFrame` 实例同一性只能靠真进程冒烟证明（已由 `test:ipc` 覆盖，失败模式是全部守卫通道响亮拒绝）、N3 R5 残留决策需写入文档（已写入 `schema.ts` 注释与本节）。

- **里程碑 B 代码审查（`mcp__coding-bridge__review_code`，session `31bacca6-44de-49ef-953e-ce8c1be453a4`，2026-12-05）**：首次全量提交超时 600s → 缩短为 S4 专项后成功。
  - Round 1 = NEEDS_CHANGES：**可选定界符**绕过（`^(?:[^a]+a?)*z` 指数级）。已修复（定界符后禁止任何量词）+ 5 例回归用例 + 实测曲线。
  - Round 2 = NEEDS_CHANGES：组体其它位置的**可选/区间量词**绕过（`(?:a?[^x]+x)*` 等）。已修复（豁免路径内除定界否定类重复外禁止一切量词）+ 4 例回归用例。同轮确认 S2 / S3 / S5 / S11 无缺陷，R3（正则全局步数/超时兜底）定性为**接受的残余**（`withBudget` 无法中断主线程同步正则，Worker 隔离是明确非目标）。
  - Round 3 = **APPROVED**：「范围内已无可接受的超线性」；残余为文档化类（同级/顶层量化构造的 O(n²)，任何逐组静态检查都覆盖不到）。
- **子代理并行尝试（里程碑 D / E）**：两个 worker 均因子代理模型 Token Plan 用量上限（HTTP 429）失败，未产生任何改动；D / E 改由主会话串行实施。

- **里程碑 C/D/E 代码审查（session `90c12f16-cce9-44af-a225-5e7e0870031d`）**：Round 1 = NEEDS_CHANGES（R1 Legado 编码/重定向疑虑、R2 封面竞态、R3 淘汰单飞缺口）。R1 以仓库证据驳回；R2/R3 采纳并修复（各配回归用例）。Round 2 = **APPROVED**。
- **最终验证审查（session `bbd7b605-d021-489d-9116-85ace3426fb9`）** = **APPROVED**：确认 hotfix 正确且充分、验证总结无阻塞项；残余验收步骤见 §11 末尾。

## 9. 回滚
- 每里程碑 `tmp/milestone-<X>.patch` 快照；整体回滚可 `git checkout -- .`（无 commit 前提下）后按需 `git apply` 单个里程碑补丁。**快照是累计 diff**（`milestone-B.patch` 含 A 的全部改动），单独回滚某一里程碑需手工择取 hunk。
- S4 若需临时放宽：单独回滚 `guard.ts` 的新增分支即可（既有检查不受影响）。

## 10. 遗留项与残余风险

- DNS rebinding：预解析只缩小窗口（TOCTOU 仍在；`loadURL` 路径 DNS 由 Chromium 解析）。彻底闭合需按已校验 IP 直连。
- 规则引擎 ReDoS：静态护栏无法完备；Worker 隔离（可超时终止）是真正隔离手段。S4 审查确认的残余：组体**之外**的同级/顶层量化构造仍可能 O(n²)（如 `(?:[^a]+a)*[^a]*z`），任何逐组静态检查都覆盖不到；`withBudget` 的 15s 预算对主线程同步正则**不可中断**，不构成有效兜底。另：定界豁免对嵌套包装形态（如 `((?:<[^>]+>)*)`）保守拒绝，属安全方向的误拒。
- S2 只约束**单个** zip 条目的 200MB 上限，未设多条目总量上限（当前管线只取最大的一条 .txt，故无实际暴露面）。
- asar 完整性 fuses：待真实 dist 冒烟后启用。
- `electron-builder` 大版本升级：待人工验证发布链路。
- `uuid<11.1.1`（via pouchdb-browser@9）：无破坏性修复路径，保持监控。
- S9 的 `frame-src` 是否管辖 `<webview>` 未实测，暂不收紧。
- `pom:db-request` 只有**条数**上限（50k）没有字节上限：结构化克隆发生在 handler 之前，schema 层字节上限无法回收已发生的克隆开销，且需要对数十 MB 的 `bulkDocs` 额外全量序列化 —— 已知并接受（信任边界已由 trusted-sender 守卫收口）。
- `realpathBestEffort` 的 catch 为 catch-all（EACCES/ELOOP 也走 walk-up）：在本设计下不可利用（两侧须生成完全相同的字符串，且后续读盘必然失败），未改。
- Windows 下的 realpath 大小写一致性：两侧输入同源于同一个 `userData` 字符串，按构造一致；**本环境（Linux）无法实测**，标为 unverified-on-Windows。
- 子 frame 守卫依赖 `event.senderFrame === event.sender.mainFrame` 的实例同一性：mock 单测无法证明，由 `npm run test:ipc` 真进程冒烟覆盖（失败模式 = 全部守卫通道响亮拒绝，不会静默放行）。

## 11. 验收记录

- 里程碑 A：✅ 代码完成（2026-12-05）。验证：`tsc -p electron/tsconfig.electron.json --noEmit` 干净；`vitest run electron/ipc` 16 文件 / 334 用例通过；全量 `vitest run` 76 文件 / 1293 用例通过（审查修复前一次，修复后 IPC 子集复跑）；`npm run build:db-window` 打包成功（302KB，产物无 `destroy` op）。外部审查 3 轮 = APPROVED。回滚快照 `tmp/milestone-A.patch`（1831 行）。**未验证**：`npm run test:ipc`（需 `npm run build` + `build:electron` + 可用 Electron 显示环境）、Playwright e2e。
- 里程碑 B：✅ 代码完成（2026-12-05）。验证：`tsc -p electron/tsconfig.electron.json --noEmit` 与 `tsc -p tsconfig.app.json --noEmit` 干净；`vitest run electron` 18 文件 / 360 用例通过；`vitest run src/app/core/book-source` 17 文件 / 398 用例通过。外部审查 3 轮 = APPROVED。回滚快照 `tmp/milestone-B.patch`（累计 2582 行，修复后又改动 S4，最终快照在全量验证门重新生成）。**未验证**：真进程 `test:ipc` / Playwright / 真机 zip 导入。
- 里程碑 C：✅（2026-12-05）Legado 走 IPC + 生产 connect-src 收紧；fixture 正/负/幂等 + 真实构建自检通过；外部审查 2 轮 = APPROVED（R1 以 encoding/redirect 证据驳回）。
- 里程碑 D：✅（2026-12-05）`build.electronFuses` 三项；二进制副本实测仅 3 个目标 fuse 变化。真实 dist 启动冒烟留作用户侧验收。
- 里程碑 E：✅（2026-12-05）P1–P4 全部落地，新增 18 个单测；审查 2 轮 = APPROVED（R2 代币守卫、R3 淘汰 dirty 重跑均已修复）。
- 最终验证：✅（2026-12-05）
  - 静态：`npm run format:check` 干净；`npx eslint electron src scripts` 0 问题；双端 `tsc --noEmit` 干净。
  - 单测：`npx vitest run` **80 文件 / 1380 用例**全部通过。
  - 构建：`npm run build`（含 csp-hash 自检：script-src 注入 1 个 sha256、connect-src='self' file:）+ `npm run build:electron` 成功。
  - 真进程冒烟：`npm run test:ipc` **27/27 通过**（含 db put/get/bulkDocs/allDocs 正向、destroy 被拒、>50k 被拒、两目录白名单各拒绝面、符号链接逃逸、本地 URL 双通道拒绝）。
  - Playwright e2e：**21/21 通过**（书架 / 本地 TXT 导入 + 阅读往返 / 书源路由 / 缓存设置）。
  - 最终验证审查（`mcp__coding-bridge__review_code`，session `bbd7b605-d021-489d-9116-85ace3426fb9`）= **APPROVED**，无必改项。

### 验证期抓获并修复的自身缺陷（重要留痕）

- **S1 `DbRequestArgsSchema` 解构错误（严重）**：`v.check` 收到的是 tuple 输出 `[op, args 数组]`，初版误把第二个元素当首个业务参数。数组自带 `Array.prototype.keys` 函数 → **所有 allDocs 调用被误拒**（会击穿整个书库 DB 层），bulkDocs 的 50k 上限测的是 args.length（恒为 1）→ 形同虚设。单测未覆盖该 schema，**由 `test:ipc 真进程冒烟抓获**（24 过 / 2 败）→ 修复为取 `args[0]`，并补 4 组单元测试（含 50000/50001 边界与 keys-as-function 回归）。修复后 27/27。
- 教训：凡「schema 层解构 tuple」的写法，必须有用例直接驱动 schema；真进程冒烟是 IPC 契约的最后一道防线，不能省。

## 12. 用户侧验收记录

> 2026-12-05 22:10 更新：第 1 项已完成（见下方「打包态验证」）；剩余为 Windows 与性能测量。
>
> **打包态验证（已执行）**：`npx electron-builder --dir --linux` 成功（日志含 `executing @electron/fuses electronPath=release/linux-unpacked/pomreader`）；`getCurrentFuseWire` 读回产物 `release/linux-unpacked/pomreader` 的 fuse wire `{"0":48,"1":48,"2":48,"3":48,"4":48,"5":48,"6":48,"7":49,"8":49}`，三个目标 fuse（0=RunAsNode / 2=NodeOptions / 3=NodeCliInspect）均为 48=disabled，其余不变；随后用 `IPC_SMOKE_PACKAGED_BIN=release/linux-unpacked/pomreader node scripts/e2e-booksource-ipc.cjs` 直接启动**打包产物**跑同一组断言 —— **27/27 通过**（含 db 四 op 正向、destroy 被拒、50k 上限、两目录白名单、符号链接、本地 URL 拒绝）。即新 fuse 下真实启动与书库读写正常。
>
> **真实 zip 复核（已执行）**：用 Python `zipfile`（与单测的 adm-zip 不同编码器）生成 deflate 与 stored 两种真实压缩包，驱动编译产物 `dist-electron/ipc/zip-entry.js`：deflate 34000 字节正确解码、stored 200 字节正确解码、小上限在 deflate 上正确拦截。未做 UI 层的「下载 zip → 自动导入书架」端到端。

1. ~~打出真实产物并启动一次~~（已完成，见上）。
2. 需要更强打包防护时，再评估启用 asar 完整性两个 fuse（`enableEmbeddedAsarIntegrityValidation` / `onlyLoadAppFromAsar`），本次未启用。
3. ❌ 未做（无可用 Windows 环境）：Windows 机器上过一遍书源读写与书架封面（realpath 大小写行为本次只能在 Linux 验证）—— 转为已知遗留，见 §10。
4. ❌ 未做（无可用用例）：UI 层「下载 zip → 自动导入书架」端到端。本地 URL 会被 SSRF 守卫拦截，自动化无法覆盖；逻辑层已由上方「真实 zip 复核」覆盖 —— 转为已知遗留，见 §10。
5. ✅ 已完成（2026-12-05，人工）：P1–P4 人工验收**通过**。测试书籍：**《藏海花》（单章、长文）** 与 **《赘婿》（多章）**，覆盖长章滚动与多章目录/书架场景。**未记录量化数据**（前后毫秒数未测），结论为人工功能与体验层验收，单元级正确性另由 1380 条单测保证。
6. ✅ 已提交并推送：`30946b7`（整改主体 + v1.1.0）、`d056fab`（打包态验证 + 冒烟脚本入口）；工作区干净。回滚快照 `tmp/milestone-*.patch`（累计 diff）保留备查。

## 13. 验收关闭结论（2026-12-05）

- 自动化验证：prettier / ESLint 0 问题、双端 tsc 干净、单测 80 文件 1380 用例、生产构建 + CSP 自检、源码态与**打包态** IPC 冒烟各 27/27、Playwright e2e 21/21。
- 外部审查：里程碑 A / B / C-D-E 与最终验证审查均 APPROVED。
- 人工验收：P1–P4 通过（《藏海花》单章长文、《赘婿》多章）。
- **仅剩两项已知遗留**（用户确认无可用环境/用例，不阻塞本次交付）：Windows 实机回归、UI 层 zip 自动导入端到端。两者均不改变代码正确性结论，后续有环境时按 §12 第 3、4 项补测即可。
