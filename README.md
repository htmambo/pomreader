# pomreader

> **白虎阅读**（原 vendor）只发打包产物、无源码。本项目**自写 UI、行为级重写核心逻辑**，交付一份可在浏览器独立运行、与原应用视觉/交互高度一致的 Angular 应用。
> 设计稿（v1.1 Round 1 APPROVED）：[`docs/Architecture/2026-09-24-POMREADER_UI_CLONE_DESIGN.md`](docs/Architecture/2026-09-24-POMREADER_UI_CLONE_DESIGN.md)

## 快速启动

```bash
# 1. 安装依赖（首次）
npm install

# 2. Angular 浏览器开发
npm start
# → http://localhost:4200

# 3. 生产构建（Angular + Electron）
npm run build
#   • ng build            → electron/www/
#   • electron            → release/linux-unpacked/（仅 dist 模式）
# 完整 Electron 包：npm run dist → release/
#   macOS 分架构一键打包（默认只打当前机器架构）：npm run dist:mac
#   Linux 多发行版一键打包（默认按当前发行版）：npm run dist:linux

# 4. 单元测试（Vitest；含 src/ + electron/ 两侧单测）
npm test
#   • vitest.config.ts: include ['src/**/*.spec.ts','electron/**/*.spec.ts']
#   • 覆盖率门禁：core/logic + core/book-source（详见 README §技术栈）

# 5. E2E（Playwright，自动起 dev server）
npm run e2e

# 5b. 书源 IPC 冒烟（真实 Electron + preload；先 npm run build && npm run build:electron）
npm run test:ipc        # 14 项；浏览器模式 Playwright 覆盖不到 IPC（E2E_PITFALLS P-7/P-8）

# 6. Electron 桌面开发（web + 主进程 watch + 启动）
npm run dev
#   • concurrently: ng serve --port 4200
#                   watch:electron (tsc --watch)
#                   wait-on http://localhost:4200 → electron .（POM_DEV_URL=http://localhost:4200）
```

## 技术栈

- **Angular 22.2**（standalone + signals，zoneless（运行时无 zone.js）；OnPush 全量；无 NgModule，无 RxJS）
- **ng-zorro-antd 22.1**（与原 vendor 同源；`styles/ng-zorro-overrides.scss` 暗色覆盖）
- **Electron 44.4**（主进程 + renderer + 隐藏 DB 窗口 三进程；file:// 加载）
- **SCSS + CSS variables**（`data-pom-theme` 驱动多主题，打在 `<html>` 避免弹窗闪烁）
- **PouchDB** IndexedDB（Book/Chapter 持久化）+ **localStorage**（设置）
- **valibot 1.5**（IPC 入参 runtime schema 验证；`safeHandle` 工厂统一校验）
- **@angular/localize**（i18n 机制就位；zh-Hans 默认）
- **Vitest 5.0 + jsdom**（`src/` 与 `electron/` 两侧共测，v8 coverage：**93.62% 行 / 86.19% 分支 / 90.75% 函数 / 91.68% 语句** 总计；1186 tests across 74 files）+ **Playwright 1.63**（E2E，5 spec / 21 tests；Chromium only）
- **ESLint 9.39 + angular-eslint 22.5 + typescript-eslint 8.70**（`npm run lint`；flat config；0 errors / 0 warnings baseline，CI 已设门禁）
- **esbuild**（`build:db-window` 打包 DB 隐藏窗口渲染脚本 → `dist-electron/db-renderer.js`）

## 书源与扩展

