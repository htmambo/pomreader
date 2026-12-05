import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Mock electron BEFORE importing booksource-handler (handler uses electron, but
// resolvePath / resolveDir are pure path/fs helpers that don't depend on electron)
vi.mock('electron', () => ({
  app: {},
  IpcMain: class {},
}));

import {
  resolvePath,
  resolveDir,
  resolveJsonPath,
  resolveSourceDir,
  registerBookSourceHandler,
} from './booksource-handler';
import { setTrustedMainWindow } from './trust';

/** 可信发送方（IPC 调用方守卫）：mock 事件必须带匹配的 sender + 主 frame */
const MAIN_FRAME = { id: 'main-frame' };
const SENDER = { id: 1, mainFrame: MAIN_FRAME } as const;
const EVENT = { sender: SENDER, senderFrame: MAIN_FRAME };
setTrustedMainWindow(() => ({ webContents: SENDER }) as never);

/**
 * booksource-handler spec — IPC handler 内的 path/fs helper 导出测试
 *
 * 覆盖：
 * - resolvePath：safeFileName + sourceDir 校验 + 主目录 fallback
 * - resolveDir：sourceDir 绝对路径校验 + 主目录自动创建
 *
 * 覆盖 booksource-handler.ts:30-54 关键契约（FR-1.5 防路径穿越）
 */

describe('resolvePath', () => {
  let tmpUserData: any;

  beforeEach(() => {
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-path-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  });

  it('合法 fileName + 无 sourceDir 应返回 userData/booksources/<name>', () => {
    const p = resolvePath(tmpUserData, 'legado.js', null);
    expect(p).toBe(path.join(tmpUserData, 'booksources', 'legado.js'));
  });

  it('合法 fileName + undefined sourceDir 同上', () => {
    const p = resolvePath(tmpUserData, 'legado.js', undefined);
    expect(p).toBe(path.join(tmpUserData, 'booksources', 'legado.js'));
  });

  it('非法 fileName（../evil）应返回 null（FR-1.5）', () => {
    expect(resolvePath(tmpUserData, '../evil.js', null)).toBeNull();
  });

  it('非法 fileName（含 /）应返回 null', () => {
    expect(resolvePath(tmpUserData, 'foo/bar.js', null)).toBeNull();
  });

  it('非法 fileName（含 \\）应返回 null（Windows 路径分隔符）', () => {
    expect(resolvePath(tmpUserData, 'foo\\bar.js', null)).toBeNull();
  });

  it('空 fileName 应返回 null', () => {
    expect(resolvePath(tmpUserData, '', null)).toBeNull();
  });

  it('白名单目录 sourceDir（legacy）应使用 sourceDir + fileName', () => {
    const legacyDir = path.join(tmpUserData, 'booksources_legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    const p = resolvePath(tmpUserData, 'x.js', legacyDir);
    expect(p).toBe(path.join(legacyDir, 'x.js'));
  });

  it('userData 内但不在白名单的 sourceDir 应返回 null（防任意路径读）', () => {
    const customDir = path.join(tmpUserData, 'custom');
    fs.mkdirSync(customDir, { recursive: true });
    expect(resolvePath(tmpUserData, 'x.js', customDir)).toBeNull();
  });

  it('相对路径 sourceDir 应返回 null（防目录穿越）', () => {
    expect(resolvePath(tmpUserData, 'x.js', './relative')).toBeNull();
    expect(resolvePath(tmpUserData, 'x.js', 'relative/path')).toBeNull();
  });
});

describe('resolveDir', () => {
  let tmpUserData: any;

  beforeEach(() => {
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-dir-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  });

  it('无 sourceDir 应自动创建并返回 userData/booksources', () => {
    expect(fs.existsSync(path.join(tmpUserData, 'booksources'))).toBe(false);
    const d = resolveDir(tmpUserData, null);
    expect(d).toBe(path.join(tmpUserData, 'booksources'));
    expect(fs.existsSync(d!)).toBe(true);
  });

  it('重复调用 resolveDir 应幂等（mkdirSync recursive）', () => {
    const d1 = resolveDir(tmpUserData, null);
    const d2 = resolveDir(tmpUserData, null);
    expect(d1).toBe(d2);
    expect(fs.existsSync(d2!)).toBe(true);
  });

  it('白名单目录 sourceDir（legacy）应原样返回（不 mkdir）', () => {
    const legacyDir = path.join(tmpUserData, 'booksources_legacy');
    const d = resolveDir(tmpUserData, legacyDir);
    expect(d).toBe(legacyDir);
    expect(fs.existsSync(legacyDir)).toBe(false); // 未自动创建
  });

  it('userData 内但不在白名单的 sourceDir 应返回 null（防任意路径写）', () => {
    const customDir = path.join(tmpUserData, 'external');
    expect(resolveDir(tmpUserData, customDir)).toBeNull();
    expect(fs.existsSync(customDir)).toBe(false);
  });

  it('相对路径 sourceDir 应返回 null', () => {
    expect(resolveDir(tmpUserData, 'relative')).toBeNull();
    expect(resolveDir(tmpUserData, '../escape')).toBeNull();
  });
});

/* ── JSON 书源 channel（方案 §3.4，P2）：fake ipcMain 收集 handler 后逐个调 ── */

type HandlerFn = (event: unknown, ...args: unknown[]) => unknown;

function createFakeIpcMain(): { handlers: Map<string, HandlerFn> } & Record<'handle', unknown> {
  const handlers = new Map<string, HandlerFn>();
  return {
    handlers,
    handle(channel: string, fn: HandlerFn) {
      handlers.set(channel, fn);
    },
  };
}

function makeJsonDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'pomreader.booksource',
    schemaVersion: 1,
    uuid: 'uuid-rt',
    name: '回环源',
    homepage: 'https://example.com/',
    urls: ['https://example.com/'],
    enabled: true,
    sourceType: 'novel',
    tags: [],
    minDelayMs: 0,
    requireUrls: [],
    headers: {},
    rules: {
      siteName: '回环源',
      searchPath: '/search',
      searchItemPattern: '.item',
      bookTitlePattern: '.title',
      bookAuthorPattern: '.author',
      chapterItemPattern: '.chapter',
      contentPattern: '.content',
    },
    ...overrides,
  };
}

