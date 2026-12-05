/**
 * IPC runtime schema 验证 + safeHandle 工厂（EVO-4 试点）
 *
 * 引入 valibot 为 IPC channel 入参提供 runtime schema 验证。
 * fetch-handler.ts 作为首个试点（最复杂、schema 收益最大）；
 * 其他 handler 暂保留原写法，后续按风险评估逐步铺开。
 *
 * 设计原则：
 * - 入参验证：safeHandle 入参在 handler 前 parse；失败抛 IpcValidationError
 * - 出参：handler 返回值原样转发；schema 仅入参验证（避免过度约束）
 * - 错误包络：handler 抛错统一包络为 Error 对象（含 cause）
 * - 性能：valibot tree-shakable；单 schema 编译产物 < 1KB；不影响 handler 性能
 *
 * 注：项目不升 Angular 19 / 不引 zod；valibot 95% 小于 zod（tree-shakable schema fragments）
 */
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import * as v from 'valibot';
import { DB_OPS } from '../db/db-ops';

/** 通用包络错误（main → renderer 走 error.message） */
export class IpcValidationError extends Error {
  constructor(
    public readonly channel: string,
    public readonly issues: ReadonlyArray<v.GenericIssue>,
  ) {
    const detail = issues
      .map((i) => `${i.path?.map((p) => String(p.key)).join('.') ?? '?'}: ${i.message}`)
      .join('; ');
    super(`[${channel}] invalid args: ${detail}`);
    this.name = 'IpcValidationError';
  }
}

/** 调用方来源守卫：只接受 `trustedSender()` 返回的那个 webContents 发起的调用。 */
export interface SafeHandleOptions {
  /**
   * 动态取「可信发送方」（主窗口 webContents）。返回 null = 窗口已销毁 → 拒绝。
   * 必须每次调用现取（不能用缓存的 id）：主窗口重建后 webContents 会换。
   */
  trustedSender?: () => WebContents | null;
}

/**
 * 注册一个 ipc handler：自动验证入参，按 schema parse 后传给业务 handler。
 *
 * @param ipcMain - Electron IpcMain 实例
 * @param channel - IPC channel 名（如 'pom:fetch-html'）
 * @param schema - valibot schema（v.tuple(...) 或 v.object(...)，输入 args 直接 parse）
 * @param handler - 业务 handler；args 是 schema parse 后的对象/数组
 * @param options - 可选；`trustedSender` 收紧调用方来源（见 SafeHandleOptions）
 *
 * 入参形态：渲染进程 `ipcRenderer.invoke(channel, a, b, c)` → 主进程 handler 收到
 * `(event, a, b, c)` 三个独立参数（Electron spread）。我们这里通过 rest 收集
 * 为 array 后整体 parse —— 这样 v.tuple schema 才能正确识别位置参数。
 * （旧实现直接 `(event, args: unknown)` 只取第一个参数，触发"Expected Array"
 *  验证失败 —— 见 commit 747d808 后续 e2e 复现。）
 */
export function safeHandle<TInput, TOutput>(
  ipcMain: IpcMain,
  channel: string,
  schema: v.GenericSchema<unknown, TInput>,
  handler: (event: IpcMainInvokeEvent, input: TInput) => Promise<TOutput> | TOutput,
  options: SafeHandleOptions = {},
): void {
  ipcMain.handle(channel, async (event, ...rest: unknown[]) => {
    if (options.trustedSender) {
      const trusted = options.trustedSender();
      // 身份用对象相等（不是 id）：Electron 对同一 webContents 恒返回同一实例，
      // 而 id 在窗口销毁后可能被新 webContents 复用。
      if (!trusted || event.sender !== trusted) {
        throw new Error(`[${channel}] untrusted sender`);
      }
      // 主窗口内的 iframe 与主 frame 共享同一个 webContents（sender 相同），
      // 但 preload 只该被主 frame 用来驱动这些通道 —— 子 frame 一律拒绝。
      // 缺 senderFrame 一律按不可信处理（fail-closed）：Electron 运行时的
      // IpcMainInvokeEvent 恒带该属性，只有测试 stub 会缺，spec 侧必须显式补齐。
      if (event.senderFrame !== event.sender.mainFrame) {
        throw new Error(`[${channel}] untrusted sender frame`);
      }
    }
    const args = rest;
    const parsed = v.safeParse(schema, args);
    if (!parsed.success) {
      throw new IpcValidationError(channel, parsed.issues);
    }
    return await handler(event, parsed.output as TInput);
  });
}