- [书源开发指南](docs/Usage/BOOKSOURCE_GUIDE.md) — JSON 书源（BookSourceDoc）字段规范、CSS/正则双模式规则、GET/POST/POST_RAW 搜索、旧 `.js` 自动迁移
- [扩展开发指南](docs/Usage/EXTENSION_GUIDE.md) — UserScript 头部、v1 限制（仅元数据加载 + eval 测试入口）、`ad-remover.js` 示例
- [封面缓存说明](docs/Usage/COVER_CACHE.md) — 缓存目录、SSRF 防护、`local://` / `asset://` / `data:` / `http(s)` 渲染协议、`/settings/cache` 管理页
- [E2E 测试避坑指南](docs/Usage/E2E_PITFALLS.md) — Playwright 环境陷阱与正确写法：鼠标初始位置 (0,0) 误触发 hover、CSS transition 中间帧、配置文件必须在仓库根、`/search` 占位组件、reader stub 路由被重定向、导入按书名去重、浏览器模式无 Electron IPC、e2e 覆盖盲区

## 项目结构

```
src/
├── app/
│   ├── core/
│   │   ├── logic/         # 纯函数：chapter-split / text-format / bookshelf-sort / bookshelf-filter / bookshelf-group-name / auto-import-url / convert-chinese / settings-store / build-book-source-doc / rule-parse
│   │   ├── models/        # Book / Chapter / Settings / BookshelfGroup / BookSourceDoc（书源 JSON 文档 + valibot schema）
│   │   ├── services/      # BookService / BookshelfGroupService / DbService (PouchDB) / ReaderService / SettingsService / CfPromptService 等
│   │   ├── book-source/   # 书源体系：适配器注册表 + JSON 规则引擎 + legado 订阅源导入（source-meta.types.ts 在本层）
│   │   │   ├── adapters/  # 专用站（笔趣阁）/ 启发式密度算法兜底
│   │   │   ├── json-rule/ # JSON 规则引擎（engine / guard / json-rule.adapter / rule-engine.service）
│   │   │   ├── legado/    # Legado 订阅源 JSON 解析/翻译/导入
│   │   │   ├── smart-add/ # 智能添加规则引擎
│   │   │   └── source-test/# 书源五步测试
│   │   ├── data/          # 跨 book-source 子模块共享数据（good-sites 等）
│   │   ├── db/            # PouchDB 工具（bulk-result 错误分类、IpcPouchBackend 抽象）
│   │   └── cover/         # 封面缓存 / generators（程序生成封面）
│   ├── shared/components/ # 11 个子目录: book-card / book-group-dialog / bookshelf-group-dialog / change-book-source-dialog / cover-generator-dialog / cover-img / edit-book-info-dialog / jump-chapter-dialog / page-header / rules-panel / sidebar
│   ├── pages/             # bookshelf / universal-search / reader / disclaimer
│   │   ├── book-source/   # 书源管理 6 子页: list / search / smart-add / debug / test / editor
│   │   └── settings/      # 缓存管理
│   ├── modals/            # import-online / import-local-txt / import-legado / book-source-migration-report / export-book-sources / import-book-source-bundle / book-source-subscriptions（7 个弹窗，每个独立子目录）
│   ├── directives/        # 共享指令（如无限滚动 / 长按等）
│   ├── app.component.ts
│   ├── app.config.ts      # bootstrapApplication providers（含书源适配器注册）
│   └── app.routes.ts      # lazy load 路由
├── assets/
│   ├── fonts/             # 嵌入字体
│   └── themes/            # 主题 JSON（与 data-pom-theme 配对）
├── styles/
│   ├── tokens.scss
│   ├── ng-zorro-overrides.scss
│   ├── rules-panel.scss
│   └── ng-zorro.generated.css  # 构建产物（不入库）：按组件生成的 ng-zorro 样式
├── typings/               # 全局 .d.ts
└── test-setup.ts          # Vitest 初始化（@angular/compiler JIT）

electron/
├── main.ts                # 主进程入口（BrowserWindow 生命周期 + 单实例锁 + 书源启动迁移挂接）
├── preload.ts             # contextBridge 桥接（preload 暴露给 renderer 的 API 表）
├── window-state.ts        # 窗口位置/尺寸持久化（带边界与可见性校验）
├── auto-import.ts         # 文件拖入/剪贴板监听 → 自动入库
├── ipc/                   # 12 个 IPC handler：booksource / booksource-migrate / fetch / render / cover / external / cf-guard / encoding / safe-net / net-guard / fetch-session / schema
├── db/                    # 隐藏窗口：db-window.html + db-window.ts + db-renderer.ts（独立 PouchDB 进程隔离）
├── scripts/after-install.sh
├── www/                   # ng build 产物（生产加载）
└── *.spec.ts              # electron 侧单测（vitest.config.ts include 已包含）

e2e/                       # Playwright（5 个 spec；配置在仓库根 playwright.config.ts）
fixtures/                  # 书源迁移测试样本：booksources/（脱敏 .js 样本，booksource-migrate.spec.ts 用）+ MANIFEST.md
scripts/                   # 工具脚本：audit-booksources.ts（书源盘点，P0）+ e2e-*.cjs + check-package-deps.ts（打包依赖守卫）+ ng-zorro-css.ts（按组件生成 ng-zorro 样式）+ build-release.sh（一键打包，macOS / Linux 单一入口）
docs/
├── Architecture/          # 设计稿（白虎阅读 v1.1）
├── Usage/                 # BOOKSOURCE_GUIDE / EXTENSION_GUIDE / COVER_CACHE / E2E_PITFALLS
├── Task/                  # Active + Archive/2026-MM
├── superpowers/specs/     # 设计文档（如 2026-09-24-online-search-import-design.md）
└── CONVENTIONS.md         # 命名 / 拆分 / OnPush / 测试 等长篇参考

.omc/fullauto/             # fullauto 审计记录：convention-normalize / legado-migration / pomreader-arch-evo / pomreader-arch-evo-2
```