describe('resolveJsonPath（.json 后缀约束的路径解析）', () => {
  let tmpUserData: any;

  beforeEach(() => {
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-json-path-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  });

  it('合法 .json fileName 应返回 userData/booksources/<name>', () => {
    expect(resolveJsonPath(tmpUserData, 'foo.json', null)).toBe(
      path.join(tmpUserData, 'booksources', 'foo.json'),
    );
  });

  it('非 .json fileName 应返回 null', () => {
    expect(resolveJsonPath(tmpUserData, 'foo.js', null)).toBeNull();
  });

  it('路径穿越 / 控制字符应返回 null', () => {
    expect(resolveJsonPath(tmpUserData, '../evil.json', null)).toBeNull();
    expect(resolveJsonPath(tmpUserData, 'foo\n.json', null)).toBeNull();
  });

  it('相对 sourceDir 应返回 null；白名单 sourceDir 应拼接', () => {
    expect(resolveJsonPath(tmpUserData, 'x.json', 'relative')).toBeNull();
    const dir = path.join(tmpUserData, 'booksources_legacy');
    expect(resolveJsonPath(tmpUserData, 'x.json', dir)).toBe(path.join(dir, 'x.json'));
  });

  it('userData 内但不在白名单的 sourceDir 应返回 null', () => {
    const dir = path.join(tmpUserData, 'ext');
    fs.mkdirSync(dir, { recursive: true });
    expect(resolveJsonPath(tmpUserData, 'x.json', dir)).toBeNull();
  });
});

