# e2e / smoke 脚本

需要 puppeteer-core（已在 devDeps）+ 系统 Chrome。先起 dev server（默认 4200）：

> **CI**：`.github/workflows/ci.yml` 的 `ipc-smoke` job 跑真实 Electron，`xvfb-run -a`
> 提供虚拟显示、`ELECTRON_EXTRA_ARGS=--no-sandbox` 兼容容器；该 job 覆盖顶层的
> `POM_SKIP_ELECTRON_DOWNLOAD=1` 为 `'0'` 以装二进制，其余 job 跳过下载。

```bash
npm start                              # 终端 1：ng serve（默认端口 4200）
node scripts/e2e-import-online.cjs     # 终端 2：默认连 127.0.0.1:4200
```

环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `4200` | dev server 端口，如 `PORT=4203 node scripts/e2e-search.cjs` |
| `CHROME_PATH` | `/usr/bin/google-chrome` | Chrome 可执行文件路径 |
| `ELECTRON_EXTRA_ARGS` | 空 | 仅 `e2e-cf-guard.cjs`：透传额外 Electron 启动参数（空格分隔）。已有应用实例在跑时单实例锁会让本进程秒退，传 `--user-data-dir` 指向独立 profile 绕行：`ELECTRON_EXTRA_ARGS="--user-data-dir=/tmp/pom-cf-smoke"` |
| `CF_TARGETS` | 内置两个 CF 站点 | 仅 `e2e-cf-guard.cjs`：逗号分隔的 CF 挑战站点 URL 列表 |

## 用例

| 脚本 | 场景 |
|---|---|
| `e2e-import-online.cjs` | 点页头"导入 → 导入在线书页" → 填 URL（同源 `127.0.0.1:PORT/smoke-book/*.html`，请求拦截回包，规避浏览器 `no-cors` 降级拿不到跨源内容）→ 解析 10 章 → 确认导入 → 书架 +1 |
| `e2e-import-local-txt.cjs` | 点页头"导入 → 导入本地 TXT" → 上传 `/tmp/test-classic.txt` → 确认导入 → 书架 +1 |
| `e2e-search.cjs` | `/#/book-sources/search` 跨书源聚合搜索：输入关键词 → 点搜索 → 断言确定性终态（结果列表或空态提示其一必现）+ 无 JS 错误 |
| `e2e-txt-preview.cjs` | 导入本地 TXT → 章节切分预览展示 |
| `e2e-cf-guard.cjs` | （需 DISPLAY，真实 Electron）普通站点 sanity + CF 站点 Tier 1 自动过盾（fetchHtml / booksourceHttpProxy 双链路）。CF 自动过盾受站点难度/网络环境影响，未自动通过时报 `⚠️ INCONCLUSIVE`（隐藏窗口转人工验证），不算应用回归 |
| `e2e-booksource-ipc.cjs` | （真实 Electron + preload，无需 dev server）书源 IPC 链路 14 项：preload 注入、主目录读写、userData 外目录与 `/etc` 被拒、指向外部的符号链接文件被拒、越界 delete/save-json/toggle-json/delete-json 不删不写、三个 channel 非字符串入参被 schema 拒、save-draft 落盘。前置 `npm run build` + `npm run build:electron`；`npm run test:ipc` 等价于 `node scripts/e2e-booksource-ipc.cjs`；`IPC_SMOKE_PORT` 可改调试端口（默认 9444），`ELECTRON_EXTRA_ARGS` 透传额外启动参数（CI 容器用 `--no-sandbox`） |

## 退出码 / 输出

- ✅ PASS → `console.log("✅ PASS: ...")`
- ❌ FAIL → `console.log("❌ FAIL: ...")`
- 抛异常 → `TEST ERROR: ...`

## 盘点 / 转换脚本（非 e2e）

| 脚本 | 场景 |
|---|---|
| `audit-booksources.ts` | P0 书源存量盘点（只读，方案 §4.1）：`node scripts/audit-booksources.ts [书源目录] [--out report.json]`。目录缺省自动探测 `<userData>/booksources`；默认打印人类可读报告，`--out` 另存完整 JSON。TS 脚本：Node ≥ 22.18 原生 type stripping 直接跑，无需 tsx/ts-node、无需 dev server |
| `csp-hash.ts` | `npm run build` 尾部执行：按产物 index.html 里实际存在的内联脚本算 sha256 写回 CSP，并从 `script-src` 删除 `'unsafe-inline'`（Angular critical CSS 内联会插一段内联脚本，hash 让它照常执行、其它 inline 脚本被拦）。找不到 CSP meta / 无 script-src / 自检不通过 → 退出码 1。幂等。手动重跑：`npm run csp-hash` |
| `ensure-electron.cjs` | `npm ci` / `npm install` 的 postinstall 钩子：Electron 45 起 npm 包不再声明 postinstall，二进制需显式下载，否则 `node_modules/electron/dist/` 缺失、`npm run dev` / `dist` 直接失败。已就位 / `--omit=dev` / `POM_SKIP_ELECTRON_DOWNLOAD=1` 时跳过；下载失败以非零码退出 |
| `convert-booksource.ts` | 原 .js 书源 → 新 JSON 规则离线转换：`node scripts/convert-booksource.ts <文件或目录...> [--save [--out-dir 目录] [--overwrite]] [--enable] [--compact]`。输入支持多个 .js 文件或目录（取目录下一层全部 .js）；默认仅打印转换结果不写盘，`--save` 落盘同名 .json。转换逻辑复用 `electron/ipc/booksource-migrate.ts` 的 `convertJsContent`（esbuild 现场 bundle 绕过无扩展名 import，单一事实源，禁止再抄一份）。needs-manual 的源只报告不保存；退出码 0=全部成功，1=有失败项 |
