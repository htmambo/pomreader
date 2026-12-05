/**
 * CoverImgComponent — P1 视口驱动解析
 *
 * 覆盖：
 * - 远程封面在视口外不发起 CoverService.resolve（停留 skeleton）
 * - IntersectionObserver 回调进入视口后才解析，且 observer 断开
 * - 无 IntersectionObserver 的环境退化为立即解析
 * - 本地封面（data:）不建 observer、立即处理
 * - ngOnDestroy 断开 observer
 *
 * 仓库没有组件渲染测试设施（zoneless + test-setup 仅引 @angular/compiler），
 * 因此用 `TestBed.runInInjectionContext` 直接实例化组件类，手动喂 Input + ngOnChanges。
 */
import 'zone.js';
import { ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserDynamicTestingModule,
  platformBrowserDynamicTesting,
} from '@angular/platform-browser-dynamic/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoverImgComponent } from './cover-img.component';
import { CoverService } from '../../../core/cover/cover.service';

type IoCallback = (entries: { isIntersecting: boolean }[]) => void;

describe('CoverImgComponent（P1 视口驱动）', () => {
  let component: CoverImgComponent;
  let resolve: ReturnType<typeof vi.fn>;
  let ioInstances: { callback: IoCallback; options: unknown; disconnected: boolean }[];
  let originalIo: unknown;

  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserDynamicTestingModule, platformBrowserDynamicTesting());
  });

  beforeEach(() => {
    TestBed.resetTestingModule();
    resolve = vi.fn(async () => 'local:///tmp/cover.jpg');
    ioInstances = [];
    originalIo = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;

    class FakeIo {
      disconnected = false;
      constructor(
        public callback: IoCallback,
        public options: unknown,
      ) {
        ioInstances.push(this);
      }
      observe(): void {}
      disconnect(): void {
        this.disconnected = true;
      }
    }
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIo;

    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      convertFileSrc: (p: string) => `pom-local://${encodeURIComponent(p)}`,
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: CoverService, useValue: { resolve } },
        { provide: ElementRef, useValue: { nativeElement: document.createElement('div') } },
      ],
    });
    component = TestBed.runInInjectionContext(() => new CoverImgComponent());
  });

  afterEach(() => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = originalIo;
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('远程封面在视口外不解析（skeleton），进入视口后才 resolve 并断开 observer', async () => {
    component.src = 'https://example.com/cover.jpg';
    component.ngOnChanges();

    expect(resolve).not.toHaveBeenCalled();
    expect(component.loading()).toBe(true);
    expect(ioInstances).toHaveLength(1);
    expect(ioInstances[0].options).toEqual({ rootMargin: '200px' });

    // 未相交的回调不触发解析
    ioInstances[0].callback([{ isIntersecting: false }]);
    expect(resolve).not.toHaveBeenCalled();

    ioInstances[0].callback([{ isIntersecting: true }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith('https://example.com/cover.jpg');
    expect(ioInstances[0].disconnected).toBe(true);
  });

  it('无 IntersectionObserver 时退化为立即解析', () => {
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    component.src = 'https://example.com/cover.jpg';
    component.ngOnChanges();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(ioInstances).toHaveLength(0);
  });

  it('本地封面（data:）不建 observer、不触发远程解析', () => {
    component.src = 'data:image/svg+xml;base64,AAAA';
    component.ngOnChanges();
    expect(resolve).not.toHaveBeenCalled();
    expect(ioInstances).toHaveLength(0);
    expect(component.loading()).toBe(false);
  });

  it('src 变为本地封面时取消未执行的远程等待', () => {
    component.src = 'https://example.com/cover.jpg';
    component.ngOnChanges();
    expect(component.loading()).toBe(true);

    component.src = 'data:image/svg+xml;base64,AAAA';
    component.ngOnChanges();
    expect(component.loading()).toBe(false);
    // 之后即使进入视口也不应再解析旧的远程 src
    ioInstances[0].callback([{ isIntersecting: true }]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('换 src 后旧请求的回写被丢弃（代币守卫，审查 R2）', async () => {
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    let resolveFirst!: (v: string) => void;
    resolve.mockImplementation((url: string) =>
      url.includes('first')
        ? new Promise<string>((r) => {
            resolveFirst = r;
          })
        : Promise.resolve('local:///tmp/second.jpg'),
    );

    component.src = 'https://example.com/first.jpg';
    component.ngOnChanges();
    component.src = 'https://example.com/second.jpg';
    component.ngOnChanges();
    await Promise.resolve();
    await Promise.resolve();
    expect(component.resolvedSrc()).toContain('second');

    // 第一个请求晚到：不得覆盖第二个结果，也不得改动 loading/failed
    resolveFirst('local:///tmp/first.jpg');
    await Promise.resolve();
    await Promise.resolve();
    expect(component.resolvedSrc()).toContain('second');
    expect(component.resolvedSrc()).not.toContain('first');
    expect(component.failed()).toBe(false);
    expect(component.loading()).toBe(false);
  });

  it('ngOnDestroy 断开仍在等待的 observer', () => {
    component.src = 'https://example.com/cover.jpg';
    component.ngOnChanges();
    expect(ioInstances).toHaveLength(1);
    component.ngOnDestroy();
    expect(ioInstances[0].disconnected).toBe(true);
  });
});
