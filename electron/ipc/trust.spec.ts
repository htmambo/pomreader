import { describe, it, expect, afterEach } from 'vitest';
import { safeHandle, FetchHtmlArgsSchema } from './schema';
import { setTrustedMainWindow, trustedSender, TRUSTED_SENDER_OPTION } from './trust';

/**
 * trust.spec — IPC 调用方守卫（trusted sender）的契约
 *
 * 覆盖：
 * - fail-closed：getter 未登记 / 返回 null / 窗口已销毁 / 读 webContents 抛错 → 一律 null
 * - safeHandle 守卫：非可信 sender 拒绝、子 frame 拒绝、主 frame 放行、mock 缺 senderFrame 时放行
 */

type Handler = (event: unknown, ...rest: unknown[]) => unknown;

function makeIpcMainMock(): {
  handle: (channel: string, fn: Handler) => void;
  invoke: (channel: string, event: unknown, ...args: unknown[]) => Promise<unknown>;
} {
  const handlers = new Map<string, Handler>();
  return {
    handle: (channel, fn) => handlers.set(channel, fn),
    invoke: (channel, event, ...args) => Promise.resolve(handlers.get(channel)!(event, ...args)),
  };
}

const MAIN_FRAME = { id: 'main-frame' };
const SENDER = { id: 1, mainFrame: MAIN_FRAME };
const OTHER_SENDER = { id: 2, mainFrame: MAIN_FRAME };

/** 每个用例结束后恢复成「正常主窗口」，避免模块级状态串味 */
afterEach(() => {
  setTrustedMainWindow(() => ({ webContents: SENDER }) as never);
});

describe('trustedSender（fail-closed）', () => {
  it('getter 返回 null（主窗口已关闭）→ null', () => {
    setTrustedMainWindow(() => null);
    expect(trustedSender()).toBeNull();
  });

  it('窗口已销毁（isDestroyed）→ null，不抛错', () => {
    setTrustedMainWindow(() => ({ isDestroyed: () => true, webContents: SENDER }) as never);
    expect(trustedSender()).toBeNull();
  });

  it('读取 webContents 抛错（Object has been destroyed）→ null，不向上抛', () => {
    setTrustedMainWindow(
      () =>
        ({
          isDestroyed: () => false,
          get webContents(): unknown {
            throw new Error('Object has been destroyed');
          },
        }) as never,
    );
    expect(trustedSender()).toBeNull();
  });

  it('正常窗口返回其 webContents（同一实例）', () => {
    setTrustedMainWindow(() => ({ webContents: SENDER }) as never);
    expect(trustedSender()).toBe(SENDER);
  });

  it('TRUSTED_SENDER_OPTION 已冻结且只含 trustedSender', () => {
    expect(Object.isFrozen(TRUSTED_SENDER_OPTION)).toBe(true);
    expect(Object.keys(TRUSTED_SENDER_OPTION)).toEqual(['trustedSender']);
  });
});

describe('safeHandle + TRUSTED_SENDER_OPTION', () => {
  const ipc = makeIpcMainMock();
  setTrustedMainWindow(() => ({ webContents: SENDER }) as never);
  safeHandle(
    ipc as never,
    'test:guard',
    FetchHtmlArgsSchema,
    async () => 'ok',
    TRUSTED_SENDER_OPTION,
  );

  it('非可信 sender 应被拒（handler 不执行）', async () => {
    await expect(
      ipc.invoke('test:guard', { sender: OTHER_SENDER }, 'https://example.com/'),
    ).rejects.toThrow(/untrusted sender/);
  });

  it('可信 sender 的主 frame 应放行', async () => {
    await expect(
      ipc.invoke('test:guard', { sender: SENDER, senderFrame: MAIN_FRAME }, 'https://example.com/'),
    ).resolves.toBe('ok');
  });

  it('可信 sender 的子 frame 应被拒（iframe 与主 frame 共享 webContents）', async () => {
    await expect(
      ipc.invoke(
        'test:guard',
        { sender: SENDER, senderFrame: { id: 'sub-frame' } },
        'https://example.com/',
      ),
    ).rejects.toThrow(/untrusted sender frame/);
  });

  it('事件缺 senderFrame 应被拒（fail-closed：iframe 防御不允许静默失效）', async () => {
    await expect(
      ipc.invoke('test:guard', { sender: SENDER }, 'https://example.com/'),
    ).rejects.toThrow(/untrusted sender frame/);
  });

  it('getter 返回 null 时一律拒绝（主窗口关闭后的在途调用）', async () => {
    setTrustedMainWindow(() => null);
    await expect(
      ipc.invoke('test:guard', { sender: SENDER, senderFrame: MAIN_FRAME }, 'https://example.com/'),
    ).rejects.toThrow(/untrusted sender/);
  });
});
