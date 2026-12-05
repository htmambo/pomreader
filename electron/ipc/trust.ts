/**
 * 可信发送方登记（IPC 调用方来源守卫的单一真相源）。
 *
 * 为什么需要：应用里有多个 webContents —— 主窗口、webview guest、隐藏渲染窗口、CF 过盾窗口、
 * 以及持有 nodeIntegration 的隐藏 DB 窗口。preload 只注入主窗口（guest 的 preload 在
 * `will-attach-webview` 被剥离，隐藏窗口创建时不带 preload），所以理论上只有主窗口能调用
 * `pom:*` 通道。本模块把这条不变量从"靠约定"变成"运行时强校验"。
 *
 * 为什么用模块级登记而不是给每个 register* 加参数：
 * - 六个 register* 函数的签名与各自 spec 无需改动；
 * - **fail-closed**：忘记登记 getter 时 `trustedSender()` 返回 null，守卫拒绝全部调用
 *   （立刻暴露），而不是静默退化成"无守卫"。
 *
 * 必须动态取 webContents（不能用缓存的 id）：主窗口重建后 webContents 会换。
 */
import type { BrowserWindow, WebContents } from 'electron';

let mainWindowGetter: (() => BrowserWindow | null) | null = null;

/** 主进程在 whenReady 里登记一次（早于任何 handler 注册） */
export function setTrustedMainWindow(getter: () => BrowserWindow | null): void {
  mainWindowGetter = getter;
}

/**
 * 当前可信发送方；未登记 / 主窗口已销毁 / 读取 webContents 抛错 → null（守卫据此拒绝）。
 *
 * 销毁窗口的 `.webContents` 访问会抛 "Object has been destroyed"：主窗口在 `closed` 里置 null
 * 覆盖了绝大多数路径，但 `app.quit()` / 强制 destroy 与在途 IPC 之间仍有窗口期，
 * 这里统一 fail-closed 成 null，而不是把异常抛进守卫。
 */
export function trustedSender(): WebContents | null {
  const win = mainWindowGetter?.();
  if (!win) return null;
  try {
    // isDestroyed 在测试 stub 上可能不存在 → 只在是函数时调用
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return null;
    return win.webContents ?? null;
  } catch {
    return null;
  }
}

/** 直接作为 safeHandle / safeHandleWithMeta 的 options 传入（冻结，防被就地改写） */
export const TRUSTED_SENDER_OPTION = Object.freeze({ trustedSender });
