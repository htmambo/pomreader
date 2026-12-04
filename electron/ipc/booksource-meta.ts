/**
 * 书源元数据工具（纯函数 / 纯 IO，无 IPC 依赖）
 *
 * - scanJsonDir: 遍历 `.json` 书源（BookSourceDoc），enabled 取文档内字段（方案 §3.4）
 * - safeFileName / safeJsonFileName / atomicWrite: 跨 handler 复用的工具
 *   （⚠️ 本文件不能整体删：electron/window-state.ts 依赖 atomicWrite）
 * - 历史 .js 链路的 parseHeaderMeta 已迁入 booksource-migrate.ts（迁移/legacy 独占），
 *   scanDir（.js 扫描）已随 P4 删除
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

/** fileName 校验：拒绝 `/` `\` `..` 空串 + 控制字符（FR-1.5） */
export function safeFileName(input: string): string | null {
  if (!input || input.includes('/') || input.includes('\\') || input.includes('..')) {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(input)) return null;
  return input;
}

/**
 * .json 书源专用 fileName 校验：safeFileName + `.json` 后缀约束。
 * ⚠️ 后缀约束不写进 safeFileName —— .js 链路 P4 前仍在用它（方案 §3.4）。
 */
export function safeJsonFileName(input: string): string | null {
  const safe = safeFileName(input);
  if (!safe || !/\.json$/i.test(safe)) return null;
  return safe;
}

/**
 * best-effort realpath：目标不存在时逐级向上找已存在的祖先，realpath 后拼回剩余段。
 *
 * 目录尚未创建（写入场景）时 realpathSync 直接抛错，但此时仍要拦住
 * 「祖先目录是指向外部的符号链接」这种逃逸，所以不能简单退化为字符串比较。
 * 一路向上到根仍不存在时返回 null。
 */