> 项目约定详见 [`AGENTS.md`](AGENTS.md)（硬规则，每会话必读）+ [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md)（长篇参考 + §exceptions 豁免清单）。

## 路由

| 路径 | 组件 / 子路由 | 说明 |
|---|---|---|
| `/` | redirect | → `/bookshelf` |
| `/bookshelf` | BookshelfComponent | 书架首页（lazy load） |
| `/search` | SearchPlaceholderComponent | 万能搜索占位（webview 由 AppComponent 外壳常驻保活，此处仅占标题） |
| `/book-sources/*` | 子路由 | 列表 / 搜索 / 智能添加 / 调试 / 测试 / 编辑 |
| `/settings/*` | 子路由 | 缓存管理 / 阅读偏好 |
| `/disclaimer` | DisclaimerComponent | 免责声明 |
| `/reader/:bookId/:chapterId` | ReaderComponent | 阅读器（不进 header，全屏） |
| `**` | redirect | → `/bookshelf` |

## 关键文件

### Angular 侧（src/app/）

- `core/logic/chapter-split.ts` — TXT 章节切分（核心算法）
- `core/services/book.service.ts` — 书架/章节中枢：导入、PouchDB 读写、章节内存缓存
- `core/book-source/json-rule/engine.ts` — JSON 规则引擎（BookSourceDoc.rules 四入口直接执行，行为与旧 JS 模板等价；护栏在 guard.ts）
- `core/services/settings.service.ts` — 阅读设置持久化与校验；主题经 `app.component.ts` 打在 `<html data-pom-theme>`
- `core/services/global-error-handler.ts` — 全局异常兜底 → ToastService
- `core/db/bulk-result.ts` — PouchDB bulkDocs 错误分类工具
- `styles/ng-zorro-overrides.scss` — ng-zorro 暗色主题覆盖（与原 vendor 一致）
- `pages/reader/reader.component.scss` — 阅读页主题样式（与组件同目录就近维护，经 `styles.scss` 全局引入）

### Electron 侧（electron/）

