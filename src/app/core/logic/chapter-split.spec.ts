import { describe, it, expect } from 'vitest';
import {
  splitChapters,
  defaultChapterPattern,
  toChapters,
  MAX_TITLE_LENGTH,
} from './chapter-split';

describe('chapter-split', () => {
  describe('defaultChapterPattern', () => {
    it('matches 第X章', () => {
      expect(defaultChapterPattern().test('第一章 风起')).toBe(true);
      expect(defaultChapterPattern().test('第1章')).toBe(true);
      expect(defaultChapterPattern().test('第一百二十三章')).toBe(true);
    });
    it('matches 第X回', () => {
      expect(defaultChapterPattern().test('第一回')).toBe(true);
      expect(defaultChapterPattern().test('第5回')).toBe(true);
    });
    it('matches Chapter N', () => {
      expect(defaultChapterPattern().test('Chapter 1')).toBe(true);
      expect(defaultChapterPattern().test('chapter 100')).toBe(true);
    });
    it('matches Chapter roman', () => {
      expect(defaultChapterPattern().test('Chapter I')).toBe(true);
      expect(defaultChapterPattern().test('Chapter iv')).toBe(true);
    });
    it('matches with surrounding whitespace', () => {
      expect(defaultChapterPattern().test('  第一章  ')).toBe(true);
      expect(defaultChapterPattern().test('\t第一章')).toBe(true);
    });
    it('matches with 全角空格', () => {
      expect(defaultChapterPattern().test('第 一 章')).toBe(true);
    });
    it('does not match non-chapter lines', () => {
      expect(defaultChapterPattern().test('这是一段普通文本')).toBe(false);
      // 已知限制：'第X章末尾有内容' 也匹配（algorithm 决策中没区别章节标题与文本提及）
      // 业务侧由 fallback '全文' 兜底
      expect(defaultChapterPattern().test('')).toBe(false);
    });
  });

  describe('defaultChapterPattern — 误判防护', () => {
    it('does not match 段落正文：第 + 普通词 + 句中含"回"', () => {
      // 真实误判样本：正文段落被当成章节标题，整段成为标题且正文丢失
      const paragraph =
        '第二天早上跑步回来，晴朗的阳光已经自东方照过来，最近几天还不算太热，但都是好天气，感觉还不错。';
      expect(defaultChapterPattern().test(paragraph)).toBe(false);
    });

    it('does not match "第三回合…" 这类含"回合"的正文', () => {
      expect(defaultChapterPattern().test('第三回合他终于赢了比赛')).toBe(false);
      expect(defaultChapterPattern().test('第三回合结束，第四回合开始')).toBe(false);
    });

    it('does not match "第X节"（当前只支持章/回）', () => {
      expect(defaultChapterPattern().test('第一节')).toBe(false);
      expect(defaultChapterPattern().test('第X节')).toBe(false);
    });

    it('does not match 英文正文 "chapter in the beginning"', () => {
      expect(defaultChapterPattern().test('chapter in the beginning')).toBe(false);
      expect(defaultChapterPattern().test('chapter of the year')).toBe(false);
    });

    it('matches 全角数字与中文数字序号', () => {
      expect(defaultChapterPattern().test('第１章')).toBe(true);
      expect(defaultChapterPattern().test('第二百章')).toBe(true);
      expect(defaultChapterPattern().test('第两百章')).toBe(true);
    });

    it('matches 异体中文数字序号（廿卅卌）', () => {
      // 老派中文小说用廿/卅/卌 表示 20/30/40，漏掉会误伤真实章节
      expect(defaultChapterPattern().test('第廿一章 仲夏夜之梦')).toBe(true);
      expect(defaultChapterPattern().test('第卅一章 意外')).toBe(true);
      expect(defaultChapterPattern().test('第卌章')).toBe(true);
    });

    it('matches 英文单词序数', () => {
      expect(defaultChapterPattern().test('Chapter One')).toBe(true);
      expect(defaultChapterPattern().test('Chapter Third')).toBe(true);
      expect(defaultChapterPattern().test('Chapter Thirteen')).toBe(true);
      expect(defaultChapterPattern().test('Chapter Twenty')).toBe(true);
    });

    it('matches "第三回合" 作为行尾标题（回合后无内容）', () => {
      expect(defaultChapterPattern().test('第三回合')).toBe(true);
      expect(defaultChapterPattern().test('第三回合 决战')).toBe(true);
    });

    it(`respects title length limit (${MAX_TITLE_LENGTH})`, () => {
      const atLimit = '第一章 ' + 'a'.repeat(MAX_TITLE_LENGTH - 4);
      expect(atLimit.length).toBe(MAX_TITLE_LENGTH);
      expect(defaultChapterPattern().test(atLimit)).toBe(true);
      const overLimit = '第一章 ' + 'a'.repeat(MAX_TITLE_LENGTH - 3);
      expect(overLimit.length).toBe(MAX_TITLE_LENGTH + 1);
      expect(defaultChapterPattern().test(overLimit)).toBe(false);
    });
  });

  describe('splitChapters', () => {
    it('returns single chapter for plain text without headings', () => {
      const text = '这是一段没有任何章节标题的普通文本。\n全是段落。\n没有章节切分。';
      const result = splitChapters(text);
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe('全文');
      expect(result[0].startLine).toBe(0);
      expect(result[0].endLine).toBe(2);
    });

    it('returns single chapter for empty text', () => {
      const result = splitChapters('');
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe('全文');
    });

    it('splits standard multi-chapter text', () => {
      const text = [
        '序',
        '',
        '第一章 风起云涌',
        'A 段落',
        'B 段落',
        '',
        '第二章 山雨欲来',
        'C 段落',
        'D 段落',
        '',
        '第三章 落花流水',
        'E 段落',
        'F 段落',
      ].join('\n');
      const result = splitChapters(text);
      expect(result).toHaveLength(4); // 序 + 3 章
      expect(result[0].title).toBe('序');
      expect(result[1].title).toBe('第一章 风起云涌');
      expect(result[2].title).toBe('第二章 山雨欲来');
      expect(result[3].title).toBe('第三章 落花流水');
    });

    it('preserves blank lines at start/end without losing chapters', () => {
      const text = ['', '第一章 开始', '内容', ''].join('\n');
      const result = splitChapters(text);
      expect(result.length).toBeGreaterThanOrEqual(2);
      // preamble 段只有空行，回退到 '__preamble__'
      expect(result[0].title).toBe('__preamble__');
      expect(result[1].title).toBe('第一章 开始');
    });

    it('handles chapter headings with 全角空格', () => {
      const text = '第 一 章 开篇\n段落\n第 二 章 续\n段落';
      const result = splitChapters(text);
      expect(result).toHaveLength(2);
      expect(result[0].title).toBe('第 一 章 开篇');
      expect(result[1].title).toBe('第 二 章 续');
    });

    it('handles English chapter headings', () => {
      const text = 'Chapter 1\nfirst content\n\nChapter 2\nsecond content';
      const result = splitChapters(text);
      expect(result.length).toBeGreaterThanOrEqual(2);
      expect(result[0].title.toLowerCase()).toContain('chapter 1');
      expect(result[1].title.toLowerCase()).toContain('chapter 2');
    });

    it('respects custom pattern', () => {
      const text = 'PART ONE\ncontent\n\nPART TWO\nmore';
      const custom = /^\s*PART\s+(ONE|TWO|THREE)\s*$/i;
      const result = splitChapters(text, { pattern: custom });
      expect(result.length).toBeGreaterThanOrEqual(2);
      expect(result[0].title).toBe('PART ONE');
      expect(result[1].title).toBe('PART TWO');
    });

    it('does not over-split when text is very short', () => {
      const text = 'abc';
      const result = splitChapters(text);
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe('全文');
    });

    it('handles chapter at very last line', () => {
      const text = '第一章\n内容\n\n第二章';
      const result = splitChapters(text);
      expect(result).toHaveLength(2);
      expect(result[1].title).toBe('第二章');
      expect(result[1].endLine).toBe(3);
    });

    it('handles \r\n line endings (Windows)', () => {
      const text = '第一章\r\n内容\r\n\r\n第二章\r\n更多内容';
      const result = splitChapters(text);
      expect(result.length).toBeGreaterThanOrEqual(2);
    });

    it('误判行不再成为章节标题，且其文本仍留在上一章正文里', () => {
      const paragraph =
        '第二天早上跑步回来，晴朗的阳光已经自东方照过来，最近几天还不算太热，但都是好天气，感觉还不错。';
      const text = ['第一章 起', '甲段正文。', paragraph, '第二章 承', '乙段正文。'].join('\n');
      const result = splitChapters(text);
      expect(result.map((c) => c.title)).toEqual(['第一章 起', '第二章 承']);
      // 误判段落（行号 2）必须落在第一章的正文区间 [1, 2] 内，不得被吞掉
      expect(result[0].startLine).toBe(1);
      expect(result[0].endLine).toBe(2);
      const chapters = toChapters('b', result, text);
      expect(chapters[0].content).toContain('甲段正文。');
      expect(chapters[0].content).toContain(paragraph);
    });

    it('全书只有一处误判行时不再产生 2 章（退化为单章全文）', () => {
      const paragraph =
        '第二天早上跑步回来，晴朗的阳光已经自东方照过来，最近几天还不算太热，但都是好天气，感觉还不错。';
      const result = splitChapters(paragraph);
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe('全文');
    });
  });

  describe('toChapters', () => {
    it('converts ImportedChapter[] to Chapter[]', () => {
      const text = '第一章\n内容A\n第二章\n内容B';
      const imported = splitChapters(text);
      const chapters = toChapters('book-1', imported, text);
      expect(chapters).toHaveLength(imported.length);
      expect(chapters[0].bookId).toBe('book-1');
      expect(chapters[0].index).toBe(0);
      expect(chapters[0].title).toBeDefined();
      expect(chapters[0].content).toBeDefined();
    });

    it('uses first non-empty preamble line as chapter title', () => {
      const text = '序言\n第一章\n内容';
      const imported = splitChapters(text);
      const chapters = toChapters('b', imported, text);
      expect(chapters[0].title).toBe('序言');
    });

    it('序章首行是长句简介时回退为「序章」', () => {
      const blurb =
        '这是一段很长的书籍简介文字，用来描述作者的创作背景与故事梗概，长度明显超过章节标题应有的范围。';
      const text = [blurb, '第一章 起', '内容'].join('\n');
      const imported = splitChapters(text);
      const chapters = toChapters('b', imported, text);
      expect(chapters[0].title).toBe('序章');
    });

    it('序章首行以句末标点收尾时回退为「序章」', () => {
      const text = ['他走进房间。', '第一章 起', '内容'].join('\n');
      const imported = splitChapters(text);
      const chapters = toChapters('b', imported, text);
      expect(chapters[0].title).toBe('序章');
    });

    it('序章首行以半角标点收尾时同样回退为「序章」', () => {
      const text = ['Copyright 2024.', '第一章 起', '内容'].join('\n');
      const imported = splitChapters(text);
      const chapters = toChapters('b', imported, text);
      expect(chapters[0].title).toBe('序章');
    });

    it('序章短标题（序 / 楔子 / 前言 / 自序）不被误拒', () => {
      for (const title of ['序', '楔子', '前言', '自序', '序言']) {
        const text = [title, '第一章 起', '内容'].join('\n');
        const imported = splitChapters(text);
        const chapters = toChapters('b', imported, text);
        expect(chapters[0].title).toBe(title);
      }
    });

    it('序章回退在文末分支同样生效（无后续章节标题时）', () => {
      const blurb = '他走进房间，推开门，一股霉味扑面而来。';
      const imported = splitChapters(blurb);
      const chapters = toChapters('b', imported, blurb);
      expect(chapters[0].title).toBe('全文');
    });

    it('章节正文定稿：去首尾空白行，首段缩进不被剥掉，无缩进段落自动补全角空格', () => {
      const text = '第一章\n\n　　已有缩进\n没有缩进\n\n第二章\n内容';
      const imported = splitChapters(text);
      const chapters = toChapters('b', imported, text);
      expect(chapters[0].content).toBe('　　已有缩进\n　　没有缩进');
      expect(chapters[1].content).toBe('　　内容');
    });
  });
});