/** schema 元信息：当前已注册的 IPC channel 入参 schema（用于 debug） */
export const registeredSchemas = new Map<string, string>();

export function safeHandleWithMeta<TInput, TOutput>(
  ipcMain: IpcMain,
  channel: string,
  schemaName: string,
  schema: v.GenericSchema<unknown, TInput>,
  handler: (event: IpcMainInvokeEvent, input: TInput) => Promise<TOutput> | TOutput,
  options: SafeHandleOptions = {},
): void {
  registeredSchemas.set(channel, schemaName);
  safeHandle(ipcMain, channel, schema, handler, options);
}

/* ── fetch-handler.ts 试点 schemas ─────────────────────────────── */

/**
 * pom:fetch-html args tuple: (url: string, mode?: 'auto'|'utf-8'|'gbk')
 * 用 v.tuple 保持与原位置参数调用方 ipcRenderer.invoke('pom:fetch-html', url, mode) 兼容
 */
export const FetchHtmlArgsSchema = v.tuple([
  v.pipe(v.string(), v.minLength(1, 'url must be non-empty')),
  v.optional(v.picklist(['auto', 'utf-8', 'gbk']), 'auto'),
]);
export type FetchHtmlArgs = v.InferOutput<typeof FetchHtmlArgsSchema>;

/**
 * pom:get-fetch-ua args: void（不接受任何参数）
 *
 * ⚠️ schema 收到的是 **args 数组**（safeHandle 用 ...rest 收集），零参调用即 `[]`，
 * 不是 null/undefined。早期写成 `v.nullish(v.null(), null)` 会让每次调用都抛
 * IpcValidationError（"Expected null but received Array"）。
 * 用 strictTuple（而非 tuple）表达"恰好零参"：valibot 的空 tuple 不校验长度，
 * 多带参数照样放行；strictTuple 才会把多余参数拒掉。
 */
export const GetFetchUaArgsSchema = v.strictTuple([]);
export type GetFetchUaArgs = v.InferOutput<typeof GetFetchUaArgsSchema>;

/** pom:set-fetch-ua args tuple: (ua: string | null) */
export const SetFetchUaArgsSchema = v.tuple([v.nullish(v.string(), null)]);
export type SetFetchUaArgs = v.InferOutput<typeof SetFetchUaArgsSchema>;

/** pom:set-webview-encoding args tuple: (webviewId: string, mode: EncodingMode) */
export const SetWebviewEncodingArgsSchema = v.tuple([
  v.pipe(
    v.string(),
    v.minLength(1, 'webviewId must be non-empty'),
    // security: defense-in-depth — Electron partition name sanitizes internally,
    // but regex prevents typos/edge cases from reaching session.fromPartition
    v.regex(/^[a-zA-Z0-9_-]+$/, 'webviewId must be alphanumeric, dash, or underscore'),
  ),
  v.picklist(['auto', 'utf-8', 'gbk']),
]);
export type SetWebviewEncodingArgs = v.InferOutput<typeof SetWebviewEncodingArgsSchema>;

/* ── booksource-handler.ts JSON 书源 schemas（方案 §3.4，P2） ────────────── */

/**
 * doc 最小结构探针：只钉 format/schemaVersion 标记，其余字段 loose 放行。
 * 完整 valibot 校验在渲染端 `core/models/book-source-doc.model.ts` 的
 * BookSourceDocSchema（electron tsconfig exclude ../src，跨边界不可达）；
 * 主进程侧的必填存在性检查由 booksource-meta.ts 的
 * validateBookSourceDocStructure 承担（R5 先松后紧）。
 */
export const BookSourceDocProbeSchema = v.looseObject({
  format: v.literal('pomreader.booksource'),
  schemaVersion: v.literal(1),
});
export type BookSourceDocProbe = v.InferOutput<typeof BookSourceDocProbeSchema>;

/** .json 书源文件名（后缀约束在 IPC 边界再钉一层；handler 内还有 safeJsonFileName） */
const JsonFileNameSchema = v.pipe(
  v.string(),
  v.minLength(1, 'fileName must be non-empty'),
  v.regex(/\.json$/i, 'fileName must end with .json'),
);

