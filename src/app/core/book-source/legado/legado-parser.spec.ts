/**
 * Legado JSON 解析测试
 *
 * 覆盖：
 *  - 单源 JSON 对象 → 包成 1 元素数组
 *  - 多源 JSON 数组 → 原样
 *  - base64(JSON 字符串) → 解码 + 解析
 *  - dataURL 前缀 `data:application/json;base64,...` → 剥前缀 + 解码
 *  - 坏 JSON + 非 base64 → 抛错
 *  - 空对象 → 字段兜底
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseLegadoText, mapLegadoSourceType, fetchAndParseLegadoUrl } from './legado-parser';

describe('parseLegadoText', () => {
  it('单源 JSON 对象 → 1 元素数组', () => {
    const out = parseLegadoText(
      JSON.stringify({
        bookSourceName: 'Test',
        bookSourceUrl: 'https://example.com',
        bookSourceType: 0,
      }),
    );
    expect(out).toHaveLength(1);
    expect(out[0].bookSourceName).toBe('Test');
    expect(out[0].bookSourceUrl).toBe('https://example.com');
    expect(out[0].bookSourceType).toBe(0);
  });

  it('多源 JSON 数组 → 原样', () => {
    const out = parseLegadoText(
      JSON.stringify([
        { bookSourceName: 'A', bookSourceUrl: 'https://a.com', bookSourceType: 0 },
        { bookSourceName: 'B', bookSourceUrl: 'https://b.com', bookSourceType: 1 },
      ]),
    );
    expect(out).toHaveLength(2);
    expect(out[0].bookSourceName).toBe('A');
    expect(out[1].bookSourceType).toBe(1);
  });

  it('base64 编码的 JSON 字符串 → 解码 + 解析', () => {
    const inner = JSON.stringify({
      bookSourceName: 'B64',
      bookSourceUrl: 'https://x.com',
      bookSourceType: 0,
    });
    const b64 = btoa(unescape(encodeURIComponent(inner)));
    const out = parseLegadoText(b64);
    expect(out).toHaveLength(1);
    expect(out[0].bookSourceName).toBe('B64');
  });

  it('dataURL 前缀的 base64 → 剥前缀 + 解码', () => {
    const inner = JSON.stringify({
      bookSourceName: 'D',
      bookSourceUrl: 'https://d.com',
      bookSourceType: 0,
    });
    const b64 = btoa(unescape(encodeURIComponent(inner)));
    const out = parseLegadoText(`data:application/json;base64,${b64}`);
    expect(out).toHaveLength(1);
    expect(out[0].bookSourceName).toBe('D');
  });

  it('坏 JSON → 抛错且 message 含原始片段', () => {
    expect(() => parseLegadoText('{ not valid')).toThrow(/Legado 文本/);
  });

  it('非 JSON + 非 base64 → 抛错', () => {
    expect(() => parseLegadoText('!!!not base64 or json!!!')).toThrow(/Legado 文本/);
  });

  it('空对象 → 字段兜底', () => {
    const out = parseLegadoText('{}');
    expect(out).toHaveLength(1);
    expect(out[0].bookSourceName).toBe('');
    expect(out[0].bookSourceUrl).toBe('');
    expect(out[0].bookSourceType).toBe(0);
  });

  it('ruleSearch 字符串字段保留', () => {
    const out = parseLegadoText(
      JSON.stringify({
        bookSourceName: 'R',
        bookSourceUrl: 'https://r.com',
        bookSourceType: 0,
        ruleSearch: { bookList: '.result-list', name: '.title', author: '.author' },
      }),
    );
    expect(out[0].ruleSearch).toEqual({
      bookList: '.result-list',
      name: '.title',
      author: '.author',
    });
  });

  it('ruleSearch 含非字符串字段（如数字） → 仅保留字符串字段', () => {
    const out = parseLegadoText(
      JSON.stringify({
        bookSourceName: 'M',
        bookSourceUrl: 'https://m.com',
        bookSourceType: 0,
        ruleSearch: { bookList: '.x', bad: 123, also: null },
      }),
    );
    expect(out[0].ruleSearch).toEqual({ bookList: '.x' });
  });

  it('数组项不是 plain object → 跳过', () => {
    const out = parseLegadoText(
      JSON.stringify([
        { bookSourceName: 'A', bookSourceUrl: 'https://a.com', bookSourceType: 0 },
        'not an object',
        null,
        42,
        { bookSourceName: 'B', bookSourceUrl: 'https://b.com', bookSourceType: 0 },
      ]),
    );
    expect(out).toHaveLength(2);
    expect(out[0].bookSourceName).toBe('A');
    expect(out[1].bookSourceName).toBe('B');
  });

  it('空文本 → 抛错', () => {
    expect(() => parseLegadoText('   ')).toThrow(/为空/);
  });
});

describe('mapLegadoSourceType', () => {
  it('已知 type 映射正确', () => {
    expect(mapLegadoSourceType(0)).toBe('novel');
    expect(mapLegadoSourceType(1)).toBe('music');
    expect(mapLegadoSourceType(2)).toBe('video');
    expect(mapLegadoSourceType(3)).toBe('comic');
    expect(mapLegadoSourceType(4)).toBe('webpage');
  });

  it('未知 type → novel 兜底', () => {
    expect(mapLegadoSourceType(99)).toBe('novel');
    expect(mapLegadoSourceType(undefined)).toBe('novel');
  });
});

/* ── S9：Electron 走主进程 IPC（SSRF 守卫 + 8MB 上限），浏览器降级保持 fetch ── */

