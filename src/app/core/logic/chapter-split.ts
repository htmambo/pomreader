import { finalizeChapterContent } from './text-format';

/**
 * TXT → 章节切分（行为级重写）
 * 来源：v1.1 §7.1 + SPEC §5.1
 *
 * 反推自原 vendor 行为：
 * - 默认匹配 第X章 / 第X回 / Chapter N / CHAPTER N
 * - 全角空格"第 X 章" 也命中
 * - 无章节标题时整体作为单章"全文"
 */

export interface SplitOptions {
  pattern?: RegExp;
}

export interface ImportedChapter {
  title: string;
  startLine: number;
  endLine: number;
}

const PREAMBLE = '__preamble__';

/**
 * 章节标题长度上限（含全角字符数）
 *
 * 章节标题整行即标题，故行长即标题长；正文段落通常远超此长度。
 * 用作结构匹配的兜底安全网：即便某段正文侥幸满足编号结构，
 * 超过上限也不得被当作章节标题。
 */
export const MAX_TITLE_LENGTH = 40;

/**
 * 章节序号字符集：阿拉伯数字 / 全角数字 / 中文数字
 *
 * 含异体数字（廿卅卌）——老派中文小说（如《少年阿宾》）用它们表示 20/30/40，
 * 漏掉会导致真实章节不被识别。
 */
const CHAPTER_NUM =
  '0-9０-９零〇两一二三四五六七八九十百千万' + '廿卅卌' + '壹贰叁肆伍陆柒捌玖拾佰仟';

/** 英文单词序数（Chapter One / Chapter Third / Chapter Twenty） */
const EN_ORDINAL =
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve' +
  '|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty' +
  '|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth';

/**
 * 默认章节标题正则
 *
 * 匹配：
 *   - 第X章 / 第X回（X 为数字，可含全角空格与中文数字）
 *   - Chapter N / Chapter N（罗马数字）/ Chapter One（单词序数）
 *
 * 结构约束（防止正文段落被误判为章节标题）：
 *  1. 第 与量词之间必须是**数字**——正文里"第二天…"、"第一件事…"
 *     这类"第 + 普通词"不再是标题；
 *  2. 量词"回"只有在不构成"回合"一词时才算章节标记：后接非空白内容
 *     （如"第三回合他赢了"）判为比赛回合而非章节；但"第三回合"作为
 *     行尾标题、或"第三回合 决战"这种以空格分隔的标题仍可识别；
 *  3. 英文分支的序号后不得紧跟字母数字——"chapter in…" 不是标题；
 *  4. 整行长度不得超过 MAX_TITLE_LENGTH。
 */
export function defaultChapterPattern(): RegExp {
  return new RegExp(
    `^(?=[\\s\\S]{1,${MAX_TITLE_LENGTH}}$)\\s*` +
      `(?:第\\s*[${CHAPTER_NUM}]{1,12}\\s*(?:章|回(?!合[^\\s]))` +
      `|chapter\\s{0,3}(?:[0-9]+|[ivxlcdm]+|${EN_ORDINAL})(?![a-z0-9]))` +
      `[\\s\\S]*$`,
    'i',
  );
}

/**
 * 序章（preamble 段）标题是否可用
 *
 * 序章标题取正文块首行，若首行是长句或以句末标点收尾，说明它是简介 /
 * 正文而非标题，回退为 '__preamble__'（渲染为「序章」）。
 */
function isUsablePreambleTitle(title: string): boolean {
  if (!title) return false;
  if (title.length > MAX_TITLE_LENGTH) return false;
  return !/[。！？.!?…]/.test(title);
}

/**
 * 切分章节
 * @param text 纯文本内容
 * @param opts 自定义 pattern
 * @returns ImportedChapter[]（含兜底单章）
 */
export function splitChapters(text: string, opts?: SplitOptions): ImportedChapter[] {
  const pattern = opts?.pattern ?? defaultChapterPattern();
  const lines = text.split(/\r?\n/);
  const chapters: ImportedChapter[] = [];
  let currentTitle = PREAMBLE;
  let currentStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (pattern.test(line)) {
      // 关闭上一章
      if (i > currentStart) {
        let title: string;
        if (currentTitle === PREAMBLE) {
          // 序章：用 preamble 段第一行非空文本作标题（首行不是标题形态则回退）
          title = preambleTitle(lines, currentStart, i - 1);
        } else {
          title = currentTitle;
        }
        chapters.push({ title, startLine: currentStart, endLine: i - 1 });
      }
      currentTitle = line;
      currentStart = i + 1;
    }
  }
  // 末尾章节处理：无论是否有内容，只要匹配到章节标题就保留（v1.1 §7.1 修订）
  if (currentTitle !== PREAMBLE) {
    chapters.push({
      title: currentTitle,
      startLine: currentStart,
      endLine: Math.max(currentStart - 1, lines.length - 1),
    });
  } else if (currentStart < lines.length) {
    // 全文兜底前的 preamble（如果有内容未匹配任何章节）
    chapters.push({
      title: preambleTitle(lines, currentStart, lines.length - 1),
      startLine: currentStart,
      endLine: lines.length - 1,
    });
  }
  // 兜底：未识别章节 → 单章"全文"
  return chapters.length > 1
    ? chapters
    : [{ title: '全文', startLine: 0, endLine: lines.length - 1 }];
}

/**
 * 取 preamble 段（首个章节标题之前的内容）首行非空文本作序章标题
 *
 * 首行是长句 / 以句末标点收尾 → 说明它是简介或正文而非标题，回退
 * '__preamble__'（toChapters 渲染为「序章」）。
 */
function preambleTitle(lines: string[], startLine: number, endLine: number): string {
  const firstNonEmpty = lines.slice(startLine, endLine + 1).find((l) => l.trim().length > 0);
  const title = firstNonEmpty?.trim() ?? '';
  return isUsablePreambleTitle(title) ? title : PREAMBLE;
}

/**
 * 把 ImportedChapter[] 转换为 Chapter[]（带 bookId + index + content）
 * 用于导入流程最后一步；正文经 finalizeChapterContent 定稿（去首尾空白行 + 段首缩进规范化）
 */
export function toChapters(
  bookId: string,
  imported: ImportedChapter[],
  fullText: string,
): { bookId: string; index: number; title: string; content: string }[] {
  const lines = fullText.split(/\r?\n/);
  return imported.map((ic, i) => ({
    bookId,
    index: i,
    title: ic.title === '__preamble__' ? '序章' : ic.title,
    content: finalizeChapterContent(lines.slice(ic.startLine, ic.endLine + 1).join('\n')),
  }));
}
