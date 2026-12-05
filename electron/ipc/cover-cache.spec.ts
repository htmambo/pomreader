// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  selectEvictions,
  collectCoverFiles,
  dirSizeAsync,
  COVER_CACHE_QUOTA_BYTES,
  COVER_CACHE_PROTECT_MS,
  type CoverFileStat,
} from './cover-cache';

/** P4 封面缓存配额：纯函数淘汰计划 + 异步目录统计 */

function f(name: string, size: number, mtimeMs: number): CoverFileStat {
  return { path: `/covers/${name}`, size, mtimeMs };
}

const NOW = 1_800_000_000_000;
const OLD = NOW - 60 * 60 * 1000; // 1 小时前（远在保护窗口外）

describe('selectEvictions', () => {
  it('总量未超配额时不淘汰', () => {
    const plan = selectEvictions([f('a', 100, OLD), f('b', 200, OLD)], NOW, 1000);
    expect(plan.evict).toEqual([]);
    expect(plan.remainingBytes).toBe(300);
    expect(plan.protectedSkipped).toBe(0);
  });

  it('超配额时按最旧优先淘汰到配额内', () => {
    const files = [f('new', 400, OLD + 3000), f('old', 500, OLD), f('mid', 300, OLD + 1000)];
    const plan = selectEvictions(files, NOW, 700);
    // 总量 1200 > 700：先删 old(500) → 700，达标即停
    expect(plan.evict).toEqual(['/covers/old']);
    expect(plan.remainingBytes).toBe(700);
  });

  it('需要淘汰多个文件时持续最旧优先', () => {
    const files = [f('a', 500, OLD), f('b', 500, OLD + 1000), f('c', 500, OLD + 2000)];
    const plan = selectEvictions(files, NOW, 600);
    expect(plan.evict).toEqual(['/covers/a', '/covers/b']);
    expect(plan.remainingBytes).toBe(500);
  });

  it('保护窗口内的文件不被淘汰（刚写入的封面）', () => {
    const files = [f('fresh', 900, NOW - 1000), f('old', 500, OLD)];
    const plan = selectEvictions(files, NOW, 400);
    expect(plan.evict).toEqual(['/covers/old']);
    expect(plan.protectedSkipped).toBe(1);
    // 剩余量仍高于配额：接受（文件老化后下一轮自然收敛）
    expect(plan.remainingBytes).toBe(900);
  });

  it('全部文件都在保护窗口内时不淘汰任何文件', () => {
    const files = [f('a', 900, NOW - 10), f('b', 900, NOW - 20)];
    const plan = selectEvictions(files, NOW, 100);
    expect(plan.evict).toEqual([]);
    expect(plan.protectedSkipped).toBe(2);
  });

  it('空目录 / 配额为 0 的边界不抛错', () => {
    expect(selectEvictions([], NOW, 0).evict).toEqual([]);
    const plan = selectEvictions([f('a', 10, OLD)], NOW, 0);
    expect(plan.evict).toEqual(['/covers/a']);
    expect(plan.remainingBytes).toBe(0);
  });

  it('默认参数：配额 256MB、保护窗口 10 分钟', () => {
    expect(COVER_CACHE_QUOTA_BYTES).toBe(256 * 1024 * 1024);
    expect(COVER_CACHE_PROTECT_MS).toBe(600_000);
  });
});

describe('collectCoverFiles / dirSizeAsync（异步遍历）', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-cache-test-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('递归统计文件与字节数', async () => {
    fs.writeFileSync(path.join(dir, 'a.jpg'), new Uint8Array(100));
    fs.mkdirSync(path.join(dir, 'nested'));
    fs.writeFileSync(path.join(dir, 'nested', 'b.png'), new Uint8Array(50));

    const files = await collectCoverFiles(dir);
    expect(files).toHaveLength(2);
    expect(files.map((x) => path.basename(x.path)).sort()).toEqual(['a.jpg', 'b.png']);
    expect(await dirSizeAsync(dir)).toBe(150);
    expect(files.every((x) => x.mtimeMs > 0)).toBe(true);
  });

  it('目录不存在时返回空（不抛错）', async () => {
    expect(await collectCoverFiles(path.join(dir, 'missing'))).toEqual([]);
    expect(await dirSizeAsync(path.join(dir, 'missing'))).toBe(0);
  });

  it('空目录返回 0', async () => {
    expect(await dirSizeAsync(dir)).toBe(0);
  });
});
