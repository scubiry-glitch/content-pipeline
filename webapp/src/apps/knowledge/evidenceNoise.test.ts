// 证据展示层净化单测：只过滤渲染，不改 API / 落库数据
import { describe, it, expect } from 'vitest';
import {
  buildEvidenceSanitizer,
  cleanDisplayTitle,
  collapseOcrSpacing,
  isStructuralNoise,
  sanitizeEvidenceItems,
} from './evidenceNoise';

describe('证据展示层净化', () => {
  it('过滤结构性噪声：短行、纯数字、分隔线、代码围栏、页码标记', () => {
    for (const t of ['1', '[]', '12', '---', '```', '第 3 页', 'Slide 2', '   ']) {
      expect(isStructuralNoise(t)).toBe(true);
    }
    expect(isStructuralNoise('二期协议约定分账比例为 3:7')).toBe(false);
  });

  it('过滤与成员标题完全重复的行', () => {
    const out = sanitizeEvidenceItems([
      { text: '二期协议草案', source: { id: 'd1', kind: 'document', title: '二期协议草案' } },
      { text: '分账比例 3:7', source: { id: 'd1', kind: 'document', title: '二期协议草案' } },
    ]);
    expect(out.map((i) => i.text)).toEqual(['分账比例 3:7']);
  });

  it('跨 ≥3 个不同来源重复的短行判为固定页眉', () => {
    const items = ['d1', 'd2', 'd3'].map((id) => ({
      text: 'XX银行股份有限公司 · 内部资料',
      source: { id, kind: 'document', title: `文档 ${id}` },
    }));
    items.push({ text: '真实内容行', source: { id: 'd1', kind: 'document', title: '文档 d1' } });
    expect(sanitizeEvidenceItems(items).map((i) => i.text)).toEqual(['真实内容行']);
  });

  it('只有两个来源重复的短行不视为页眉', () => {
    const items = ['d1', 'd2'].map((id) => ({
      text: 'XX银行股份有限公司',
      source: { id, kind: 'document', title: `文档 ${id}` },
    }));
    expect(sanitizeEvidenceItems(items).length).toBe(2);
  });

  it('OCR 单字空格合并；非单字 token 原样保留', () => {
    expect(collapseOcrSpacing('外 贸 信 托 贷 款')).toBe('外贸信托贷款');
    expect(collapseOcrSpacing('二期 协议 草案')).toBe('二期 协议 草案');
  });

  it('净化只影响展示：输入对象不被修改，输出保持原顺序', () => {
    const items = [
      { text: '第 1 页', source: { id: 'd1', kind: 'document', title: 'A' } },
      { text: '真实内容', source: { id: 'd1', kind: 'document', title: 'A' } },
    ];
    const snapshot = JSON.stringify(items);
    const out = sanitizeEvidenceItems(items);
    expect(JSON.stringify(items)).toBe(snapshot);
    expect(out.map((i) => i.text)).toEqual(['真实内容']);
  });

  it('buildEvidenceSanitizer.clean 对空文本返回 null', () => {
    const s = buildEvidenceSanitizer([]);
    expect(s.clean({ text: '   ' })).toBeNull();
    expect(s.clean({ text: '正常一行' })).toBe('正常一行');
  });

  it('cleanDisplayTitle 缺标题时回落 ID', () => {
    expect(cleanDisplayTitle(null, 'doc-1')).toBe('doc-1');
    expect(cleanDisplayTitle('  二期协议 ', 'doc-1')).toBe('二期协议');
  });
});