describe('JSON 书源 channel（save → list → toggle → delete round-trip）', () => {
  let tmpUserData: any;
  let handlers: Map<string, HandlerFn>;

  const call = (channel: string, ...args: unknown[]): Promise<unknown> =>
    Promise.resolve(handlers.get(channel)!(EVENT, ...args));

  beforeEach(() => {
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'booksource-json-ipc-test-'));
    const fake = createFakeIpcMain();
    registerBookSourceHandler(
      fake as unknown as Parameters<typeof registerBookSourceHandler>[0],
      tmpUserData,
    );
    handlers = fake.handlers;
  });

  afterEach(() => {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  });

  it('应注册 5 个 JSON channel + 保留的通用 channel（.js 专属 channel 已随 P4 删除）', () => {
    for (const ch of [
      'pom:booksource-list-json',
      'pom:booksource-save-json',
      'pom:booksource-toggle-json',
      'pom:booksource-delete-json',
      // 保留：legacy 读取/删除 + 草稿 + HTTP 代理
      'pom:booksource-read',
      'pom:booksource-delete',
      'pom:booksource-save-draft',
      'pom:booksource-http-proxy',
    ]) {
      expect(handlers.has(ch), ch).toBe(true);
    }
    // .js 专属 channel 不再注册（P4 删除）
    for (const ch of [
      'pom:booksource-list',
      'pom:booksource-list-streaming',
      'pom:booksource-save',
      'pom:booksource-toggle',
    ]) {
      expect(handlers.has(ch), ch).toBe(false);
    }
  });

  it('list-json 应等待启动迁移结束（migrationDone 未 resolve 前不返回）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'booksource-migration-gate-'));
    const fake = createFakeIpcMain();
    let release: () => void = () => undefined;
    const migrationDone = new Promise<void>((resolve) => {
      release = resolve;
    });
    registerBookSourceHandler(
      fake as unknown as Parameters<typeof registerBookSourceHandler>[0],
      dir,
      migrationDone,
    );
    try {
      fs.mkdirSync(path.join(dir, 'booksources'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'booksources', 'gated.json'),
        JSON.stringify(makeJsonDoc()),
        'utf-8',
      );

      let settled = false;
      const pending = Promise.resolve(fake.handlers.get('pom:booksource-list-json')!(EVENT)).then(
        (v) => {
          settled = true;
          return v;
        },
      );
      // 让出若干微任务：此时迁移未结束，handler 必须仍在等待
      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toBe(false);

      release();
      const list = (await pending) as Record<string, unknown>[];
      expect(settled).toBe(true);
      expect(list).toHaveLength(1);
      expect(list[0].uuid).toBe('uuid-rt');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('list-json 应等待启动迁移结束（migrationDone 未 resolve 前不返回）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'booksource-migration-gate-'));
    const fake = createFakeIpcMain();
    let release: () => void = () => undefined;
    const migrationDone = new Promise<void>((resolve) => {
      release = resolve;
    });
    registerBookSourceHandler(
      fake as unknown as Parameters<typeof registerBookSourceHandler>[0],
      dir,
      migrationDone,
    );
    try {
      fs.mkdirSync(path.join(dir, 'booksources'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'booksources', 'gated.json'),
        JSON.stringify(makeJsonDoc()),
        'utf-8',
      );

      let settled = false;
      const pending = Promise.resolve(fake.handlers.get('pom:booksource-list-json')!(EVENT)).then(
        (v) => {
          settled = true;
          return v;
        },
      );
      // 让出若干微任务：此时迁移未结束，handler 必须仍在等待
      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toBe(false);

      release();
      const list = (await pending) as Record<string, unknown>[];
      expect(settled).toBe(true);
      expect(list).toHaveLength(1);
      expect(list[0].uuid).toBe('uuid-rt');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('save-json → list-json → toggle-json → delete-json 全流程', async () => {
    await call('pom:booksource-save-json', 'rt.json', makeJsonDoc(), null);

    // 落盘内容是 JSON.stringify(doc, null, 2)
    const raw = fs.readFileSync(path.join(tmpUserData, 'booksources', 'rt.json'), 'utf-8');
    expect(raw).toBe(JSON.stringify(makeJsonDoc(), null, 2));

    let list = (await call('pom:booksource-list-json')) as Record<string, unknown>[];
    expect(list).toHaveLength(1);
    expect(list[0].uuid).toBe('uuid-rt');
    expect(list[0].enabled).toBe(true);

    // toggle 改写文档内 enabled（不写 marker）
    await call('pom:booksource-toggle-json', 'rt.json', false, null);
    const after = JSON.parse(
      fs.readFileSync(path.join(tmpUserData, 'booksources', 'rt.json'), 'utf-8'),
    );
    expect(after.enabled).toBe(false);
    expect(fs.existsSync(path.join(tmpUserData, 'booksources', 'rt.json.disabled'))).toBe(false);
    list = (await call('pom:booksource-list-json')) as Record<string, unknown>[];
    expect(list[0].enabled).toBe(false);

    // delete 只删 .json 本体，不清理 marker（JSON 源没有 marker；残留 marker 不被牵连）
    fs.writeFileSync(path.join(tmpUserData, 'booksources', 'rt.json.disabled'), '');
    await call('pom:booksource-delete-json', 'rt.json', null);
    expect(fs.existsSync(path.join(tmpUserData, 'booksources', 'rt.json'))).toBe(false);
    expect(fs.existsSync(path.join(tmpUserData, 'booksources', 'rt.json.disabled'))).toBe(true);
    list = (await call('pom:booksource-list-json')) as Record<string, unknown>[];
    expect(list).toHaveLength(0);
  });

  it('save-json：非 .json fileName 被 schema 拒绝（IpcValidationError）', async () => {
    await expect(call('pom:booksource-save-json', 'evil.js', makeJsonDoc(), null)).rejects.toThrow(
      /invalid args/,
    );
  });

  it('save-json：format 探针不命中的 doc 被 schema 拒绝', async () => {
    const doc = makeJsonDoc({ format: 'not-a-booksource' });
    await expect(call('pom:booksource-save-json', 'x.json', doc, null)).rejects.toThrow(
      /invalid args/,
    );
  });

  it('save-json：结构非法 doc（必填规则为空）被 handler 拒绝', async () => {
    const doc = makeJsonDoc();
    (doc.rules as Record<string, unknown>).contentPattern = '';
    await expect(call('pom:booksource-save-json', 'x.json', doc, null)).rejects.toThrow(
      /书源文档结构非法.*contentPattern/,
    );
    expect(fs.existsSync(path.join(tmpUserData, 'booksources', 'x.json'))).toBe(false);
  });

  it('save-json：相对 sourceDir 应抛错', async () => {
    await expect(call('pom:booksource-save-json', 'x.json', makeJsonDoc(), 'rel')).rejects.toThrow(
      /sourceDir/,
    );
  });

  it('toggle-json：文件不存在应抛错；enabled 非 boolean 被 schema 拒绝', async () => {
    await expect(call('pom:booksource-toggle-json', 'ghost.json', true, null)).rejects.toThrow(
      /文件不存在/,
    );
    await expect(call('pom:booksource-toggle-json', 'x.json', 'yes', null)).rejects.toThrow(
      /invalid args/,
    );
  });

  it('delete-json：非法 fileName 应抛错（不删任何东西）', async () => {
    await expect(call('pom:booksource-delete-json', '../escape.json', null)).rejects.toThrow(
      /非法 fileName/,
    );
  });
});

/* ── sourceDir 白名单 + 通用 channel 迁 safeHandle（2026-12-04 安全收口） ── */

describe('sourceDir 白名单（resolveSourceDir / resolve* 越界拒绝）', () => {
  let tmpUserData: string;
  let outside: string;

  beforeEach(() => {
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'srcdir-userdata-'));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'srcdir-outside-'));
  });

  afterEach(() => {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('两个白名单目录本身应放行（booksources / booksources_legacy，含尚未创建）', () => {
    const primary = path.join(tmpUserData, 'booksources');
    const legacy = path.join(tmpUserData, 'booksources_legacy');
    expect(resolveSourceDir(tmpUserData, primary)).toBe(primary);
    expect(resolveSourceDir(tmpUserData, legacy)).toBe(legacy);
    expect(resolvePath(tmpUserData, 'a.js', legacy)).toBe(path.join(legacy, 'a.js'));
    expect(resolveJsonPath(tmpUserData, 'a.json', legacy)).toBe(path.join(legacy, 'a.json'));
    expect(resolveDir(tmpUserData, legacy)).toBe(legacy);
  });

  it('userData 内但不是白名单目录应拒绝（根目录 / 其它子目录 / 白名单子目录）', () => {
    const primary = path.join(tmpUserData, 'booksources');
    const legacy = path.join(tmpUserData, 'booksources_legacy');
    const other = path.join(tmpUserData, 'Local Storage');
    const nested = path.join(primary, 'nested');
    const nestedLegacy = path.join(legacy, 'nested');
    for (const dir of [tmpUserData, other, nested, nestedLegacy, path.join(tmpUserData, 'x')]) {
      expect(resolveSourceDir(tmpUserData, dir)).toBeNull();
      expect(resolvePath(tmpUserData, 'a.js', dir)).toBeNull();
      expect(resolveJsonPath(tmpUserData, 'a.json', dir)).toBeNull();
      expect(resolveDir(tmpUserData, dir)).toBeNull();
    }
  });

  it('穿越回白名单目录的路径应按 realpath 放行（booksources/../booksources）', () => {
    const primary = path.join(tmpUserData, 'booksources');
    const weird = path.join(primary, '..', 'booksources');
    expect(resolveSourceDir(tmpUserData, weird)).toBe(weird);
  });

  it('指向白名单目录的符号链接应放行（realpath 落在白名单内）', () => {
    const primary = path.join(tmpUserData, 'booksources');
    fs.mkdirSync(primary, { recursive: true });
    const link = path.join(tmpUserData, 'alias');
    fs.symlinkSync(primary, link);
    expect(resolveSourceDir(tmpUserData, link)).toBe(link);
  });

  it('userData 本身是符号链接时白名单目录仍应放行（两侧都走 realpath，无假阴性）', () => {
    const realRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'srcdir-realroot-'));
    const alias = path.join(tmpUserData, 'alias-userdata');
    fs.symlinkSync(realRoot, alias);
    const primary = path.join(alias, 'booksources');
    try {
      expect(resolveSourceDir(alias, primary)).toBe(primary);
      expect(resolvePath(alias, 'a.js', primary)).toBe(path.join(primary, 'a.js'));
      // 反向：真实路径作 userData、别名路径作 sourceDir，同样放行
      expect(resolveSourceDir(realRoot, primary)).toBe(primary);
    } finally {
      fs.rmSync(realRoot, { recursive: true, force: true });
    }
  });

  it('booksources 被换成指向「名字以 userData 为前缀的同级目录」的符号链接时应拒绝（段边界）', () => {
    const evil = `${tmpUserData}-evil`;
    fs.mkdirSync(evil, { recursive: true });
    const link = path.join(tmpUserData, 'booksources');
    fs.symlinkSync(evil, link);
    try {
      expect(resolveSourceDir(tmpUserData, link)).toBeNull();
      expect(resolvePath(tmpUserData, 'x.js', link)).toBeNull();
      expect(resolveDir(tmpUserData, link)).toBeNull();
    } finally {
      fs.rmSync(evil, { recursive: true, force: true });
    }
  });

  it('白名单目录本身被换成指向外部的符号链接时应拒绝（第二道判定）', () => {
    const link = path.join(tmpUserData, 'booksources');
    fs.symlinkSync(outside, link);
    expect(resolveSourceDir(tmpUserData, link)).toBeNull();
    expect(resolvePath(tmpUserData, 'x.js', link)).toBeNull();
    expect(resolveJsonPath(tmpUserData, 'x.json', link)).toBeNull();
    expect(resolveDir(tmpUserData, link)).toBeNull();
  });

  it('userData 外的绝对路径应拒绝（read / delete / save 全链路）', () => {
    expect(resolveSourceDir(tmpUserData, outside)).toBeNull();
    expect(resolvePath(tmpUserData, 'id_rsa', outside)).toBeNull();
    expect(resolveJsonPath(tmpUserData, 'x.json', outside)).toBeNull();
    expect(resolveDir(tmpUserData, outside)).toBeNull();
    expect(resolvePath(tmpUserData, 'passwd', '/etc')).toBeNull();
  });

  it('前缀相同但不同目录不应误判（<userData>-evil）', () => {
    const evil = `${tmpUserData}-evil`;
    fs.mkdirSync(evil, { recursive: true });
    try {
      expect(resolveSourceDir(tmpUserData, evil)).toBeNull();
      expect(resolvePath(tmpUserData, 'x.js', evil)).toBeNull();
    } finally {
      fs.rmSync(evil, { recursive: true, force: true });
    }
  });

  it('userData 内指向外部的符号链接应拒绝（realpath 判定，含其下未创建路径）', () => {
    const link = path.join(tmpUserData, 'escape');
    fs.symlinkSync(outside, link);
    expect(resolveSourceDir(tmpUserData, link)).toBeNull();
    expect(resolveSourceDir(tmpUserData, path.join(link, 'sub'))).toBeNull();
    expect(resolvePath(tmpUserData, 'x.js', link)).toBeNull();
    expect(resolveDir(tmpUserData, link)).toBeNull();
  });

  it('相对路径仍应拒绝', () => {
    expect(resolveSourceDir(tmpUserData, 'relative')).toBeNull();
    expect(resolveSourceDir(tmpUserData, '../escape')).toBeNull();
  });
});