- `main.ts` — 主进程入口（窗口生命周期 / 单实例锁 / IPC 注册）
- `preload.ts` — contextBridge 桥接表（renderer 可访问的 IPC 白名单）
- `window-state.ts` — 窗口位置/尺寸持久化（含边界校验 + 显示器可见性判定）
- `ipc/schema.ts` — valibot IPC 入参 schema + `safeHandle` 工厂（多参数 spread 校验）
- `ipc/booksource-handler.ts` — 书源 JSON 文件 CRUD + 流式列表 + HTTP 代理
- `ipc/booksource-meta.ts` — 书源 meta 解析（JSON 直连 + 迁移期旧 `// @key` 头解析）+ 原子写
- `ipc/booksource-migrate.ts` — 存量 `.js` → `.json` 启动迁移（`booksources_legacy/` 归档 + needs-manual 判定 + 迁移报告）
- `ipc/fetch-handler.ts` — HTTP 抓取入口（encoding 协商 + safeNetRequest + CF Tier 1）
- `ipc/render-handler.ts` — 隐藏窗口（CF Tier 1 真实浏览器渲染）+ 销毁兜底
- `ipc/cf-guard.ts` — Cloudflare 挑战判定（基于 HTTP 状态/headers/body 头 4KB）
- `ipc/safe-net.ts` — net-guard + safeNetRequest（isPrivateHost SSRF 防护 + 私有 IP 黑名单）
- `ipc/encoding.ts` — 字节流解码（mode > Content-Type charset > HTML meta > utf-8；gbk/gb2312 归一化 gb18030）
- `db/db-window.ts` — 隐藏 DB 窗口主进程（独立 PouchDB 进程隔离）

## 与原 vendor 的差异

| 项 | 原 vendor | 本项目 |
|---|---|---|
| 源码 | 仅打包产物 | Angular 22 TypeScript |
| 外部源 | 硬编码接入 | 书源适配器体系（专用 / 启发式 / JSON 规则书源 / Legado 导入） |
| 主题切换 | `<body>` 上打标 | `<html>` 上打 `data-pom-theme`（避免弹窗背景闪烁） |
| 路由参数 | `/:bookId` | `/:bookId/:chapterId` |
| IPC 验证 | 无 | valibot `safeHandle` 工厂统一 runtime schema 校验 |

## 演进记录（2026-09）

- **EVO-1 ~ EVO-16**：架构演进 16 项（IPC 拆模块 + safeHandle / 沙箱硬化 v2 / DbWorker pool / 4 进程模型 / 测试覆盖 / 文档对齐等）；详见 [`docs/Task/Archive/2026-09/POMREADER_ARCH_EVOLUTION_PLAN.md`](docs/Task/Archive/2026-09/POMREADER_ARCH_EVOLUTION_PLAN.md) 与 `.omc/fullauto/pomreader-arch-evo/`
- 累计 1186 tests passing（74 files，src/ + electron/ 两侧）；外部审核 Round 9 APPROVED
- 主要 commit 锚点（详见 CHANGELOG §"Architecture Evolution"）：
  - EVO-1 `1765d00` BookRepository 拆出 → `d9979b1` 章节方法委托 ChapterLoader → `4af4c00` Loader/Updater 抽出 → `6a37fbe` BookUpdater 改用 BookRepositoryPort
  - EVO-2 `9628160` bulk-result helper
  - EVO-3 `97534be` / `e75c398` / `f2560f3` / `53d13d0` Worker Pool（factory → 完整 → 保守接通 → 池安全硬化）
  - EVO-4 `b226d6b` typed IPC schema via valibot safeHandle → `98c46eb` safeHandle rest args + DbService spec
  - EVO-6 `a63332a` OnPush 100% (15 component)
  - EVO-9 `04bb6bc` /search 路由 placeholder + AppComponent shell 常驻
  - EVO-11 `d3221f5` $localize wired (zh-Hans default)
  - EVO-12 `1e98637` / `d2affe9` reader / settings 拆纯逻辑 + service facade
  - EVO-16 集成在 EVO-1~8 commit 中：dev stale chunk 修复 + outputHashing:none + 懒加载自动重试
