// @vitest-environment node
import { describe, it, expect } from 'vitest';
import AdmZip from 'adm-zip';
import { inflateZipEntryBounded, tooLargeMessage } from './zip-entry';

/**
 * zip-entry spec — 有界解压（S2，自动导入链路的 zip bomb 防护）
 *
 * 真 zip（adm-zip 内存构造）+ 伪 entry（覆盖 stored / 加密 / 未知 method / 数据损坏分支）。
 * 重点是「header 撒谎」用例：把 header.size 改小，证明真正的上界来自 zlib 的 maxOutputLength，
 * 而不是 ZIP 头里可伪造的声明值。
 */

/** 用 adm-zip 造一个真实 zip，取其中 deflate 条目 */
function realDeflateEntry(content: Buffer): AdmZip.IZipEntry {
  const zip = new AdmZip();
  zip.addFile('novel.txt', content);
  const parsed = new AdmZip(zip.toBuffer());
  return parsed.getEntries()[0];
}

/** 构造只含分支所需字段的伪 entry（覆盖无法由 adm-zip 直接生成的形态） */
function fakeEntry(over: {
  method: number;
  flags?: number;
  declaredSize: number;
  raw: Buffer;
}): AdmZip.IZipEntry {
  return {
    header: { method: over.method, flags: over.flags ?? 0, size: over.declaredSize },
    getCompressedData: () => over.raw,
    getData: () => {
      throw new Error('不应调用无界的 getData()');
    },
  } as unknown as AdmZip.IZipEntry;
}

describe('inflateZipEntryBounded', () => {
  it('deflate 条目在限额内应正确解压', () => {
    const entry = realDeflateEntry(Buffer.from('第一章 正文', 'utf-8'));
    const out = inflateZipEntryBounded(entry, 1024);
    expect(out.toString('utf-8')).toBe('第一章 正文');
  });

  it('deflate 条目超过限额应抛「文本过大」（真实 zip，1MB 高压缩比内容）', () => {
    const entry = realDeflateEntry(Buffer.alloc(1024 * 1024, 0x61)); // 1MB 'a'，压缩后极小
    expect(() => inflateZipEntryBounded(entry, 10_000)).toThrow(/文本过大/);
  });

  it('header 撒谎（size 声明很小但实际解压超大）仍应被 maxOutputLength 拦住', () => {
    const entry = realDeflateEntry(Buffer.alloc(512 * 1024, 0x61));
    // 伪造 header 声明，绕过第 ① 道判定
    (entry.header as { size: number }).size = 16;
    expect(entry.header.size).toBe(16);
    expect(() => inflateZipEntryBounded(entry, 10_000)).toThrow(/文本过大/);
  });

  it('stored（method 0）条目在限额内返回原始字节，超限抛错', () => {
    const raw = Buffer.from('stored-body', 'utf-8');
    const ok = fakeEntry({ method: 0, declaredSize: raw.length, raw });
    expect(inflateZipEntryBounded(ok, 1024).equals(raw)).toBe(true);

    const tooBig = fakeEntry({ method: 0, declaredSize: 4, raw });
    expect(() => inflateZipEntryBounded(tooBig, 4)).toThrow(/文本过大/);
  });

  it('header 声明超限时应快速失败（不解压）', () => {
    const entry = fakeEntry({ method: 8, declaredSize: 9999, raw: Buffer.alloc(4) });
    expect(() => inflateZipEntryBounded(entry, 16)).toThrow(/文本过大/);
  });

  it('已加密条目应给出明确报错', () => {
    const entry = fakeEntry({ method: 8, flags: 0x1, declaredSize: 4, raw: Buffer.alloc(4) });
    expect(() => inflateZipEntryBounded(entry, 1024)).toThrow(/已加密/);
  });

  it('不受支持的压缩方式应报错', () => {
    const entry = fakeEntry({ method: 12, declaredSize: 4, raw: Buffer.alloc(4) });
    expect(() => inflateZipEntryBounded(entry, 1024)).toThrow(/不受支持的压缩方式/);
  });

  it('deflate 数据损坏应报错（不回落到无界 getData）', () => {
    const entry = fakeEntry({
      method: 8,
      declaredSize: 4,
      raw: Buffer.from([0x01, 0x02, 0x03, 0x04]),
    });
    expect(() => inflateZipEntryBounded(entry, 1024)).toThrow(/解压失败/);
  });

  it('tooLargeMessage 文案与改造前一致', () => {
    expect(tooLargeMessage(200 * 1024 * 1024)).toBe('压缩包内文本过大（>200MB）');
  });
});