describe('通用 channel（read / delete / save-draft）迁 safeHandle 后', () => {
  let tmpUserData: string;
  let outside: string;
  let handlers: Map<string, HandlerFn>;

  const call = (channel: string, ...args: unknown[]): Promise<unknown> =>
    Promise.resolve(handlers.get(channel)!(EVENT, ...args));

  beforeEach(() => {
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'generic-ipc-userdata-'));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'generic-ipc-outside-'));
    const fake = createFakeIpcMain();
    registerBookSourceHandler(
      fake as unknown as Parameters<typeof registerBookSourceHandler>[0],
      tmpUserData,
    );
    handlers = fake.handlers;
  });

  afterEach(() => {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('read：主目录与 legacy 目录（均在 userData 内）可读', async () => {
    fs.writeFileSync(path.join(tmpUserData, 'booksources', 'a.js'), '// @name A', 'utf-8');
    await expect(call('pom:booksource-read', 'a.js', null)).resolves.toBe('// @name A');

    const legacy = path.join(tmpUserData, 'booksources_legacy');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'old.js'), 'legacy', 'utf-8');
    await expect(call('pom:booksource-read', 'old.js', legacy)).resolves.toBe('legacy');
  });

  it('read：userData 外的 sourceDir 应拒绝（不读盘）', async () => {
    fs.writeFileSync(path.join(outside, 'secret.json'), 'TOP-SECRET', 'utf-8');
    await expect(call('pom:booksource-read', 'secret.json', outside)).rejects.toThrow(/sourceDir/);
    await expect(call('pom:booksource-read', 'passwd', '/etc')).rejects.toThrow(/sourceDir/);
  });

  it('read：文件本身是指向外部的符号链接应拒绝', async () => {
    fs.writeFileSync(path.join(outside, 'secret.json'), 'TOP-SECRET', 'utf-8');
    fs.symlinkSync(
      path.join(outside, 'secret.json'),
      path.join(tmpUserData, 'booksources', 'evil.json'),
    );
    await expect(call('pom:booksource-read', 'evil.json', null)).rejects.toThrow(/符号链接/);
  });

  it('read：空 / 非字符串 fileName 被 schema 拒绝', async () => {
    await expect(call('pom:booksource-read', '', null)).rejects.toThrow(/invalid args/);
    await expect(call('pom:booksource-read', 123, null)).rejects.toThrow(/invalid args/);
  });

  it('delete：删主目录文件 + 清理 marker；越界 sourceDir 不删任何东西', async () => {
    const dir = path.join(tmpUserData, 'booksources');
    fs.writeFileSync(path.join(dir, 'old.js'), 'x', 'utf-8');
    fs.writeFileSync(path.join(dir, 'old.js.enabled'), '', 'utf-8');
    await call('pom:booksource-delete', 'old.js', null);
    expect(fs.existsSync(path.join(dir, 'old.js'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'old.js.enabled'))).toBe(false);

    fs.writeFileSync(path.join(outside, 'keep.js'), 'x', 'utf-8');
    await expect(call('pom:booksource-delete', 'keep.js', outside)).rejects.toThrow(/sourceDir/);
    expect(fs.existsSync(path.join(outside, 'keep.js'))).toBe(true);
  });

  it('delete：非字符串 fileName 被 schema 拒绝', async () => {
    await expect(call('pom:booksource-delete', 42, null)).rejects.toThrow(/invalid args/);
  });

  it('save-draft：写入 drafts 目录；非法 fileName / 非字符串 content 被拒', async () => {
    await call('pom:booksource-save-draft', 'draft.json', '{"a":1}');
    expect(
      fs.readFileSync(path.join(tmpUserData, 'booksources_drafts', 'draft.json'), 'utf-8'),
    ).toBe('{"a":1}');
    await expect(call('pom:booksource-save-draft', '../evil.json', '{}')).rejects.toThrow(
      /非法 fileName/,
    );
    await expect(call('pom:booksource-save-draft', 'x.json', 123)).rejects.toThrow(/invalid args/);
  });

  it('save-json / delete-json / toggle-json：越界 sourceDir 应拒绝且不落盘不改写', async () => {
    await expect(
      call('pom:booksource-save-json', 'x.json', makeJsonDoc(), outside),
    ).rejects.toThrow(/sourceDir/);
    expect(fs.existsSync(path.join(outside, 'x.json'))).toBe(false);

    fs.writeFileSync(path.join(outside, 'y.json'), JSON.stringify(makeJsonDoc()), 'utf-8');
    await expect(call('pom:booksource-toggle-json', 'y.json', false, outside)).rejects.toThrow(
      /sourceDir/,
    );
    expect(JSON.parse(fs.readFileSync(path.join(outside, 'y.json'), 'utf-8')).enabled).toBe(true);

    await expect(call('pom:booksource-delete-json', 'y.json', outside)).rejects.toThrow(
      /sourceDir/,
    );
    expect(fs.existsSync(path.join(outside, 'y.json'))).toBe(true);
  });
});