- **依赖大版本升级（2026-09-28）**：Angular 18→22 逐级迁移（ng-zorro / icons / angular-eslint lockstep）+ TS 6.0.3 + vitest 5.0 + zoneless；详见 [`docs/Task/Archive/2026-09/POMREADER_DEP_MAJOR_UPGRADE_PLAN.md`](docs/Task/Archive/2026-09/POMREADER_DEP_MAJOR_UPGRADE_PLAN.md)

## 下一步

- 加 CDP 截图对比原 app（视觉保真验证）
- 书源生态：完善 `smart-add` CSS 选择器 + `source-test` 自动化结果保存

## 打包与发布

### macOS（一键，区分 Intel / Apple Silicon / Universal）

```bash
npm run dist:mac              # 一键：只打当前机器的架构
npm run dist:mac:x64          # 只打 Intel (amd64)
npm run dist:mac:arm64        # 只打 Apple Silicon（M1/M2/M3/M4）
npm run dist:mac:universal    # 只打 universal（单文件双架构，体积约 2 倍）
npm run dist:mac:all          # 三种全打：x64 + arm64 + universal
```

入口脚本 [`scripts/build-release.sh`](scripts/build-release.sh)（macOS / Linux 单一入口，macOS 分支用 `--platform mac`）：`ng build` + `build:electron`（多架构共用，**只跑一次**）→ 逐架构 `electron-builder --mac --<arch>` → `verify:package` 校验 asar 依赖闭包。

**不带参数只出当前机器的架构**：Apple Silicon 出 arm64，Intel 出 x64。脚本会识别 Rosetta 转译
（`uname -m` 报 x86_64 但 `sysctl.proc_translated=1`），此时按真实芯片算 —— 在 Rosetta 终端里
跑默认也出 arm64 包。与 Linux 侧 `npm run dist:linux` 的默认口径一致。

产物按架构独立目录，互不覆盖；文件名带 `-mac-<arch>` 后缀，分发时不会拿错：

| 架构 | 输出目录 | 产物 |
|---|---|---|
| Intel x64 | `release/mac-x64/` | `pomreader-<version>-mac-x64.dmg` |
| Apple Silicon arm64 | `release/mac-arm64/` | `pomreader-<version>-mac-arm64.dmg` |
| universal | `release/mac-universal/` | `pomreader-<version>-mac-universal.dmg` |

其它开关：

| 参数 | 作用 |
|---|---|
| `--arch <name>` | `x64` / `arm64` / `universal` / `all`，缺省当前机器架构 |
| `--skip-build` | 复用已有 `electron/www` + `dist-electron`，只重跑打包（改图标/配置时省掉前端构建） |
| `--keep-going` | 某架构失败后继续跑另一个（默认遇错即停） |

> **必须在 macOS 上跑**：DMG 制作依赖 macOS 专有的 `sips`，universal 合并依赖
> `@electron/universal`（同样只支持 darwin），代码签名/公证也仅 macOS 可用。
> 脚本因此在开头硬性校验 `uname -s = Darwin`。

**交叉编译**：electron-builder 按目标架构拉取对应 Electron 发行版，打包过程不执行目标二进制，因此 **Intel 机器可打 arm64、Apple Silicon 可打 x64**，无需对应真机。静态验架构（dmg 是压缩镜像，需先挂载；卷名由 electron-builder 生成，含版本号）：

