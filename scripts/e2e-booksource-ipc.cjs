/**
 * IPC 冒烟（真实 Electron + preload + 主进程 handler）—— 验证书源 IPC 链路：
 * sourceDir 两目录白名单（booksources / booksources_legacy，realpath 相等判定）与
 * read/delete/save-draft 迁 safeHandle 后的 valibot 入参校验；
 * 另含 pom:db-request 的 op 白名单（4 个正向 op + destroy 被拒）与
 * pom:fetch-rendered 的本地 URL 拒绝（SSRF 守卫）。
 *
 * ⚠️ 这是仓库里唯一能真正验证到 Electron 主进程 / preload / IPC 的自动化用例
 *    （Playwright e2e 是浏览器模式，window.pomAPI 不存在，见 E2E_PITFALLS P-7/P-8）。
 *
 * 前置条件：`npm run build` + `npm run build:electron`（需 electron/www 与 dist-electron）。
 * 运行：node scripts/e2e-booksource-ipc.cjs（或 npm run test:ipc）
 * 环境变量：IPC_SMOKE_PORT 调试端口，默认 9444（CI 并发时避免撞端口）
 *           ELECTRON_EXTRA_ARGS 透传额外 Electron 启动参数（空格分隔），
 *             如 CI 容器里需要 --no-sandbox
 *           IPC_SMOKE_PACKAGED_BIN 指向**打包产物**的可执行文件
 *             （如 release/linux-unpacked/pomreader）：此时直接启动该二进制，
 *             用于验证打包态 + Electron fuses 下的真实启动与 IPC 链路
 *
 * 用独立 --user-data-dir：不抢用户正在运行实例的单实例锁，也不碰真实书库；
 * 退出时强杀子进程并清理 profile（含失败路径）。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const DEBUG_PORT = Number(process.env.IPC_SMOKE_PORT || 9444);
const EXTRA_ARGS = process.env.ELECTRON_EXTRA_ARGS
  ? process.env.ELECTRON_EXTRA_ARGS.split(' ').filter(Boolean)
  : [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pom-ipc-smoke-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pom-ipc-outside-'));
const mainDir = path.join(profile, 'booksources');
const legacyDir = path.join(profile, 'booksources_legacy');
fs.mkdirSync(mainDir, { recursive: true });
fs.mkdirSync(legacyDir, { recursive: true });
fs.writeFileSync(path.join(legacyDir, 'old.js'), '// @name legacy', 'utf-8');
fs.writeFileSync(path.join(outside, 'secret.json'), 'TOP-SECRET', 'utf-8');
fs.writeFileSync(path.join(outside, 'keep.js'), 'x', 'utf-8');
fs.writeFileSync(path.join(outside, 'y.json'), JSON.stringify({ format: 'pomreader.booksource' }), 'utf-8');
// booksources 内指向 userData 外的符号链接
fs.symlinkSync(path.join(outside, 'secret.json'), path.join(mainDir, 'evil.json'));

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

const DOC = {
  format: 'pomreader.booksource',
  schemaVersion: 1,
  uuid: 'uuid-smoke',
  name: '冒烟源',
  homepage: 'https://example.com/',
  urls: ['https://example.com/'],
  enabled: true,
  sourceType: 'novel',
  tags: [],
  minDelayMs: 0,
  requireUrls: [],
  headers: {},
  rules: {
    siteName: '冒烟源',
    searchPath: '/search',
    searchItemPattern: '.item',
    bookTitlePattern: '.title',
    bookAuthorPattern: '.author',
    chapterItemPattern: '.chapter',
    contentPattern: '.content',
  },
};

(async () => {
  const electronBin = process.env.IPC_SMOKE_PACKAGED_BIN
    ? path.resolve(process.env.IPC_SMOKE_PACKAGED_BIN)
    : path.join(ROOT, 'node_modules', '.bin', 'electron');
  const packaged = !!process.env.IPC_SMOKE_PACKAGED_BIN;
  const env = { ...process.env };
  delete env.POM_DEV_URL; // 强制走 file:// 打包态产物，不依赖 dev server
  // 打包态：ELECTRON_RUN_AS_NODE 等环境变量不能泄漏进产物进程（fuse 已关闭，但显式清理更稳）
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = spawn(
    electronBin,
    [
      // 源码态需要把项目根作为应用入口；打包态的可执行文件自身就是入口
      ...(packaged ? [] : ['.']),
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      ...EXTRA_ARGS,
    ],
    { cwd: packaged ? path.dirname(electronBin) : ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  app.stderr.on('data', (d) => {
    const line = String(d).trim();
    if (line && !/dbus|GPU|Vulkan|gbm|EGL|IMKClient|IMKInputSession/i.test(line)) {
      console.log('[electron]', line);
    }
  });

  let browser;
  const results = [];
  const record = (name, pass, detail) => {
    results.push({ name, pass, detail });
    console.log(`${pass ? '✅' : '❌'} ${name} — ${JSON.stringify(detail)}`);
  };

  try {
    let version = null;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      try { version = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/version`); break; } catch { /* not ready */ }
    }
    if (!version) throw new Error('electron devtools 端口未就绪');
    console.log('[env] 运行时 Browser:', version.Browser);
    console.log('[env] 运行时 User-Agent:', version['User-Agent']);
    browser = await puppeteer.connect({
      browserWSEndpoint: version.webSocketDebuggerUrl,
      defaultViewport: null,
    });

    let page = null;
    for (let i = 0; i < 60; i++) {
      const pages = await browser.pages();
      // 主页面加载后 hash 路由会把 URL 改写成 .../www/browser/#/bookshelf（不含 index.html）
      page = pages.find((p) => p.url().includes('/www/browser/'));
      if (page) break;
      await sleep(500);
    }
    if (!page) throw new Error('未找到应用主页面');
    await sleep(3000); // 等 Angular 起来 + preload 注入

    // 页面内统一调用器：成功返回 {ok:true,value}，失败返回 {ok:false,msg}
    await page.evaluate(() => {
      window.__call = async (fn) => {
        try {
          const v = await fn();
          return { ok: true, value: typeof v === 'string' ? v.slice(0, 200) : v ?? null };
        } catch (e) {
          return { ok: false, msg: String((e && e.message) || e) };
        }
      };
    });

    const api = await page.evaluate(() => ({
      read: !!window.pomAPI?.booksourceRead,
      del: !!window.pomAPI?.booksourceDelete,
      draft: !!window.pomAPI?.booksourceSaveDraft,
      saveJson: !!window.pomAPI?.booksourceSaveJson,
      dbRequest: !!window.pomAPI?.dbRequest,
      fetchHtml: !!window.pomAPI?.fetchHtml,
      fetchRendered: !!window.pomAPI?.fetchRendered,
    }));
    record('preload 注入 pomAPI 书源通道', api.read && api.del && api.draft && api.saveJson, api);

    // 1. 正向：userData 内（legacy 目录）可读
    let r = await page.evaluate(
      (dir) => window.__call(() => window.pomAPI.booksourceRead('old.js', dir)),
      legacyDir,
    );
    record('read：userData 内 legacy 目录可读', r.ok && r.value === '// @name legacy', r);

    // 2. 正向：save-json 写主目录 → read 读回
    r = await page.evaluate((doc) => window.__call(() => window.pomAPI.booksourceSaveJson('smoke.json', doc, null)), DOC);
    const savedOk = r.ok;
    r = await page.evaluate(() => window.__call(() => window.pomAPI.booksourceRead('smoke.json', null)));
    record(
      'save-json + read：主目录正常读写',
      savedOk &&
        r.ok &&
        String(r.value).includes('uuid-smoke') &&
        fs.existsSync(path.join(mainDir, 'smoke.json')),
      r,
    );

    // 3. 越界 read（外部目录 / /etc）
    r = await page.evaluate((dir) => window.__call(() => window.pomAPI.booksourceRead('secret.json', dir)), outside);
    record('read：userData 外 sourceDir 被拒', !r.ok && /sourceDir/.test(r.msg || ''), r);
    r = await page.evaluate(() => window.__call(() => window.pomAPI.booksourceRead('passwd', '/etc')));
    record('read：/etc 被拒', !r.ok && /sourceDir/.test(r.msg || ''), r);

    // 4. 符号链接文件
    r = await page.evaluate(() => window.__call(() => window.pomAPI.booksourceRead('evil.json', null)));
    record('read：指向外部的符号链接被拒', !r.ok && /符号链接/.test(r.msg || ''), r);

    // 5. 越界 delete（文件必须仍在）
    r = await page.evaluate((dir) => window.__call(() => window.pomAPI.booksourceDelete('keep.js', dir)), outside);
    record('delete：userData 外被拒且文件未删', !r.ok && /sourceDir/.test(r.msg || '') && fs.existsSync(path.join(outside, 'keep.js')), r);

    // 6. 越界 save-json / toggle-json / delete-json
    r = await page.evaluate((a) => window.__call(() => window.pomAPI.booksourceSaveJson('x.json', a.doc, a.dir)), { doc: DOC, dir: outside });
    record('save-json：userData 外被拒且未落盘', !r.ok && /sourceDir/.test(r.msg || '') && !fs.existsSync(path.join(outside, 'x.json')), r);
    r = await page.evaluate((dir) => window.__call(() => window.pomAPI.booksourceToggleJson('y.json', false, dir)), outside);
    record('toggle-json：userData 外被拒', !r.ok && /sourceDir/.test(r.msg || ''), r);
    r = await page.evaluate((dir) => window.__call(() => window.pomAPI.booksourceDeleteJson('y.json', dir)), outside);
    record('delete-json：userData 外被拒且文件未删', !r.ok && /sourceDir/.test(r.msg || '') && fs.existsSync(path.join(outside, 'y.json')), r);

    // 7. safeHandle 生效：非字符串 fileName / content
    r = await page.evaluate(() => window.__call(() => window.pomAPI.booksourceRead(123, null)));
    record('read：非字符串 fileName 被 schema 拒', !r.ok && /invalid args/.test(r.msg || ''), r);
    r = await page.evaluate(() => window.__call(() => window.pomAPI.booksourceDelete(42, null)));
    record('delete：非字符串 fileName 被 schema 拒', !r.ok && /invalid args/.test(r.msg || ''), r);
    r = await page.evaluate(() => window.__call(() => window.pomAPI.booksourceSaveDraft('d.json', 123)));
    record('save-draft：非字符串 content 被 schema 拒', !r.ok && /invalid args/.test(r.msg || ''), r);

    // 8. save-draft 正向
    r = await page.evaluate(() => window.__call(() => window.pomAPI.booksourceSaveDraft('draft.json', '{"a":1}')));
    const draftOk = r.ok && fs.existsSync(path.join(profile, 'booksources_drafts', 'draft.json'));
    record('save-draft：写入 booksources_drafts', draftOk, r);

    // 9. S8 两目录白名单：userData 内但非白名单的目录一律拒绝（含白名单的子目录）
    for (const [label, dir] of [
      ['userData 根目录', profile],
      ['userData 内其它子目录', path.join(profile, 'Local Storage')],
      ['booksources 的子目录', path.join(mainDir, 'nested')],
      ['booksources_legacy 的子目录', path.join(legacyDir, 'nested')],
    ]) {
      r = await page.evaluate((d) => window.__call(() => window.pomAPI.booksourceRead('old.js', d)), dir);
      record(`read：${label}（非白名单）被拒`, !r.ok && /sourceDir/.test(r.msg || ''), r);
    }

    // 10. pom:db-request：4 个白名单 op 正向 + destroy 被 schema 拒（S1）
    const dbReady = !!api.dbRequest;
    record('preload 注入 pomAPI.dbRequest', dbReady, { dbRequest: dbReady });
    if (dbReady) {
      r = await page.evaluate(() =>
        window.__call(() => window.pomAPI.dbRequest('put', [{ _id: 'smoke:1', type: 'smoke', v: 1 }])),
      );
      record('db-request put：写入成功', r.ok && r.value?.ok === true, r);

      r = await page.evaluate(() => window.__call(() => window.pomAPI.dbRequest('get', ['smoke:1'])));
      record(
        'db-request get：读回一致',
        r.ok && r.value?.ok === true && r.value?.result?._id === 'smoke:1',
        r,
      );

      r = await page.evaluate(() =>
        window.__call(() =>
          window.pomAPI.dbRequest('bulkDocs', [
            [
              { _id: 'smoke:2', type: 'smoke' },
              { _id: 'smoke:3', type: 'smoke' },
            ],
          ]),
        ),
      );
      record(
        'db-request bulkDocs：批量写入 2 条',
        r.ok && r.value?.ok === true && Array.isArray(r.value?.result) && r.value.result.length === 2,
        r,
      );

      r = await page.evaluate(() =>
        window.__call(() => window.pomAPI.dbRequest('allDocs', [{ keys: ['smoke:1', 'smoke:2'] }])),
      );
      record(
        'db-request allDocs：按 keys 读回 2 行',
        r.ok && r.value?.ok === true && Array.isArray(r.value?.result?.rows) && r.value.result.rows.length === 2,
        r,
      );

      r = await page.evaluate(() => window.__call(() => window.pomAPI.dbRequest('destroy', [])));
      record('db-request destroy：被 schema 拒（op 白名单）', !r.ok && /invalid args/.test(r.msg || ''), r);

      r = await page.evaluate(() =>
        window.__call(() => window.pomAPI.dbRequest('bulkDocs', [new Array(50_001).fill({ _id: 'x' })])),
      );
      record('db-request bulkDocs：超 50k 条被 schema 拒', !r.ok && /invalid args/.test(r.msg || ''), r);
    }

    // 11. SSRF 守卫：本地 URL 在 fetch-html / fetch-rendered 两侧都被拒（不发起加载）
    r = await page.evaluate(() => window.__call(() => window.pomAPI.fetchHtml('http://127.0.0.1:8080/x')));
    record('fetch-html：本地 URL 返回 invalid-url', r.ok && r.value?.error === 'invalid-url', r);
    r = await page.evaluate(() => window.__call(() => window.pomAPI.fetchRendered('http://127.0.0.1:8080/x')));
    record('fetch-rendered：本地 URL 返回 invalid-url', r.ok && r.value?.error === 'invalid-url', r);
  } catch (e) {
    console.log('TEST ERROR:', e.message);
    process.exitCode = 2;
  } finally {
    if (browser) await browser.disconnect().catch(() => {});
    app.kill('SIGTERM');
    await sleep(1200);
    if (!app.killed) app.kill('SIGKILL');
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }

  console.log('\n=== RESULT ===');
  for (const x of results) console.log(`${x.pass ? '✅ PASS' : '❌ FAIL'}: ${x.name}`);
  if (!process.exitCode) process.exitCode = results.length > 0 && results.every((x) => x.pass) ? 0 : 1;
})();
