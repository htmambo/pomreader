/**
 * 构建后收紧 CSP：把产物 index.html 的 `script-src` 里的 `'unsafe-inline'`
 * 换成「实际存在的内联脚本」的 sha256 hash。
 *
 * ── 为什么 ──────────────────────────────────────────────────────────────
 * Angular 生产构建的 critical CSS 内联（beasties）会在 index.html 里插两样东西：
 * 一段内联 `<style>`，和一段内联 `<script>`（把
 * `<link media="print" data-beasties-media="all">` 切回 media="all"）。
 * 为了让那段脚本能跑，源码 CSP 的 script-src 不得不带 `'unsafe-inline'` ——
 * 而它会让**任何**被注入的 inline `<script>` 都获准执行，等于把 CSP 对 XSS 的
 * 防线整个让掉。
 *
 * 本脚本在 `ng build` 之后按**实际产物**算出内联脚本的 sha256 写回 CSP，并删掉
 * `'unsafe-inline'`：内联脚本照常执行，其它 inline 脚本一律被拦。
 *
 * ── 约束 ────────────────────────────────────────────────────────────────
 * - 必须跟在每个产出 index.html 的生产构建之后跑（已挂进 `npm run build` 尾部，
 *   `electron` / `dist` / scripts/build-release.sh 都经由它）。漏跑的后果：内联
 *   脚本被 CSP 拦掉 → 样式表停在 `media="print"` → 界面无样式（功能正常）。
 * - `style-src` 不动：Angular 运行时仍会注入 `<style>`，且 CSS 注入风险远低于脚本。
 * - `connect-src` 收紧为 `'self' file:`（S9）：Electron 里所有出网都走主进程 IPC
 *   （fetch-html / booksource-http-proxy / 封面 / Legado 订阅），渲染进程不需要直连远端。
 *   渲染端唯一直接 `fetch()` 远端的是浏览器降级路径（`window.pomAPI` 不存在时）。
 *   dev（ng serve）不经过本脚本，CSP 保持原样（HMR 仍需 ws:）。
 * - 幂等：重复执行不会累积 hash（先清掉旧的 `'sha256-...'` 再写新的）。
 * - 找不到 CSP meta / 没有 script-src 指令 / 自检不通过 → 退出码 1（构建失败）。
 *
 * 用法：node scripts/csp-hash.ts [index.html 路径]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(import.meta.filename), '..');
const INDEX = path.resolve(
  process.argv[2] ?? path.join(ROOT, 'electron', 'www', 'browser', 'index.html'),
);

/** CSP meta 标签（属性顺序不敏感：先取整标签，再单独取 content） */
const META_RE = /<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/i;
const CONTENT_RE = /\bcontent="([^"]*)"/i;
/** 内联脚本 = 没有 src 属性的 <script>…</script> */
const INLINE_SCRIPT_RE = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;

function fail(msg: string): never {
  console.error(`[csp-hash] ${msg}`);
  process.exit(1);
}

const html = readFileSync(INDEX, 'utf-8');
const metaTag = html.match(META_RE)?.[0];
if (!metaTag) fail(`${INDEX} 中找不到 Content-Security-Policy meta`);
const csp = metaTag!.match(CONTENT_RE)?.[1];
if (!csp) fail(`${INDEX} 的 CSP meta 缺少 content 属性`);

// 1) 收集内联脚本 → sha256（hash 的输入必须是标签之间的原文，一字不差）
const hashes: string[] = [];
for (const m of html.matchAll(INLINE_SCRIPT_RE)) {
  const code = m[1];
  if (code.trim() === '') continue; // 空脚本不需要 hash
  hashes.push(`'sha256-${createHash('sha256').update(code, 'utf-8').digest('base64')}'`);
}

// 2) 重写 script-src：删 'unsafe-inline' 与旧 hash，追加本次算出的 hash
const directives = csp!
  .split(';')
  .map((d) => d.trim())
  .filter(Boolean);
let touched = false;
let connectTouched = false;
/** S9：生产产物的 connect-src 收敛目标（渲染进程不再直连远端，出网全走主进程 IPC） */
const CONNECT_SRC_PROD = "connect-src 'self' file:";
const nextDirectives = directives.map((d) => {
  if (/^connect-src\b/i.test(d)) {
    connectTouched = true;
    return CONNECT_SRC_PROD;
  }
  if (!/^script-src\b/i.test(d)) return d;
  touched = true;
  const tokens = d
    .split(/\s+/)
    .slice(1)
    .filter((t) => t !== "'unsafe-inline'" && !/^'sha256-/.test(t));
  return ['script-src', ...tokens, ...hashes].join(' ');
});
if (!touched) fail('CSP 中没有 script-src 指令');
if (!connectTouched) fail('CSP 中没有 connect-src 指令');

const nextCsp = nextDirectives.join('; ');
const nextMeta = metaTag!.replace(CONTENT_RE, () => `content="${nextCsp}"`);
const nextHtml = html.replace(metaTag!, () => nextMeta);
writeFileSync(INDEX, nextHtml, 'utf-8');

// 3) 自检：产物里每个内联脚本都能在 CSP 中找到自己的 hash，且 script-src 不再有 unsafe-inline
const after = readFileSync(INDEX, 'utf-8');
const afterCsp = after.match(META_RE)?.[0].match(CONTENT_RE)?.[1] ?? '';
const scriptSrc = afterCsp
  .split(';')
  .map((d) => d.trim())
  .find((d) => /^script-src\b/i.test(d));
if (!scriptSrc) fail('自检失败：改写后 CSP 里没有 script-src');
if (scriptSrc!.includes("'unsafe-inline'")) fail('自检失败：script-src 仍含 unsafe-inline');
const missing = hashes.filter((h) => !scriptSrc!.includes(h));
if (missing.length > 0) fail(`自检失败：以下 hash 未写入 CSP → ${missing.join(' ')}`);

// 4) connect-src 自检：必须是精确的 'self' file:，不得残留 ws:/http:/https: 等远端来源
const connectSrc = afterCsp
  .split(';')
  .map((d) => d.trim())
  .find((d) => /^connect-src\b/i.test(d));
if (connectSrc !== CONNECT_SRC_PROD) {
  fail(`自检失败：connect-src 应为 "${CONNECT_SRC_PROD}"，实际为 "${connectSrc ?? '(缺失)'}"`);
}

console.log(
  `[csp-hash] ${path.relative(ROOT, INDEX)}：script-src 已移除 'unsafe-inline'，注入 ${hashes.length} 个 sha256；connect-src 已收紧为 'self' file:`,
);
