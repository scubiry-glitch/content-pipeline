import { describe, expect, it } from 'vitest';
import {
  narrateSteps,
  parseStageNarratives,
} from '../../../src/modules/content-library/views/storylineStages.js';

const d = (day: string) => `2026-${day}T00:00:00.000Z`;
const ref = (kind: string, title: string) => ({ kind, title });

const steps = [
  { at: d('10-01'), eventIds: ['meeting_question:m1', 'document:d1'] },
  { at: d('10-20'), eventIds: ['document:d2'] },
];
const resolve = (key: string) => {
  const table: Record<string, { kind: string; title: string }> = {
    'meeting_question:m1': ref('meeting_question', '交付为何延迟？'),
    'document:d1': ref('document', '延期说明'),
    'document:d2': ref('document', '复盘纪要'),
  };
  return table[key];
};
const firstDraft = { name: '交付为何延迟？', summary: '1 个提问、1 份文档；隔 19 天进入下一阶段' };

describe('线内时间推进的确定性阶段叙事', () => {
  it('阶段名取首要成员标题（提问优先），总结含构成与到下一阶段的间隔', () => {
    const drafts = narrateSteps(steps, 0, resolve);
    expect(drafts[0]).toEqual(firstDraft);
    expect(drafts[1]).toEqual({ name: '复盘纪要', summary: '1 份文档；本线最后一阶段' });
  });

  it('末阶段提示未标注时间的证据数量；成员缺失时回退到空阶段', () => {
    const drafts = narrateSteps([steps[0]], 2, (key) => (key === 'meeting_question:m1' ? resolve(key) : undefined));
    expect(drafts[0].summary).toContain('另有 2 份证据未标注时间，未纳入推进');
    expect(drafts[0].name).toBe('交付为何延迟？');
    const fallback = narrateSteps([{ at: d('10-01'), eventIds: ['x:1', 'y:2'] }], 0, () => undefined);
    expect(fallback[0].name).toBe('空阶段');
    expect(fallback[0].summary).toBe('空阶段；本线最后一阶段');
  });

  it('同日推进标记同日；无标题成员按类别组合命名；输入顺序不影响结果', () => {
    const sameDay = [{ at: d('10-01'), eventIds: ['document:d1'] }, { at: d('10-01'), eventIds: ['document:d2'] }];
    expect(narrateSteps(sameDay, 0, resolve)[0].summary).toContain('同日进入下一阶段');
    const untitled = narrateSteps([{ at: d('10-01'), eventIds: ['a:1', 'b:2'] }], 0, (key) =>
      key === 'a:1' ? ref('discussion', '  ') : ref('document', ''),
    );
    expect(untitled[0].name).toBe('文档 + 讨论');
    // narrateSteps 保持调用方传入的时序（storylineDetail 传入的 steps 已按时间排序）
    const reversed = narrateSteps([...steps].reverse(), 0, resolve);
    expect(reversed.map((r) => r.name)).toEqual(['复盘纪要', '交付为何延迟？']);
  });

  it('长标题截断到 24 字并加省略号', () => {
    const long = '这是一个非常长的标题'.repeat(5);
    const drafts = narrateSteps([{ at: d('10-01'), eventIds: ['document:d'] }], 0, () => ref('document', long));
    expect([...drafts[0].name]).toHaveLength(25);
    expect(drafts[0].name.endsWith('…')).toBe(true);
  });
});

describe('模型阶段命名解析', () => {
  it('覆盖全部阶段且不重复时通过，返回按索引的映射', () => {
    const raw = JSON.stringify({
      stages: [
        { index: 2, name: '复盘定调', summary: '文档确认复盘方向' },
        { index: 1, name: '提出延期', summary: '会议提出交付延期问题' },
      ],
    });
    const parsed = parseStageNarratives(raw, 2);
    expect(parsed.get(1)).toMatchObject({ name: '提出延期' });
    expect(parsed.get(2)).toMatchObject({ name: '复盘定调' });
  });

  it('接受代码围栏包裹的 JSON；空白自动裁剪', () => {
    const raw = '```json\n' + JSON.stringify({ stages: [{ index: 1, name: ' 起步 ', summary: ' 开始 ' }] }) + '\n```';
    const parsed = parseStageNarratives(raw, 1);
    expect(parsed.get(1)).toEqual({ index: 1, name: '起步', summary: '开始' });
  });

  it('缺少阶段、重复索引、多余字段或超长内容时抛错（不落缓存）', () => {
    const ok = { index: 1, name: '起步', summary: '开始' };
    expect(() => parseStageNarratives(JSON.stringify({ stages: [] }), 1)).toThrow();
    expect(() => parseStageNarratives(JSON.stringify({ stages: [ok, { ...ok, index: 1 }] }), 1)).toThrow();
    expect(() => parseStageNarratives(JSON.stringify({ stages: [{ ...ok, extra: 1 }] }), 1)).toThrow();
    expect(() => parseStageNarratives(JSON.stringify({ stages: [{ ...ok, name: 'x'.repeat(25) }] }), 1)).toThrow();
    expect(() => parseStageNarratives(JSON.stringify({ stages: [{ ...ok, summary: 'x'.repeat(121) }] }), 1)).toThrow();
    expect(() => parseStageNarratives('不是 JSON', 1)).toThrow();
  });
});
