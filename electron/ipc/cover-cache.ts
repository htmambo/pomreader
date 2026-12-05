/**
 * 封面磁盘缓存的配额与淘汰（P4）。
 *
 * 背景：`<userData>/covers/` 此前无上限，长期阅读会持续累积封面；`pom:cover-cache-size`
 * 用同步 `statSync` 递归，缓存一大就卡住主进程。
 *
 * 本模块：
 * - `selectEvictions`：纯函数，最旧优先淘汰到配额内，**跳过保护窗口内**的文件
 * - `collectCoverFiles` / `dirSizeAsync`：`fs.promises` 异步遍历（不再阻塞主进程）
 */
import * as fs from 'fs';
import * as path from 'path';

export interface CoverFileStat {
  path: string;
  size: number;
  mtimeMs: number;
}

/** 缓存配额（≈256MB） */
export const COVER_CACHE_QUOTA_BYTES = 256 * 1024 * 1024;

/** 保护窗口：10 分钟内写入的文件不参与淘汰（刚下载的封面不该立刻被删掉） */
export const COVER_CACHE_PROTECT_MS = 10 * 60 * 1000;

export interface EvictionPlan {
  /** 待删除的文件路径（最旧优先） */
  evict: string[];
  /** 执行该计划后的剩余字节数（若保护文件太多，可能仍高于配额） */
  remainingBytes: number;
  /** 因处于保护窗口而被跳过的文件数 */
  protectedSkipped: number;
}

/**
 * 计算淘汰计划：总量 ≤ 配额时不淘汰；否则按 mtime **最旧优先**删除，直到回到配额内。
 * 保护窗口（`now - mtimeMs < protectMs`）内的文件永不入选 —— 代价是极端情况下
 * 剩余量可能仍高于配额（可接受：等文件老化后下一轮淘汰自然收敛）。
 */
export function selectEvictions(
  files: readonly CoverFileStat[],
  now: number,
  quotaBytes: number = COVER_CACHE_QUOTA_BYTES,
  protectMs: number = COVER_CACHE_PROTECT_MS,
): EvictionPlan {
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= quotaBytes) {
    return { evict: [], remainingBytes: total, protectedSkipped: 0 };
  }
  const candidates = files
    .filter((f) => now - f.mtimeMs >= protectMs)
    .sort((a, b) => a.mtimeMs - b.mtimeMs);
  const protectedSkipped = files.length - candidates.length;
  let remaining = total;
  const evict: string[] = [];
  for (const f of candidates) {
    if (remaining <= quotaBytes) break;
    evict.push(f.path);
    remaining -= f.size;
  }
  return { evict, remainingBytes: remaining, protectedSkipped };
}

/** 异步递归收集目录下的文件统计；目录不存在 / 读取失败返回空数组（统计语义，不抛错） */
export async function collectCoverFiles(dir: string): Promise<CoverFileStat[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: CoverFileStat[] = [];
  for (const entry of entries) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectCoverFiles(child)));
      continue;
    }
    try {
      const stat = await fs.promises.stat(child);
      if (stat.isFile()) out.push({ path: child, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      /* 文件在遍历期间被删：跳过 */
    }
  }
  return out;
}

/** 异步目录总字节（替代同步 statSync 递归） */
export async function dirSizeAsync(dir: string): Promise<number> {
  const files = await collectCoverFiles(dir);
  return files.reduce((sum, f) => sum + f.size, 0);
}