export function realpathBestEffort(target: string): string | null {
  const abs = path.resolve(target);
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync(cur);
      return rest.length === 0 ? real : path.join(real, ...[...rest].reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null; // 已到根仍不存在
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * target 是否位于 root 子树内（含 root 本身）。
 *
 * 两侧都走 realpath：root 内的符号链接指向外部时，纯字符串前缀比较会被绕过
 * （与 electron/main.ts 的 pom-local scheme 同一套口径）。
 * 任一侧无法解析出真实路径时按「不在内部」处理（fail-closed）。
 */
export function isPathWithin(root: string, target: string): boolean {
  const realRoot = realpathBestEffort(root);
  const realTarget = realpathBestEffort(target);
  if (!realRoot || !realTarget) return false;
  return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
}

/**
 * 原子写：写 `.tmp` 后 rename；写入失败时原文件不被截断（FR-1.5）
 * Round 5 hardening（简化）：
 * - 随机 tmp 后缀防并发覆盖
 * - tmp 与 target 同目录 → fs.renameSync 是原子（同文件系统）
 * - 失败路径 finally 清理残留 tmp（成功路径 rename 后 tmp 已移走）
 * - EPERM/EBUSY 直接抛错（v1 不做重试）
 * ⚠️ 已删除 EXDEV 分支：tmp 与 target 同目录不可能触发 EXDEV（跨卷错误），旧代码为死代码
 */
export function atomicWrite(target: string, content: string): void {
  const tmp = `${target}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 不存在 */
    }
    fs.writeFileSync(tmp, content, 'utf-8');
    fs.renameSync(tmp, target);
  } catch (err) {
    // 失败时清理残留 tmp（成功路径 tmp 已被 rename 移走，无残留）
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* noop */
    }
    throw err;
  }
}

/** 本地书源条目（diff 的 local 侧；与 booksource-bundle.ts 的 BundleSourceEntry 结构同构） */
export interface LocalSourceEntry {
  uuid: string;
  fileName: string;
  content: string;
}

/**
 * 读本地 booksources 目录现状（导入/订阅 diff 的 local 侧）。uuid 口径与 bundle 内核一致：
 * doc.uuid ?? 带扩展名 fileName；本地损坏文件 uuid 回退 fileName，仍参与 fileName 兜底匹配。
 */
export function readLocalSources(dir: string): LocalSourceEntry[] {
  if (!fs.existsSync(dir)) return [];
  const out: LocalSourceEntry[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.json') continue;
    let content: string;
    try {
      content = fs.readFileSync(path.join(dir, entry.name), 'utf-8');
    } catch {
      continue;
    }
    let uuid = entry.name;
    try {
      const doc = JSON.parse(content) as Record<string, unknown>;
      if (typeof doc.uuid === 'string' && doc.uuid) uuid = doc.uuid;
    } catch {
      /* 本地损坏 JSON：uuid 回退 fileName */
    }
    out.push({ uuid, fileName: entry.name, content });
  }
  return out;
}

/* ── JSON 书源（BookSourceDoc）扫描（方案 §3.4，P2 新增） ────────────────── */

const SOURCE_TYPES = new Set(['novel', 'comic', 'video', 'music', 'webpage']);

/** SourceRules 7 个必填字段（F3；渲染端 BookSourceDocSchema 同款清单） */
const REQUIRED_RULE_KEYS = [
  'siteName',
  'searchPath',
  'searchItemPattern',
  'bookTitlePattern',
  'bookAuthorPattern',
  'chapterItemPattern',
  'contentPattern',
] as const;

/**
 * BookSourceDoc 最小结构校验（主进程侧探针），返回 null = 通过，否则返回原因摘要。
 *
 * 决策记录（方案 §3.4 / R5 先松后紧）：完整 valibot 校验在渲染端
 * `src/app/core/models/book-source-doc.model.ts` 的 `BookSourceDocSchema`。
 * 主进程曾试选项①（tsconfig.electron.json 精准 include 该模型文件），但
 * `rootDir: "."` + `exclude: ["../src"]` 下 include 一个 ../src 文件触发 TS6059
 * （file not under rootDir），需连带改 rootDir/exclude/输出布局，远超 3 行 →
 * 退为选项②：主进程只做「结构探针 + 必填存在性检查」，完整校验留给渲染端。
 */
export function validateBookSourceDocStructure(doc: Record<string, unknown>): string | null {
  if (doc.schemaVersion !== 1) return 'schemaVersion 须为 1';
  if (typeof doc.uuid !== 'string' || !doc.uuid) return 'uuid 必填';
  if (typeof doc.name !== 'string' || !doc.name) return 'name 必填';
  if (typeof doc.homepage !== 'string' || !doc.homepage) return 'homepage 必填';
  if (!Array.isArray(doc.urls) || doc.urls.some((u) => typeof u !== 'string')) {
    return 'urls 须为字符串数组';
  }
  if (typeof doc.enabled !== 'boolean') return 'enabled 须为 boolean';
  if (typeof doc.sourceType !== 'string' || !SOURCE_TYPES.has(doc.sourceType)) {
    return 'sourceType 须为 novel/comic/video/music/webpage';
  }
  if (doc.tags !== undefined && !Array.isArray(doc.tags)) return 'tags 须为数组';
  if (doc.requireUrls !== undefined && !Array.isArray(doc.requireUrls)) {
    return 'requireUrls 须为数组';
  }
  if (doc.minDelayMs !== undefined && typeof doc.minDelayMs !== 'number') {
    return 'minDelayMs 须为 number';
  }
  if (doc.headers !== undefined && (typeof doc.headers !== 'object' || doc.headers === null)) {
    return 'headers 须为对象';
  }
  const rules = doc.rules;
  if (typeof rules !== 'object' || rules === null) return 'rules 必填';
  for (const key of REQUIRED_RULE_KEYS) {
    const value = (rules as Record<string, unknown>)[key];
    if (typeof value !== 'string' || !value) return `rules.${key} 必填`;
  }
  return null;
}

/** 非 null 字符串取值 */
function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** 字符串数组取值（逐项过滤非字符串） */
function strArr(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((i): i is string => typeof i === 'string') : [];
}

/**
 * 由 BookSourceDoc 生成 BookSourceMeta 同构对象（字段与历史 parseHeaderMeta 输出对齐）。
 * rulesInvalid 非空时条目仍返回（列表页红标用，方案 §3.4），enabled 按文档值或 false。
 */
function jsonDocToMeta(
  doc: Record<string, unknown>,
  fileName: string,
  sourceDir: string,
  fileSize: number,
  modifiedAt: number,
  rulesInvalid?: string,
): Record<string, unknown> {
  // ⚠️ 两条回退方向相反（方案 §3.1/§4.2 硬约束）:
  // uuid 缺省回退**带扩展名**的文件名（`foo.json`，uuid 一致性是 D6 硬验收前提）；
  // name 缺省回退**剥掉** `.json` 的文件名。两者不可互相佐证。
  const uuid = strOrNull(doc.uuid) ?? fileName;
  const name = strOrNull(doc.name) ?? fileName.replace(/\.json$/i, '');
  const urls = strArr(doc.urls);
  return {
    sourceKey: uuid,
    uuid,
    fileName,
    name,
    url: urls[0] || strOrNull(doc.homepage) || '',
    urls,
    author: strOrNull(doc.author),
    logo: strOrNull(doc.logo),
    description: strOrNull(doc.description),
    enabled: typeof doc.enabled === 'boolean' ? doc.enabled : false,
    fileSize,
    modifiedAt,
    sourceDir,
    sourceType:
      typeof doc.sourceType === 'string' && SOURCE_TYPES.has(doc.sourceType)
        ? doc.sourceType
        : 'novel',
    version: strOrNull(doc.sourceVersion) ?? '',
    updateUrl: strOrNull(doc.updateUrl),
    tags: strArr(doc.tags),
    minDelayMs:
      typeof doc.minDelayMs === 'number' && Number.isFinite(doc.minDelayMs) && doc.minDelayMs >= 0
        ? doc.minDelayMs
        : 0,
    requireUrls: strArr(doc.requireUrls),
    ...(rulesInvalid ? { rulesInvalid } : {}),
  };
}

/**
 * scanJsonDir 的解析结果缓存：目录 → (fileName → 缓存项)。
 *
 * 动机：scanJsonDir 对每个 `.json` 做**全文** readFileSync + JSON.parse + 结构校验，
 * 全程同步阻塞 Electron 主线程；而渲染端有 5 处独立调用它（registry bootstrap /
 * 列表页 / 调试页 / 测试页 / Legado 导入），每次都把全部书源重解析一遍。
 *
 * 失效策略：缓存键含 `mtimeMs + size` —— 书源文件一被编辑或重写，mtime 必然变化，
 * 下次扫描即重新解析（不会出现「改完书源列表不更新」）。文件被删除则从缓存中移除。
 *
 * 缓存对象一律 `Object.freeze` —— 同一 meta 会被多次返回给不同调用方，
 * 必须保证调用方无法就地改写污染缓存。
 */
interface CachedScanEntry {
  mtimeMs: number;
  size: number;
  /** null = 非书源 JSON（format 探针不命中），扫描时跳过 */
  meta: Record<string, unknown> | null;
}

const scanCache = new Map<string, Map<string, CachedScanEntry>>();

/**
 * 扫描目录中的 `.json` 书源（BookSourceDoc），返回 BookSourceMeta[]（按 fileName 排序）。
 *
 * - enabled 直接取文档内 `enabled` 字段（JSON 源不用 `.enabled/.disabled` marker）
 * - 非书源 JSON 跳过：用 `format === 'pomreader.booksource'` 探针
 *   （与渲染端模型 isBookSourceDocLike 同款逻辑；迁移报告等文件虽不放这目录，防御仍要，R14）
 * - JSON.parse 失败 / 结构校验失败 / 必填规则为空 → 条目仍返回，置 rulesInvalid 原因摘要
 * - 未变更的文件复用缓存解析结果（mtimeMs + size 比对），避免重复全文解析
 */
export function scanJsonDir(dir: string): Record<string, unknown>[] {
  if (!fs.existsSync(dir)) {
    scanCache.delete(dir);
    return [];
  }
  const out: Record<string, unknown>[] = [];
  const prev = scanCache.get(dir);
  const next = new Map<string, CachedScanEntry>();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (path.extname(entry.name).toLowerCase() !== '.json') continue;
    const full = path.join(dir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    // 未变更 → 复用缓存（跳过 readFileSync + JSON.parse + 结构校验）
    const hit = prev?.get(entry.name);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      if (hit.meta) out.push(hit.meta);
      next.set(entry.name, hit);
      continue;
    }
    const content = fs.readFileSync(full, 'utf-8');
    let doc: unknown;
    try {
      doc = JSON.parse(content);
    } catch (err) {
      const meta = jsonDocToMeta(
        {},
        entry.name,
        dir,
        stat.size,
        stat.mtimeMs,
        `JSON 解析失败: ${(err as Error).message}`,
      );
      out.push(meta);
      next.set(entry.name, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        meta: Object.freeze(meta),
      });
      continue;
    }
    if (
      typeof doc !== 'object' ||
      doc === null ||
      (doc as { format?: unknown }).format !== 'pomreader.booksource'
    ) {
      // 非书源 JSON（探针不命中）不进列表；记入缓存避免每次扫描都重读全文
      next.set(entry.name, { mtimeMs: stat.mtimeMs, size: stat.size, meta: null });
      continue;
    }
    const d = doc as Record<string, unknown>;
    // 先套用 uuid/name 回退再校验：uuid/name 缺省不算 invalid（回退规则见 jsonDocToMeta）
    const normalized: Record<string, unknown> = {
      ...d,
      uuid: strOrNull(d.uuid) ?? entry.name,
      name: strOrNull(d.name) ?? entry.name.replace(/\.json$/i, ''),
    };
    const reason = validateBookSourceDocStructure(normalized);
    const meta = jsonDocToMeta(d, entry.name, dir, stat.size, stat.mtimeMs, reason ?? undefined);
    out.push(meta);
    next.set(entry.name, { mtimeMs: stat.mtimeMs, size: stat.size, meta: Object.freeze(meta) });
  }
  scanCache.set(dir, next);
  out.sort((a, b) => String(a.fileName).localeCompare(String(b.fileName)));
  return out;
}