describe('fetchAndParseLegadoUrl', () => {
  afterEach(() => {
    delete (window as unknown as { pomAPI?: unknown }).pomAPI;
    vi.unstubAllGlobals();
  });

  const ONE_SOURCE = JSON.stringify([{ bookSourceName: 'A', bookSourceUrl: 'https://a.com' }]);

  it('Electron：走 booksourceHttpProxy，不直接 fetch', async () => {
    const proxy = vi.fn(async () => ({ status: 200, headers: {}, body: ONE_SOURCE }));
    (window as unknown as { pomAPI?: unknown }).pomAPI = { booksourceHttpProxy: proxy };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const out = await fetchAndParseLegadoUrl('https://sub.example.com/legado.json');
    expect(out).toHaveLength(1);
    expect(out[0].bookSourceName).toBe('A');
    expect(proxy).toHaveBeenCalledWith({
      url: 'https://sub.example.com/legado.json',
      method: 'GET',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Electron：非 2xx → 抛订阅源 HTTP 状态码', async () => {
    (window as unknown as { pomAPI?: unknown }).pomAPI = {
      booksourceHttpProxy: vi.fn(async () => ({ status: 500, headers: {}, body: '' })),
    };
    await expect(fetchAndParseLegadoUrl('https://x.example.com/a.json')).rejects.toThrow(
      /订阅源 HTTP 500/,
    );
  });

  it('Electron：cfChallenge 标记 → 给出人工过盾提示', async () => {
    (window as unknown as { pomAPI?: unknown }).pomAPI = {
      booksourceHttpProxy: vi.fn(async () => ({
        status: 403,
        headers: {},
        body: '',
        cfChallenge: true,
      })),
    };
    await expect(fetchAndParseLegadoUrl('https://x.example.com/a.json')).rejects.toThrow(
      /Cloudflare/,
    );
  });

  it('Electron：IPC 抛错 → 包装为「拉订阅源失败」', async () => {
    (window as unknown as { pomAPI?: unknown }).pomAPI = {
      booksourceHttpProxy: vi.fn(async () => {
        throw new Error('invalid-url');
      }),
    };
    await expect(fetchAndParseLegadoUrl('https://x.example.com/a.json')).rejects.toThrow(
      /拉订阅源失败.*invalid-url/,
    );
  });

  it('浏览器降级（无 pomAPI）：仍走 fetch', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => ONE_SOURCE,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await fetchAndParseLegadoUrl('https://sub.example.com/legado.json');
    expect(out).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith('https://sub.example.com/legado.json', {
      method: 'GET',
    });
  });

  it('空 URL → 抛错', async () => {
    await expect(fetchAndParseLegadoUrl('   ')).rejects.toThrow(/URL 为空/);
  });
});
