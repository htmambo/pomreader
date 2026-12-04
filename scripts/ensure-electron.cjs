#!/usr/bin/env node
/**
 * 确保 Electron 二进制就位（npm ci / npm install 的 postinstall 钩子）。
 *
 * 背景：Electron 45 的 npm 包**不再声明 postinstall**，二进制下载改由包内
 * `install-electron` bin（即 install.js）显式触发。因此 `npm ci` 之后
 * `node_modules/electron/dist/` 与 `path.txt` 都不存在，`npm run dev` /
 * `npm run dist` 会在启动 Electron 时直接失败。本脚本补上这一步。
 *
 * 跳过条件（任一命中即 exit 0，不报错）：
 * - `POM_SKIP_ELECTRON_DOWNLOAD=1`：离线环境 / 明确不需要桌面运行（如只跑 lint + e2e）
 * - `node_modules/electron` 不存在：`npm ci --omit=dev` 等未装 devDependencies 的场景
 * - 二进制已就位（path.txt 指向的可执行文件存在）：`npm install` 增量安装时避免重复下载
 *
 * 下载失败时**以非零码退出**，让问题在安装期暴露，而不是等到 `npm run dev` 才报
 * 「找不到 Electron 可执行文件」；确需跳过请设 POM_SKIP_ELECTRON_DOWNLOAD=1。
 */
const { existsSync, readFileSync } = require('fs');
const { join } = require('path');
const { spawnSync } = require('child_process');

const root = join(__dirname, '..');
const electronDir = join(root, 'node_modules', 'electron');
const installJs = join(electronDir, 'install.js');
const pathTxt = join(electronDir, 'path.txt');

if (process.env.POM_SKIP_ELECTRON_DOWNLOAD === '1') {
  console.log('[ensure-electron] POM_SKIP_ELECTRON_DOWNLOAD=1 → 跳过二进制下载');
  process.exit(0);
}

if (!existsSync(installJs)) {
  console.log('[ensure-electron] 未安装 electron（--omit=dev？）→ 跳过');
  process.exit(0);
}

// 已就位判定：path.txt 记录的是相对 dist/ 的可执行文件路径（macOS/Windows/Linux 各自不同）
if (existsSync(pathTxt)) {
  const rel = readFileSync(pathTxt, 'utf-8').trim();
  if (rel && existsSync(join(electronDir, 'dist', rel))) {
    console.log('[ensure-electron] Electron 二进制已就位 → 跳过');
    process.exit(0);
  }
}

console.log('[ensure-electron] 下载 Electron 二进制（node node_modules/electron/install.js）…');
const r = spawnSync(process.execPath, [installJs], { cwd: root, stdio: 'inherit' });
if (r.status !== 0) {
  console.error('[ensure-electron] Electron 二进制下载失败。');
  console.error('[ensure-electron] 手动补救：node node_modules/electron/install.js');
  console.error('[ensure-electron] 或跳过：POM_SKIP_ELECTRON_DOWNLOAD=1 npm ci');
  process.exit(r.status ?? 1);
}
console.log('[ensure-electron] 完成');
