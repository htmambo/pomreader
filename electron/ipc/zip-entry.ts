/**
 * zip 单条目**有界**解压（自动导入链路的 zip bomb 防护）。
 *
 * 为什么不用 adm-zip 的 `entry.getData()`：它内部整段解压进内存，zip bomb 可以用极小的
 * 压缩体积产出数 GB 文本（`header.size` 可被伪造或截断），把主进程内存吃满。本模块改为：
 * - method 0（stored）：无压缩，直接取原始字节 + 长度复核
 * - method 8（deflate）：`zlib.inflateRawSync(raw, { maxOutputLength })` —— 解压输出被
 *   `maxOutputLength` 钉死，溢出抛 `ERR_BUFFER_TOO_LARGE`（已实测），内存有界
 * - 已加密条目 / 其它 method：明确报错（adm-zip v0.6 本身也只支持 store / deflate）
 *
 * 触发链是**自动**的（webview 里任意站点的 `.zip` 会被静默落盘并送进 `processBuffer`），
 * 所以解压必须有界，不能依赖调用方自觉。
 */
import AdmZip from 'adm-zip';
import * as zlib from 'zlib';

/** ZIP 规范里的压缩方式常量 */
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
/** 通用位标志 bit 0：条目已加密 */
const FLAG_ENCRYPTED = 0x1;

/** 统一的超限文案（与改造前保持一致，UI / 日志口径不变） */
export function tooLargeMessage(maxBytes: number): string {
  return `压缩包内文本过大（>${Math.round(maxBytes / 1024 / 1024)}MB）`;
}

/**
 * 有界解压单个 entry，返回解压后的字节。
 *
 * 三道判定：① header 声明大小（快速失败）② `maxOutputLength`（真正的内存上界，
 * header 撒谎时由它兜住）③ 解压后实际长度复核。
 */
export function inflateZipEntryBounded(entry: AdmZip.IZipEntry, maxBytes: number): Buffer {
  // ① 解压前按 header 声明限流（可被伪造，故后面还有两道）
  if (entry.header.size > maxBytes) throw new Error(tooLargeMessage(maxBytes));

  if ((entry.header.flags & FLAG_ENCRYPTED) !== 0) {
    throw new Error('压缩包内条目已加密，请手动解压后通过「导入本地 TXT」导入');
  }

  if (entry.header.method === METHOD_STORED) {
    // stored：无压缩，压缩数据即原始数据，只做长度复核
    const data = entry.getCompressedData();
    if (data.length > maxBytes) throw new Error(tooLargeMessage(maxBytes));
    return data;
  }

  if (entry.header.method === METHOD_DEFLATE) {
    const raw = entry.getCompressedData();
    let data: Buffer;
    try {
      // ② maxOutputLength：解压缓冲上界，溢出抛 ERR_BUFFER_TOO_LARGE
      // （new Uint8Array 消除 Buffer<ArrayBufferLike> 与 zlib InputType 的类型分歧）
      data = zlib.inflateRawSync(new Uint8Array(raw), { maxOutputLength: maxBytes });
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') {
        throw new Error(tooLargeMessage(maxBytes), { cause: e });
      }
      // 数据损坏 / 声明与实际不符：明确报错，不回落到无界的 getData()
      throw new Error('压缩包内条目解压失败（数据损坏或压缩方式不受支持）', { cause: e });
    }
    // ③ 解压后实际长度复核
    if (data.length > maxBytes) throw new Error(tooLargeMessage(maxBytes));
    return data;
  }

  throw new Error(`压缩包内条目使用不受支持的压缩方式（method=${entry.header.method}）`);
}