/** .js 书源文件名（legacy 转换尝试；handler 内还有 safeFileName） */
const JsFileNameSchema = v.pipe(
  v.string(),
  v.minLength(1, 'fileName must be non-empty'),
  v.regex(/\.js$/i, 'fileName must end with .js'),
);

/** sourceDir 可选；preload 侧传 `sourceDir ?? null`，故用 nullish 对齐现有风格。
 *  ⚠️ 这里只钉类型：绝对路径 + 「恰好等于 booksources / booksources_legacy」两目录白名单
 *  由 handler 内 resolveSourceDir 判。 */
const OptionalSourceDirSchema = v.nullish(v.string(), null);

/** 通用 fileName（read / delete / save-draft）：非空 + 长度上限。
 *  路径分隔符 / `..` / 控制字符仍由 handler 内 safeFileName 权威校验（保持单一真相源）。 */
const FileNameSchema = v.pipe(
  v.string(),
  v.minLength(1, 'fileName must be non-empty'),
  v.maxLength(255, 'fileName must be at most 255 chars'),
);

/** pom:booksource-list-json args: void（strictTuple 拒多余参数，见 GetFetchUaArgsSchema 注释） */
export const BooksourceListJsonArgsSchema = v.strictTuple([]);
export type BooksourceListJsonArgs = v.InferOutput<typeof BooksourceListJsonArgsSchema>;

/** pom:booksource-save-json args tuple: (fileName, doc, sourceDir?) */
export const BooksourceSaveJsonArgsSchema = v.tuple([
  JsonFileNameSchema,
  BookSourceDocProbeSchema,
  OptionalSourceDirSchema,
]);
export type BooksourceSaveJsonArgs = v.InferOutput<typeof BooksourceSaveJsonArgsSchema>;

/** pom:booksource-toggle-json args tuple: (fileName, enabled, sourceDir?) */
export const BooksourceToggleJsonArgsSchema = v.tuple([
  JsonFileNameSchema,
  v.boolean(),
  OptionalSourceDirSchema,
]);
export type BooksourceToggleJsonArgs = v.InferOutput<typeof BooksourceToggleJsonArgsSchema>;

/** pom:booksource-delete-json args tuple: (fileName, sourceDir?) */
export const BooksourceDeleteJsonArgsSchema = v.tuple([
  JsonFileNameSchema,
  OptionalSourceDirSchema,
]);
export type BooksourceDeleteJsonArgs = v.InferOutput<typeof BooksourceDeleteJsonArgsSchema>;

/* ── booksource-handler.ts 通用 channel（原裸 ipcMain.handle，2026-12-04 迁 safeHandle） ── */

/** pom:booksource-read args tuple: (fileName, sourceDir?) */
export const BooksourceReadArgsSchema = v.tuple([FileNameSchema, OptionalSourceDirSchema]);
export type BooksourceReadArgs = v.InferOutput<typeof BooksourceReadArgsSchema>;

/** pom:booksource-delete args tuple: (fileName, sourceDir?) */
export const BooksourceDeleteArgsSchema = v.tuple([FileNameSchema, OptionalSourceDirSchema]);
export type BooksourceDeleteArgs = v.InferOutput<typeof BooksourceDeleteArgsSchema>;

/** pom:booksource-save-draft args tuple: (fileName, content) */
export const BooksourceSaveDraftArgsSchema = v.tuple([FileNameSchema, v.string()]);
export type BooksourceSaveDraftArgs = v.InferOutput<typeof BooksourceSaveDraftArgsSchema>;

/* ── booksource-bundle-handler.ts（书源导入/导出 bundle，设计 §5，Phase 1） ── */

/** pom:booksource-bundle-export args tuple: (fileNames: string[]) */
export const BooksourceBundleExportArgsSchema = v.tuple([v.array(JsonFileNameSchema)]);
export type BooksourceBundleExportArgs = v.InferOutput<typeof BooksourceBundleExportArgsSchema>;

/** pom:booksource-bundle-open args: void（strictTuple 拒多余参数，见 GetFetchUaArgsSchema 注释） */
export const BooksourceBundleOpenArgsSchema = v.strictTuple([]);
export type BooksourceBundleOpenArgs = v.InferOutput<typeof BooksourceBundleOpenArgsSchema>;

/**
 * pom:booksource-bundle-apply args tuple: (decisions: {fileName, content}[])
 * content 的 JSON 结构校验在 handler 写前全量预校验做（§8 取舍 1），schema 只钉形状
 */
