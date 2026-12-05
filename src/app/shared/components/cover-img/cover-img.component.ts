import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  signal,
  computed,
  inject,
  type OnChanges,
  type OnDestroy,
} from '@angular/core';

import { CoverService } from '../../../core/cover/cover.service';

/**
 * CoverImg — 统一封面渲染组件（实施计划 T-009 + spec FR-3.6）
 *
 * URL 协议识别：
 * - local://     → window.electronAPI.convertFileSrc 转 pom-local://
 * - file://      → 同上（旧数据存量引用；http origin 页面无法直接加载 file://）
 * - http(s)://   → CoverService.resolve（IPC 下载 + 本地缓存 + fallback data:）
 * - data:        → 直传（inline SVG / base64）
 * - 其他（asset:// / 相对路径） → 直传，<img> 自处理
 *
 * 加载态：CSS skeleton；失败：首字 + 纯色
 */

interface ElectronAPI {
  convertFileSrc?(filePath: string): string;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-cover-img',
  imports: [],
  template: `
    <div
      class="cover-img"
      [style.background-color]="fallbackColor"
      [style.aspect-ratio]="aspectRatio"
      [attr.aria-label]="title || '封面'"
    >
      @if (loading()) {
        <div class="skeleton"></div>
      } @else if (displaySrc()) {
        <img [src]="displaySrc()" [alt]="title" (error)="onError()" loading="lazy" />
      } @else {
        <span class="fallback-text">{{ firstChar }}</span>
      }
    </div>
  `,
  styles: [
    `
      .cover-img {
        width: 100%;
        overflow: hidden;
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 4px;
      }
      .cover-img img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .skeleton {
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.12);
        animation: cover-pulse 1.5s ease-in-out infinite;
      }
      .fallback-text {
        font-size: 2.5rem;
        color: #fff;
        font-weight: bold;
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
      }
      @keyframes cover-pulse {
        0%,
        100% {
          opacity: 0.12;
        }
        50% {
          opacity: 0.32;
        }
      }
    `,
  ],
})
export class CoverImgComponent implements OnChanges, OnDestroy {
  @Input() src: string | undefined | null = '';
  @Input() title = '';
  @Input() fallbackColor = '#177ddc';
  @Input() aspectRatio = '3 / 4';

  private readonly cover = inject(CoverService);
  private readonly host = inject(ElementRef<HTMLElement>);

  /**
   * P1 视口驱动解析：书架一次渲染全部卡片，远程封面逐个 `CoverService.resolve()`
   * （IPC 下载 + 磁盘缓存）会在首屏瞬间打满并发闸门。改为进入视口（含 200px 预取余量）
   * 才解析；未进入视口的卡片停留在 skeleton，不发起任何远程请求。
   * 本地封面（data: / file:// / local://）不走 IPC，保持立即解析。
   */
  private observer: IntersectionObserver | null = null;
  /** 已进入过视口（或环境无 IntersectionObserver → 直接视为可见） */
  private inViewport = false;
  /** 有等待视口的远程解析任务 */
  private deferred = false;
  /** 解析代币：src 每次变化 +1，过期请求的回写一律丢弃（外部审查 R2） */
  private resolveSeq = 0;

  /** 异步解析后的最终 src（local:// / file:// → pom-local:// 或 http(s) → localRef） */
  resolvedSrc = signal<string | null>(null);
  loading = signal(false);
  failed = signal(false);

  /** 实际给 <img> 的 src：失败 → null，否则 resolvedSrc 或原 src */
  displaySrc = computed(() => {
    if (this.failed()) return null;
    return this.resolvedSrc() ?? this.src ?? null;
  });

  get firstChar(): string {
    const t = (this.title || '').trim();
    return t.charAt(0) || '?';
  }

