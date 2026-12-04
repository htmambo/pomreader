import { Injectable } from '@angular/core';
import { type CoverRequest } from './cover.types';

/**
 * 封面解析 + 缓存服务（实施计划 T-008 + spec FR-3；2026-12-04 并发收敛）
 *
 * 设计要点：
 * - 命中缓存直返 `localRef`（不发起网络请求）
 * - 失败 fallback 纯色 SVG `data:` URL（避免 UI 卡住）
 * - **全局并发闸门**：同时最多 BATCH_CONCURRENCY 个 IPC。此前每个 `<app-cover-img>`
 *   各自调 `resolve()` —— 书架 N 本书 = N 个并发 IPC + N 个并行下载，主进程每个 URL
 *   还要最多 8 次 `existsSync` 找缓存扩展名；`resolveAll` 虽有 6 并发但生产代码零调用。
 * - **同 URL 去重**：并发 / 重复解析共享同一个 in-flight Promise
 * - **已解析结果内存缓存（LRU）**：重渲染、弹窗再次展示同封面不再走 IPC；
 *   fallback（data:）不入缓存（避免一次网络抖动被永久记住）；`clear()` 时一并清空
 * - IPC 不可用（浏览器降级模式）返回 0 / 走 fallback
 *
 * Window.pomAPI 类型声明统一在 page-fetcher.service.ts
 */

const BATCH_CONCURRENCY = 6; // spec FR-3.7
const RETRY_BACKOFF_MS = 500; // 重试退避
const MAX_RETRY = 1; // 总尝试次数 = 1（首次）+ 1 = 2 次
/** 已解析结果缓存上限（LRU）；与书架规模同阶，500 足够 */
const RESOLVED_CACHE_MAX = 500;

@Injectable({ providedIn: 'root' })
export class CoverService {
  /** 进行中的解析：同 URL 并发调用共享同一个 Promise */
  private readonly inflight = new Map<string, Promise<string>>();
  /** 已解析结果（LRU；Map 迭代序 = 插入序，末尾最新） */
  private readonly resolved = new Map<string, string>();
  /** 当前在途 IPC 数 + 等待队列（全局闸门） */
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  /**
   * 解析单个封面 URL：命中缓存直返，未命中走 IPC 下载
   * 返回 renderer 可直接赋给 `<img src>` 的字符串（localRef / data: URL）
   */
  async resolve(req: CoverRequest | string): Promise<string> {
    const request: CoverRequest = typeof req === 'string' ? { url: req } : req;
    const url = request.url;
    // IPC 不可用：直接 fallback（浏览器模式不阻塞 UI）
    if (!window.pomAPI?.coverResolveCache) {
      return this.fallbackDataUrl(url);
    }

    const hit = this.takeResolved(url);
    if (hit) return hit;

    const pending = this.inflight.get(url);
    if (pending) return pending;

    // 去重键只用 url：同一本书的封面请求 referer/headers 恒定，忽略它们可让
    // 「书架卡片 + 弹窗 + 批量」共享同一次 IPC
    const task = this.runLimited(() => this.resolveViaIpc(request))
      .then((ref) => {
        if (!ref.startsWith('data:')) this.rememberResolved(url, ref);
        return ref;
      })
      .finally(() => {
        this.inflight.delete(url);
      });
    this.inflight.set(url, task);
    return task;
  }

  /** 单次 IPC 解析；失败 → fallback（不抛，调用方无需 try） */
  private async resolveViaIpc(request: CoverRequest): Promise<string> {
    try {
      const resolve = window.pomAPI?.coverResolveCache;
      if (!resolve) return this.fallbackDataUrl(request.url);
      const result = await resolve(request);
      return result.localRef;
    } catch (e) {
      // 解析失败 → fallback 纯色 SVG
      console.warn(`[cover] 解析失败: ${request.url}`, e);
      return this.fallbackDataUrl(request.url);
    }
  }

  /** 全局并发闸门：在途数达上限时排队，每完成一个放行一个 */
  private async runLimited<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= BATCH_CONCURRENCY) {
      await new Promise<void>((release) => this.waiting.push(release));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** 取已解析结果并续期（移到 LRU 末尾） */
  private takeResolved(url: string): string | undefined {
    const hit = this.resolved.get(url);
    if (hit === undefined) return undefined;
    this.resolved.delete(url);
    this.resolved.set(url, hit);
    return hit;
  }

  /** 记已解析结果并执行 LRU 淘汰 */
  private rememberResolved(url: string, ref: string): void {
    this.resolved.delete(url);
    this.resolved.set(url, ref);
    while (this.resolved.size > RESOLVED_CACHE_MAX) {
      const oldest = this.resolved.keys().next().value;
      if (oldest === undefined) break;
      this.resolved.delete(oldest);
    }
  }

  /**
   * 批量解析：6 并发 + 1 次重试（spec FR-3.7）
   * 失败的 URL 不入 Map，调用方按 missing 处理
   *
   * 注：并发上限现在由 resolve() 内的全局闸门统一保证（resolveAll 的分批只是额外的
   * 顺序约束），且 resolve() 不抛错（失败已转 fallback），故重试分支实际不会命中。
   */
  async resolveAll(urls: string[]): Promise<Map<string, string>> {
    const results = new Map<string, string>();
    if (urls.length === 0) return results;

    const chunks: string[][] = [];
    for (let i = 0; i < urls.length; i += BATCH_CONCURRENCY) {
      chunks.push(urls.slice(i, i + BATCH_CONCURRENCY));
    }

    for (const batch of chunks) {
      const settled = await Promise.allSettled(
        batch.map(async (url) => {
          for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
            try {
              const localRef = await this.resolve(url);
              return [url, localRef] as const;
            } catch (e) {
              if (attempt >= MAX_RETRY) throw e;
              // 退避后重试
              await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS * (attempt + 1)));
            }
          }
          // TS 类型守卫：循环保证返回或抛出
          throw new Error('unreachable');
        }),
      );
      for (const r of settled) {
        if (r.status === 'fulfilled') results.set(r.value[0], r.value[1]);
      }
    }
    return results;
  }

  /** 缓存总字节数；IPC 不可用返回 0 */
  async size(): Promise<number> {
    if (!window.pomAPI?.coverCacheSize) return 0;
    try {
      return await window.pomAPI.coverCacheSize();
    } catch (e) {
      console.warn('[cover] 缓存 size 查询失败', e);
      return 0;
    }
  }

  /** 一键清理：返回释放字节数；IPC 不可用返回 0 */
  async clear(): Promise<number> {
    if (!window.pomAPI?.coverCacheClear) return 0;
    try {
      const freed = await window.pomAPI.coverCacheClear();
      // 磁盘缓存已清 → 内存里已解析的 localRef 全部失效
      this.resolved.clear();
      return freed;
    } catch (e) {
      console.warn('[cover] 缓存清理失败', e);
      return 0;
    }
  }

  /**
   * 失败 fallback：用 URL hash 派生 hue，生成纯色 SVG data: URL
   * 同一 URL 总生成相同颜色（避免重渲染抖动）
   */
  private fallbackDataUrl(url: string): string {
    const hash = Array.from(url).reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0);
    const hue = Math.abs(hash) % 360;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 140">` +
      `<rect width="100" height="140" fill="hsl(${hue},40%,40%)"/>` +
      `<text x="50" y="75" font-size="14" fill="#fff" text-anchor="middle" font-family="sans-serif">Cover</text>` +
      `</svg>`;
    return 'data:image/svg+xml;base64,' + btoa(svg);
  }
}