```bash
hdiutil attach -nobrowse -readonly release/mac-x64/pomreader-1.0.0-mac-x64.dmg
lipo -info "/Volumes/白虎阅读 1.0.0/白虎阅读.app/Contents/MacOS/白虎阅读"        # 期望 x86_64
hdiutil detach "/Volumes/白虎阅读 1.0.0"

hdiutil attach -nobrowse -readonly release/mac-arm64/pomreader-1.0.0-mac-arm64.dmg
lipo -info "/Volumes/白虎阅读 1.0.0-arm64/白虎阅读.app/Contents/MacOS/白虎阅读"  # 期望 arm64
hdiutil detach "/Volumes/白虎阅读 1.0.0-arm64"
```

**签名**：当前 `build.mac` 未配 Developer ID，产物为未签名 + 未公证。接收方首次打开需右键 →「打开」，或 `xattr -cr /Applications/白虎阅读.app`。正式分发需补证书 `CSC_LINK` / `CSC_KEY_PASSWORD`（p12），公证 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`。

### Linux（一键，四个发行版目标）

```bash
npm run dist:linux              # 一键：自动识别当前发行版，只打当前架构
npm run dist:linux:manjaro      # pacman 包（Manjaro / Arch 系）
npm run dist:linux:deepin       # deb 包（Deepin）
npm run dist:linux:ubuntu       # deb 包（Ubuntu）
npm run dist:linux:generic      # 通用 tar.gz
npm run dist:linux:all          # 以上全部
```

入口脚本 [`scripts/build-release.sh`](scripts/build-release.sh)（macOS / Linux 单一入口，Linux 分支用 `--platform linux`）：`ng build` + `build:electron` + `verify:package`（**所有目标共用，只跑一次**）→ 逐发行版 × 逐架构 `electron-builder --linux <target> --<arch>`。

产物按发行版独立目录，互不覆盖：

| 目标 | 输出目录 | 产物 | 安装 |
|---|---|---|---|
| manjaro | `release/linux-manjaro/` | `pomreader-1.0.0.pacman` | `sudo pacman -U release/linux-manjaro/*.pacman` |
| deepin | `release/linux-deepin/` | `pomreader_1.0.0_amd64.deb` | `sudo apt install ./release/linux-deepin/*.deb` |
| ubuntu | `release/linux-ubuntu/` | `pomreader_1.0.0_amd64.deb` | `sudo apt install ./release/linux-ubuntu/*.deb` |
| linux | `release/linux-generic/` | `白虎阅读-1.0.0.AppImage` + `pomreader-1.0.0.tar.gz` | 直接运行 `.AppImage`（双击即用） |

其它开关：

| 参数 | 作用 |
|---|---|
| `--distro <name>` | `linux` / `manjaro` / `deepin` / `ubuntu` / `all`，缺省按 `/etc/os-release` 识别 |
| `--arch <name>` | `x64` / `arm64` / `armv7l` / `ia32` / `all`，缺省当前架构 |
| `--appimage` | 为 manjaro / deb 目标**也追加**一份 AppImage（通用 linux 目标默认已带） |
| `--skip-build` | 复用已有 `electron/www` + `dist-electron`，只重跑打包（改图标/配置时省掉前端构建） |
| `--keep-going` | 某目标失败后继续跑下一个（默认遇错即停） |

**不带参数 = 直接产出当前系统可用的安装包**：脚本读 `/etc/os-release` 自动识别发行版，
Manjaro/Arch 系 → `.pacman`（`pacman -U` 直接装）、Ubuntu/Deepin/Debian 系 → `.deb`
（`apt install ./` 直接装）、其它发行版 → `.AppImage`（单文件，双击即跑，自带桌面项与全套图标）。
通用目标里的 `.tar.gz` 只是裸目录（无桌面项、无图标、无 `/usr/bin` 软链），属于手动部署用的备用件。

**deepin 与 ubuntu 产物相同**：两者同为 Debian 格式，依赖清单用 Debian 原生 `|` 替代语法同时覆盖
Ubuntu 24.04+ 的 t64 改名与 Deepin / Debian 的旧包名，故同一份 `.deb` 两边通用；
`--distro all` 时 deb 只构建一次，产物复制到两个目录。

**依赖清单**在 `package.json`（`build.pacman.depends` / `build.deb.depends`）统一维护 —— electron-builder
内置的默认清单含已下架的包（如 `http-parser`）且缺 `libasound2` / `libcups2`，直接用会在依赖解析阶段失败。
取舍规则、Arch↔Debian 包名对照、t64 改名清单见
[`docs/Usage/LINUX_PACKAGING.md`](docs/Usage/LINUX_PACKAGING.md)。

**AppArmor（Ubuntu 24+ 启动硬需求）**：Ubuntu 24.04 起默认限制 unprivileged user namespace，
未装 AppArmor profile 的 Electron 应用无法启动。打包时随包生成 profile，
由安装脚本落到 `/etc/apparmor.d/pomreader` 并重新加载。

### 其它平台

```bash
npm run dist        # 按当前宿主平台打包 → release/
npm run dist:win    # Windows（NSIS 安装包）
```

### 打包产物依赖校验

```bash
npm run verify:package    # 校验 app.asar 内是否齐备主进程运行时依赖
```

打包产物只保留主进程真正 `require` 的 8 个运行时包（约 3.3MB）；渲染端依赖
（Angular / ng-zorro / rxjs / opencc-js 等）全部由 esbuild 打进 bundle，运行时
不再读取 `node_modules`。该脚本从 `dist-electron/**` 扫 bare `require()` 求传递闭包，
与 `app.asar` 实际内容比对，**缺包则退出码 1** —— 防止新增主进程依赖后打包版静默崩溃。

新增主进程运行时依赖时，详见 [`docs/CONVENTIONS.md §10`](docs/CONVENTIONS.md)。

### ng-zorro 样式按组件生成

```bash
npm run build:ng-zorro-css    # 重新生成 src/styles/ng-zorro.generated.css
```

首屏 CSS **不含** ng-zorro 全量样式（`ng-zorro-antd.min.css`，556KB min），
而是由 [`scripts/ng-zorro-css.ts`](scripts/ng-zorro-css.ts) 按本项目实际用到的
组件生成（core + 各组件 `entry.less`，含组件自身的 `patch.less` 与样式依赖）——
实测 **595KB → 386KB（-35%）**，初始包 1.79MB → 1.58MB。

- 组件清单**自动推导**：扫描 `src/` 下所有 `from 'ng-zorro-antd/<comp>'` 导入，
  新增/删除组件无需手工维护；
- `src/styles/ng-zorro.generated.css` 是**构建产物，不入库**
  （`npm run build` / `start` / `watch` / `dev` 会自动先生成）；
- 脚本内置守卫：漏组件 → 退出码 1（构建直接失败），不会静默掉样式。

详见 [`docs/CONVENTIONS.md §10.4`](docs/CONVENTIONS.md)。

## 排错（Linux 打包 / 运行）

| 症状 | 原因 | 解决 |
|---|---|---|
| 启动报 `Cannot find module 'iconv-lite'` 并卡死 | 该依赖被放在 `devDependencies`，electron-builder 只打包 `dependencies` | 把运行时依赖移到 `dependencies` 后重新打包 |
| 打开过阅读页后关闭窗口，进程不退出、再次启动打不开界面 | 抓取用的隐藏窗口（`render-handler.ts`）未随主窗口销毁，`window-all-closed` 不触发；单实例锁又把新启动转发给僵尸进程 | 已在 `electron/main.ts` 修复：主窗口 `closed` 时销毁所有残留窗口 |
| 启动报 `libva error: i965_drv_video.so init failed` / `vaInitialize failed` | Chromium 尝试 VA-API 视频硬解，系统只有旧 i965 驱动，在 Comet Lake+ / 混合显卡上初始化失败。**无害警告**，会自动退回软件解码 | 装新驱动即可消除：`sudo pacman -S intel-media-driver`（可用 `libva-utils` 的 `vainfo` 验证） |
| 打包 `pacman` 目标失败：`libcrypt.so.1: cannot open shared object file` | electron-builder 内置的 fpm(ruby) 需要 `libcrypt.so.1` | `sudo pacman -S libxcrypt-compat` |
| 打包警告 `desktopName is not set in package.json` | 窗口 WM_CLASS 与 .desktop 文件不匹配，任务栏/启动器无法关联窗口 | `desktopName` 放 package.json **根级**（非 `build` 内），并在 `build.linux` 设 `syncDesktopName: true` |
| Angular + Electron `file://` 报 `Failed to fetch dynamically imported module` | Angular 默认 `<base href="/">` + esbuild chunk hash 双重根因（base href 解析 + 陈旧 chunk） | 详见 `memory/angular-electron-file-base-href.md` 与 `memory/angular-electron-stale-chunk-hash.md`（同时改 `<base href="./">` + Angular `useHash=true` + 启动前清缓存） |
| 生产构建后界面无样式（功能正常、只是没 CSS） | `npm run build` 尾部的 `scripts/csp-hash.ts` 没跑（手工 `ng build`、或 `--skip-build` 复用了未改写的产物），内联脚本被 CSP 拦掉、样式表停在 `media="print"` | 重跑 `npm run build`；或单独 `npm run csp-hash`（幂等） |
| `npm ci` 后 `npm run dev` / `npm run dist` 报找不到 Electron 可执行文件 | Electron 45 的 npm 包不再用 postinstall 下载二进制（改提供 `install-electron` bin），裸 `npm ci` 后 `node_modules/electron/dist/` 与 `path.txt` 均不存在 | 仓库已补 postinstall（`node scripts/ensure-electron.cjs`）；手动补救 `node node_modules/electron/install.js`；离线或不需要桌面运行时 `POM_SKIP_ELECTRON_DOWNLOAD=1 npm ci` |
| `dist-electron/` 出现在仓库根目录 | `npm run build:electron` 产物未声明在 `.gitignore`（已修复）；构建过程中生成 | `.gitignore` 已配置忽略；无需清理仓库内残留（首次 `npm run dist` 后自然消失） |

## 相关文档

### 项目根
- [`LICENSE`](LICENSE) — MIT
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — 提交流程（commit / PR / 测试要求）
- [`CHANGELOG.md`](CHANGELOG.md) — 版本历史（含 EVO-1~16 commit 锚点表）

### 设计 & 架构
- [`docs/Architecture/2026-09-24-POMREADER_UI_CLONE_DESIGN.md`](docs/Architecture/2026-09-24-POMREADER_UI_CLONE_DESIGN.md) — 设计稿 v1.1
- [`docs/superpowers/specs/2026-09-24-online-search-import-design.md`](docs/superpowers/specs/2026-09-24-online-search-import-design.md) — 在线搜索+导入设计

### 任务归档
- [`docs/Task/README.md`](docs/Task/README.md) — 任务索引（active + archive 总览）
- [`docs/Task/Archive/2026-09/POMREADER_P1_P2_HARDENING_PLAN.md`](docs/Task/Archive/2026-09/POMREADER_P1_P2_HARDENING_PLAN.md) — P1+P2 基础设施硬化（已 completed）
- [`docs/Task/Archive/2026-09/POMREADER_ARCH_EVOLUTION_PLAN.md`](docs/Task/Archive/2026-09/POMREADER_ARCH_EVOLUTION_PLAN.md) — EVO-1 ~ EVO-16 演进计划（已 completed）
- [`docs/Task/Archive/2026-09/`](docs/Task/Archive/2026-09/) — 历史任务归档（13 项已完成计划）

> 历史 fullauto 审计记录保留在 `.omc/fullauto/` 下（`pomreader-arch-evo/`、`pomreader-arch-evo-2/`、`convention-normalize/`、`legado-migration/`）。