  ngOnChanges(): void {
    // src 变化时重置并重新解析
    this.failed.set(false);
    this.resolvedSrc.set(null);
    this.deferred = false;
    this.loading.set(false);
    this.resolveSeq++; // 使上一次尚未完成的解析失效
    if (this.needsRemoteResolve()) {
      if (this.inViewport) {
        void this.resolveIfNeeded();
      } else {
        // 视口外：停在 skeleton（不给 <img> 远程 URL，避免绕过缓存直连），等 IO 回调
        this.loading.set(true);
        this.deferred = true;
        this.ensureObserver();
      }
      return;
    }
    void this.resolveIfNeeded();
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  /** 是否走「远程封面 IPC 解析」这条重路径（与 resolveIfNeeded 的分支口径一致） */
  private needsRemoteResolve(): boolean {
    const src = (this.src ?? '').trim();
    if (!src.startsWith('http://') && !src.startsWith('https://')) return false;
    return !src.startsWith('http://localhost') && !src.startsWith('https://localhost');
  }

  /** 建立一次性 IntersectionObserver：进入视口即断开并触发被推迟的解析 */
  private ensureObserver(): void {
    if (this.inViewport || this.observer) return;
    if (typeof IntersectionObserver !== 'function') {
      // 无 IO 的环境（老 WebView / 部分测试环境）→ 退化为立即解析
      this.inViewport = true;
      if (this.deferred) {
        this.deferred = false;
        void this.resolveIfNeeded();
      }
      return;
    }
    this.observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        this.inViewport = true;
        this.observer?.disconnect();
        this.observer = null;
        if (this.deferred) {
          this.deferred = false;
          // signal 写入即触发 zoneless 变更检测，无需 NgZone.run
          void this.resolveIfNeeded();
        }
      },
      { rootMargin: '200px' },
    );
    this.observer.observe(this.host.nativeElement);
  }

  private async resolveIfNeeded(): Promise<void> {
    const src = (this.src ?? '').trim();
    if (!src) return;

    // data: / http://localhost → 直传，不走 IPC
    if (
      src.startsWith('data:') ||
      src.startsWith('http://localhost') ||
      src.startsWith('https://localhost')
    ) {
      this.resolvedSrc.set(null);
      return;
    }

    // file://（旧数据存量引用）→ convertFileSrc 转 pom-local://
    // （http origin 的 HMR 页面无法加载 file:// 子资源，必须走自定义 scheme）
    if (src.startsWith('file://')) {
      const api = window.electronAPI;
      if (api?.convertFileSrc) {
        this.resolvedSrc.set(api.convertFileSrc(src.slice('file://'.length)));
      }
      return;
    }

    // local:// → electron convertFileSrc
    if (src.startsWith('local://')) {
      this.applyLocalRef(src);
      return;
    }

    // http(s):// → CoverService（IPC 下载 + 缓存 + fallback）
    if (src.startsWith('http://') || src.startsWith('https://')) {
      const seq = this.resolveSeq;
      this.loading.set(true);
      try {
        const localRef = await this.cover.resolve(src);
        // src 在等待期间已被换掉 → 旧结果不得回写（否则旧封面覆盖新封面）
        if (seq !== this.resolveSeq) return;
        if (localRef.startsWith('data:')) {
          // IPC 不可用或失败 → fallback 已是 data:，不再加载 <img>
          this.failed.set(true);
        } else {
          // localRef = "local://..." —— 必须再走 convertFileSrc 转 pom-local://，<img> 才能加载
          this.applyLocalRef(localRef);
        }
      } catch {
        if (seq === this.resolveSeq) this.failed.set(true);
      } finally {
        if (seq === this.resolveSeq) this.loading.set(false);
      }
      return;
    }

    // 其他（asset:// / 相对路径）→ 直传
    this.resolvedSrc.set(null);
  }

  onError(): void {
    this.failed.set(true);
    this.resolvedSrc.set(null);
  }

  /**
   * CoverService / IPC 返回的引用 → <img src> 可加载的字符串。
   * - "local://..." → window.electronAPI.convertFileSrc() 转 pom-local://
   * - 其他原样透传（asset:// / 相对路径等）
   * 无 electronAPI（ng serve 模式）→ 标记 failed 返回 false
   */
  private applyLocalRef(localRef: string): boolean {
    if (!localRef.startsWith('local://')) {
      this.resolvedSrc.set(localRef);
      return true;
    }
    const api = window.electronAPI;
    if (!api?.convertFileSrc) {
      this.failed.set(true);
      return false;
    }
    const abs = localRef.replace(/^local:\/\//, '');
    this.resolvedSrc.set(api.convertFileSrc(abs));
    return true;
  }
}