export const BooksourceBundleApplyArgsSchema = v.tuple([
  v.array(v.looseObject({ fileName: JsonFileNameSchema, content: v.string() })),
]);
export type BooksourceBundleApplyArgs = v.InferOutput<typeof BooksourceBundleApplyArgsSchema>;

/* ── booksource-subscription.ts（书源订阅自动更新，设计 §6，Phase 2） ── */

/** pom:booksource-sub-list args: void（strictTuple 拒多余参数，见 GetFetchUaArgsSchema 注释） */
export const BooksourceSubListArgsSchema = v.strictTuple([]);
export type BooksourceSubListArgs = v.InferOutput<typeof BooksourceSubListArgsSchema>;

/**
 * pom:booksource-sub-save args tuple: (item: SubscriptionItem)
 * id 缺省/空串 = 新增（主进程生成随机 id）；url 仅钉非空，协议与 SSRF 校验在
 * safeNetRequest 拉取时做（与设计 §7 订阅 URL 边界一致）
 */
export const BooksourceSubSaveArgsSchema = v.tuple([
  v.looseObject({
    id: v.optional(v.string()),
    name: v.pipe(v.string(), v.minLength(1, 'name must be non-empty')),
    url: v.pipe(v.string(), v.minLength(1, 'url must be non-empty')),
    enabled: v.boolean(),
    intervalHours: v.pipe(v.number(), v.minValue(1, 'intervalHours must be >= 1')),
    lastCheckedAt: v.nullish(v.number()),
    lastError: v.nullish(v.string()),
  }),
]);
export type BooksourceSubSaveArgs = v.InferOutput<typeof BooksourceSubSaveArgsSchema>;

/** pom:booksource-sub-delete args tuple: (id: string) */
export const BooksourceSubDeleteArgsSchema = v.tuple([
  v.pipe(v.string(), v.minLength(1, 'id must be non-empty')),
]);
export type BooksourceSubDeleteArgs = v.InferOutput<typeof BooksourceSubDeleteArgsSchema>;

/** pom:booksource-sub-check args tuple: (id: string) */
export const BooksourceSubCheckArgsSchema = v.tuple([
  v.pipe(v.string(), v.minLength(1, 'id must be non-empty')),
]);
export type BooksourceSubCheckArgs = v.InferOutput<typeof BooksourceSubCheckArgsSchema>;

/** pom:booksource-legacy-convert-try args tuple: (fileName.js)（strictTuple 拒多余参数） */
export const BooksourceLegacyConvertTryArgsSchema = v.strictTuple([JsFileNameSchema]);
export type BooksourceLegacyConvertTryArgs = v.InferOutput<
  typeof BooksourceLegacyConvertTryArgsSchema
>;

/* ── db-window.ts（书库 DB 代理，2026-12-05 安全收口） ────────────────────── */

/** 单次 db 操作的数组规模上限（bulkDocs 文档数 / allDocs keys 数） */
const DB_MAX_DOCS = 50_000;

/**
 * pom:db-request args tuple: (op, args)
 * - op 钉死 4 个 PouchDB 方法（清单来自 `../db/db-ops`，与隐藏窗口执行白名单同一份真相源）
 *   —— `destroy` 已从渲染端与 db-renderer 白名单两侧移除（它销毁整个数据库，而渲染端零生产调用方）
 * - args 最多 2 项（现网调用只有 0~1 项）
 * - bulkDocs 的文档数组与 allDocs 的 options.keys 各自限长，防单条 IPC 撑爆内存
 *   （注：Electron 在 handler 之前已完成结构化克隆，这里的上限只能约束后续处理，
 *    无法回收已发生的克隆开销 —— 字节级上限同理，故不再叠加一层全量序列化）
 */
export const DbRequestArgsSchema = v.pipe(
  v.tuple([
    v.picklist(DB_OPS),
    v.pipe(v.array(v.unknown()), v.maxLength(2, 'args must have at most 2 entries')),
  ]),
  // ⚠️ check 收到的是 **[op, args 数组]**（tuple 的输出），首个业务参数要再取 args[0]。
  // 曾误写成 ([op, first]) 直接把 args 数组当首参：数组自带 Array.prototype.keys 函数，
  // 导致所有 allDocs 调用被误拒、bulkDocs 的 50k 上限永不生效 —— 由 test:ipc 真进程冒烟抓获。
  v.check(([op, args]) => {
    const first = args[0];
    if (op === 'bulkDocs') return Array.isArray(first) && first.length <= DB_MAX_DOCS;
    if (op === 'allDocs' && first !== null && typeof first === 'object') {
      const keys = (first as { keys?: unknown }).keys;
      if (keys === undefined) return true;
      return Array.isArray(keys) && keys.length <= DB_MAX_DOCS;
    }
    return true;
  }, `db payload invalid or exceeds ${DB_MAX_DOCS} entries`),
);
export type DbRequestArgs = v.InferOutput<typeof DbRequestArgsSchema>;

