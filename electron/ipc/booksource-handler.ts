/**
 * 书源文件 IPC handler（JSON 书源 CRUD + 流式列表 + legacy 读取/删除 + HTTP 代理；§3.4）
 *
 * - 主目录 `<userData>/booksources/`；草稿 `<userData>/booksources_drafts/`
 * - 写文件走 `atomicWrite`（FR-1.5：写入失败时原文件不被截断）
 * - 渲染端传入的 `sourceDir` 一律过白名单（resolveSourceDir）：绝对路径 + 真实路径恰好等于
 *   `<userData>/booksources` 或 `<userData>/booksources_legacy`，否则 read / delete / save-json
 *   会退化成任意路径读/删/写
 * - 全部 channel 走 safeHandleWithMeta（valibot 入参校验）；仅 http-proxy 仍为裸 handle
 *   （入参是对象且字段全在 safeNetRequest 内再校验，见文件末尾）
 * - HTTP 代理走 `safeNetRequest`（含 isPrivateHost SSRF 防护）
 * - 历史 .js 链路的 list / list-streaming / toggle / save channel 已随 P4 删除；
 *   read / delete / save-draft 保留（legacy「查看原始 JS」/ 删除 / 草稿在用）
 */
import { IpcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import {
  atomicWrite,
  isPathWithin,
  realpathBestEffort,
  safeFileName,
  safeJsonFileName,
  scanJsonDir,
  validateBookSourceDocStructure,
} from './booksource-meta';
import { isCfChallenge } from './cf-guard';
import { safeNetRequest } from './safe-net';
import { cfFetchHtmlHidden } from './render-handler';
import {
  safeHandleWithMeta,
  BooksourceDeleteArgsSchema,
  BooksourceDeleteJsonArgsSchema,
  BooksourceHttpProxyArgsSchema,
  BooksourceListJsonArgsSchema,
  BooksourceReadArgsSchema,
  BooksourceSaveDraftArgsSchema,
  BooksourceSaveJsonArgsSchema,
  BooksourceToggleJsonArgsSchema,
} from './schema';
import { TRUSTED_SENDER_OPTION } from './trust';

const PRIMARY_DIR = 'booksources';
const DRAFTS_DIR = 'booksources_drafts';
/** legacy 目录（与 booksource-migrate.ts 的 LEGACY_DIR 同名，渲染端经 legacy-list 回传） */
const LEGACY_DIR = 'booksources_legacy';
/** 渲染端可传入的 sourceDir 白名单：只有这两个目录本身（不含其子目录） */
const ALLOWED_SOURCE_DIRS = [PRIMARY_DIR, LEGACY_DIR];
const HTTP_TIMEOUT_MS = 15000;

function primaryDir(userData: string): string {
  return path.join(userData, PRIMARY_DIR);
}

function draftsDir(userData: string): string {
  return path.join(userData, DRAFTS_DIR);
}

/**
 * sourceDir 白名单：必须是绝对路径，且真实路径**恰好等于** `<userData>/booksources` 或
 * `<userData>/booksources_legacy`（两目录本身，不含子目录），且该白名单目录自身仍位于
 * userData 真实路径之下。
 *
 * 合法来源只有两处 —— 主目录（pom:booksource-list-json 回传）与 legacy 目录
 * （pom:booksource-legacy-list 回传）。渲染端传入的任何其它路径一律拒绝：否则
 * read / delete / save-json 会退化成「任意路径读 / 删 / 写」提权原语
 * （渲染进程一旦被注入脚本即全盘可控；userData 内的 `Local Storage`、`Cookies` 等
 * 也在同一棵子树下，仅判「在 userData 内」不够）。
 *
 * 判定走 realpath 而非字符串前缀：userData 内若存在指向外部的符号链接，
 * 前缀比较会被绕过。目录尚未创建时由 realpathBestEffort 逐级回退（写入场景需要）。
 * 任一侧解析不出真实路径 → fail-closed 拒绝。
 *
 * 不做大小写宽松比较：两个合法生产者都用同一份常量 `path.join(userData, '<name>')`
 * 构造路径，两侧 realpath 的字符串必然一致；放宽反而会在大小写敏感卷上放行
 * `BOOKSOURCES` 这类**不同**目录。`booksources_drafts` 不在白名单内 —— 草稿只经
 * `pom:booksource-save-draft`（无 sourceDir 入参）写入，渲染端从不把它当 sourceDir 传回。
 *
 * 残余（本地攻击者面）：两次 realpath 之间存在 TOCTOU；`<userData>/booksources` 本身被换成
 * 指向外部的符号链接时，`isPathWithin(userData, allowed)` 会拒绝（下面的第二道判定）。
 */
export function resolveSourceDir(userData: string, sourceDir: string): string | null {
  if (!path.isAbsolute(sourceDir)) return null;
  const real = realpathBestEffort(sourceDir);
  if (!real) return null;
  for (const name of ALLOWED_SOURCE_DIRS) {
    const allowed = realpathBestEffort(path.join(userData, name));
    if (!allowed) continue;
    if (real !== allowed) continue;
    // 第二道判定：白名单目录自身不能是指向 userData 之外的符号链接
    if (!isPathWithin(userData, allowed)) continue;
    return sourceDir;
  }
  return null;
}

/** 解析书源文件绝对路径；sourceDir 必须过白名单（见 resolveSourceDir） */
export function resolvePath(
  userData: string,
  fileName: string,
  sourceDir: string | null | undefined,
): string | null {
  const safe = safeFileName(fileName);
  if (!safe) return null;
  if (sourceDir) {
    const dir = resolveSourceDir(userData, sourceDir);
    return dir ? path.join(dir, safe) : null;
  }
  return path.join(primaryDir(userData), safe);
}

/** 同 resolvePath，但 fileName 必须 `.json` 结尾（JSON 书源链路专用） */
export function resolveJsonPath(
  userData: string,
  fileName: string,
  sourceDir: string | null | undefined,
): string | null {
  const safe = safeJsonFileName(fileName);
  if (!safe) return null;
  if (sourceDir) {
    const dir = resolveSourceDir(userData, sourceDir);
    return dir ? path.join(dir, safe) : null;
  }
  return path.join(primaryDir(userData), safe);
}

/** 解析目录：sourceDir 必须过白名单；主目录自动创建 */
export function resolveDir(userData: string, sourceDir: string | null | undefined): string | null {
  if (sourceDir) return resolveSourceDir(userData, sourceDir);
  const dir = primaryDir(userData);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** resolve* 返回 null 时给出准确原因（fileName 非法 vs sourceDir 越界），便于排查 */
function rejectReason(
  userData: string,
  fileName: string,
  sourceDir: string | null | undefined,
  jsonOnly: boolean,
): string {
  const nameOk = jsonOnly ? safeJsonFileName(fileName) : safeFileName(fileName);
  if (!nameOk) return jsonOnly ? '非法 fileName（必须 .json 结尾）' : '非法 fileName';
  if (sourceDir && !resolveSourceDir(userData, sourceDir)) {
    return 'sourceDir 非法（必须是 <userData>/booksources 或 <userData>/booksources_legacy）';
  }
  return '非法 fileName 或 sourceDir';
}

/**
 * 读文件前的最后一道校验：文件本身可能是指向 userData 外的符号链接
 * （`booksources/evil.json` → `/etc/passwd`），按真实路径再判一次。
 * 写 / 删不需要：atomicWrite 走 tmp + rename 覆盖的是链接本身，unlink 删的也是链接。
 */
function assertReadableWithinUserData(userData: string, p: string): void {
  if (!isPathWithin(userData, p)) {
    throw new Error('非法路径（符号链接指向 userData 之外）');
  }
}

function readFileOrFail(p: string): string {
  if (!fs.existsSync(p)) {
    throw new Error(`文件不存在: ${p}`);
  }
  return fs.readFileSync(p, 'utf-8');
}

export function registerBookSourceHandler(
  ipcMain: IpcMain,
  userData: string,
  migrationDone: Promise<void> = Promise.resolve(),
): void {
  fs.mkdirSync(primaryDir(userData), { recursive: true });
  fs.mkdirSync(draftsDir(userData), { recursive: true });

  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-read',
    'BooksourceReadArgs',
    BooksourceReadArgsSchema,
    (_e, [fileName, sourceDir]) => {
      const p = resolvePath(userData, fileName, sourceDir);
      if (!p) throw new Error(rejectReason(userData, fileName, sourceDir, false));
      assertReadableWithinUserData(userData, p);
      return readFileOrFail(p);
    },
    TRUSTED_SENDER_OPTION,
  );

  /* ── JSON 书源（BookSourceDoc）channel（方案 §3.4） ────────────────────────
   * read 复用 pom:booksource-read（fileName 通用，.json 天然可用；落点受 sourceDir 白名单约束）；
   * 草稿复用 pom:booksource-save-draft（固定写 booksources_drafts/），均不新增。 */

  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-list-json',
    'BooksourceListJsonArgs',
    BooksourceListJsonArgsSchema,
    async () => {
      // 等启动迁移结束：否则可能读到未迁移的旧列表（.js 尚未转成 .json）
      await migrationDone;
      return scanJsonDir(primaryDir(userData));
    },
    TRUSTED_SENDER_OPTION,
  );

  // 保存 JSON 书源：入参过 valibot（探针）+ 结构校验（必填存在性），内容 JSON.stringify(doc, null, 2)
  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-save-json',
    'BooksourceSaveJsonArgs',
    BooksourceSaveJsonArgsSchema,
    (_e, [fileName, doc, sourceDir]) => {
      const dir = resolveDir(userData, sourceDir);
      if (!dir) {
        throw new Error(
          'sourceDir 非法（必须是 <userData>/booksources 或 <userData>/booksources_legacy）',
        );
      }
      const safe = safeJsonFileName(fileName);
      if (!safe) throw new Error('非法 fileName（必须 .json 结尾）');
      const reason = validateBookSourceDocStructure(doc);
      if (reason) throw new Error(`书源文档结构非法: ${reason}`);
      fs.mkdirSync(dir, { recursive: true });
      atomicWrite(path.join(dir, safe), JSON.stringify(doc, null, 2));
    },
    TRUSTED_SENDER_OPTION,
  );

  // 启停：读 → 改文档内 enabled 字段 → atomicWrite 回写（JSON 源不再用 marker 文件）
  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-toggle-json',
    'BooksourceToggleJsonArgs',
    BooksourceToggleJsonArgsSchema,
    (_e, [fileName, enabled, sourceDir]) => {
      const p = resolveJsonPath(userData, fileName, sourceDir);
      if (!p) throw new Error(rejectReason(userData, fileName, sourceDir, true));
      assertReadableWithinUserData(userData, p);
      const doc = JSON.parse(readFileOrFail(p)) as Record<string, unknown>;
      doc.enabled = enabled;
      atomicWrite(p, JSON.stringify(doc, null, 2));
    },
    TRUSTED_SENDER_OPTION,
  );

  // 删除：只删 .json 本体（JSON 源没有 marker，无 marker 清理）
  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-delete-json',
    'BooksourceDeleteJsonArgs',
    BooksourceDeleteJsonArgsSchema,
    (_e, [fileName, sourceDir]) => {
      const p = resolveJsonPath(userData, fileName, sourceDir);
      if (!p) throw new Error(rejectReason(userData, fileName, sourceDir, true));
      if (fs.existsSync(p)) fs.unlinkSync(p);
    },
    TRUSTED_SENDER_OPTION,
  );

  // legacy 删除（booksources_legacy/ 里的旧 .js）：marker 清理保留 —— legacy 目录里
  // .enabled/.disabled marker 仍是 enabled 状态来源（booksource-migrate.ts markerOverride）
  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-delete',
    'BooksourceDeleteArgs',
    BooksourceDeleteArgsSchema,
    (_e, [fileName, sourceDir]) => {
      const p = resolvePath(userData, fileName, sourceDir);
      if (!p) throw new Error(rejectReason(userData, fileName, sourceDir, false));
      if (fs.existsSync(p)) fs.unlinkSync(p);
      for (const suffix of ['.enabled', '.disabled']) {
        const m = p + suffix;
        if (fs.existsSync(m)) fs.unlinkSync(m);
      }
    },
    TRUSTED_SENDER_OPTION,
  );

  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-save-draft',
    'BooksourceSaveDraftArgs',
    BooksourceSaveDraftArgsSchema,
    (_e, [fileName, content]) => {
      const safe = safeFileName(fileName);
      if (!safe) throw new Error('非法 fileName');
      const dir = draftsDir(userData);
      fs.mkdirSync(dir, { recursive: true });
      atomicWrite(path.join(dir, safe), content);
    },
    TRUSTED_SENDER_OPTION,
  );

  // 书源 HTTP 代理（JSON 规则引擎 legado.http 同款通道走这里）
  safeHandleWithMeta(
    ipcMain,
    'pom:booksource-http-proxy',
    'BooksourceHttpProxyArgsSchema',
    BooksourceHttpProxyArgsSchema,
    async (_e, [request]) => {
      const doRequest = () =>
        safeNetRequest(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body ?? null,
          timeoutMs: HTTP_TIMEOUT_MS,
          accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        });
      let result = await doRequest();
      let challenged = isCfChallenge(result.status, result.headers, result.body.slice(0, 4096));
      // Tier 1：CF 挑战 → 隐藏窗口真实加载 + 提取 HTML（仅对 GET 类页面有意义；
      // POST 表单/带 body 的接口跳过，自动让 Tier 2 弹窗引导）
      if (challenged && (!request.method || request.method === 'GET') && !request.body) {
        const html = await cfFetchHtmlHidden(request.url);
        if (html) {
          result = {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
            body: html,
            bytes: Buffer.from(html, 'utf8'),
          };
          challenged = false;
        }
      }
      // 仍是挑战（交互式 Turnstile）：标记 cfChallenge，由渲染端引导用户人工过盾（Tier 2）
      return {
        status: result.status,
        headers: result.headers,
        body: result.body,
        ...(challenged ? { cfChallenge: true } : {}),
      };
    },
    TRUSTED_SENDER_OPTION,
  );
}