/* ── 裸 handle 通道收口（2026-12-05）：以下通道此前是 ipcMain.handle 裸注册 ────── */

/** 通用 URL：非空 + 长度上限（正常 URL 远小于 4096） */
const UrlSchema = v.pipe(
  v.string(),
  v.minLength(1, 'url must be non-empty'),
  v.maxLength(4096, 'url must be at most 4096 chars'),
);

/** 请求头：≤64 项，键值各 ≤8192 字符（正常 header 远小于此） */
const HeadersSchema = v.pipe(
  v.record(
    v.pipe(v.string(), v.maxLength(8192, 'header name too long')),
    v.pipe(v.string(), v.maxLength(8192, 'header value too long')),
  ),
  v.check((rec) => Object.keys(rec).length <= 64, 'at most 64 headers'),
);

/** HTTP 方法：先大小写归一再校验（Legado 规则里 method 大小写不统一，现状由 safeNetRequest 兜底） */
const HttpMethodSchema = v.pipe(
  v.string(),
  v.maxLength(16, 'method must be at most 16 chars'),
  v.transform((m) => m.toUpperCase()),
  v.picklist(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']),
);

/** pom:fetch-rendered args tuple: (url) */
export const FetchRenderedArgsSchema = v.tuple([UrlSchema]);
export type FetchRenderedArgs = v.InferOutput<typeof FetchRenderedArgsSchema>;

/** pom:cf-pass-manual args tuple: (url) */
export const CfPassManualArgsSchema = v.tuple([UrlSchema]);
export type CfPassManualArgs = v.InferOutput<typeof CfPassManualArgsSchema>;

/**
 * pom:cover-resolve-cache args tuple: (request)
 * url 上限 4M 字符：既有 2MB data: URL 检查（handler 内）仍是权威，
 * 这里只挡「远超 data: 规模」的字符串（2MB base64 ≈ 2.7M 字符）。
 */
export const CoverResolveCacheArgsSchema = v.tuple([
  v.looseObject({
    url: v.pipe(v.string(), v.minLength(1, 'url must be non-empty'), v.maxLength(4_000_000)),
    referer: v.optional(v.pipe(v.string(), v.maxLength(4096))),
    headers: v.optional(HeadersSchema),
  }),
]);
export type CoverResolveCacheArgs = v.InferOutput<typeof CoverResolveCacheArgsSchema>;

/** pom:cover-cache-size / pom:cover-cache-clear args: void（strictTuple 拒多余参数） */
export const CoverCacheSizeArgsSchema = v.strictTuple([]);
export const CoverCacheClearArgsSchema = v.strictTuple([]);

/** pom:booksource-http-proxy args tuple: (request)；body 上限对齐响应侧 8MB */
export const BooksourceHttpProxyArgsSchema = v.tuple([
  v.looseObject({
    url: UrlSchema,
    method: v.optional(HttpMethodSchema),
    headers: v.optional(HeadersSchema),
    body: v.nullish(v.pipe(v.string(), v.maxLength(8 * 1024 * 1024))),
  }),
]);
export type BooksourceHttpProxyArgs = v.InferOutput<typeof BooksourceHttpProxyArgsSchema>;

/** pom:auto-import-from-url args tuple: (url) */
export const AutoImportFromUrlArgsSchema = v.tuple([UrlSchema]);
export type AutoImportFromUrlArgs = v.InferOutput<typeof AutoImportFromUrlArgsSchema>;

/** pom:auto-import-read-text args tuple: (txtName)；落盘文件名由 sanitizeFileName 产出，远小于 255 */
export const AutoImportReadTextArgsSchema = v.tuple([
  v.pipe(v.string(), v.minLength(1, 'txtName must be non-empty'), v.maxLength(255)),
]);
export type AutoImportReadTextArgs = v.InferOutput<typeof AutoImportReadTextArgsSchema>;
