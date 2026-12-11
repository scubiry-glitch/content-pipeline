import { describe, expect, it } from 'vitest';
import {
  stripBriefRefCodes,
  buildBringList,
  bringListMarkdown,
  buildTimelineRows,
  pairMismatches,
} from '../src/apps/ceo/rooms/Boardroom/boardroomText';

// ADR-006 P6.12 董事会优化：一页纸去内部编号、带什么清单、口径 vs 现实时间线
describe('一页纸去内部编号', () => {
  it('去掉 [MD13] [MA20] [main/…] [drift/…]，不留空括号', () => {
    const md = '本季主线是 **[main/fd66a903] AI 房源三维评分**，提升 6~8 倍（[MA20]）。[MD13] 明确窗口；[MD13, MD14] 锚定上海；[drift/9cf01a2b] 漂移。';
    const out = stripBriefRefCodes(md);
    expect(out).not.toMatch(/\[(?:M[AD]\d|main\/|drift\/)/);
    expect(out).not.toMatch(/（\s*）/);
    expect(out).toContain('**AI 房源三维评分**');
    expect(out).toContain('提升 6~8 倍。');
  });
  it('不动正常的方括号文字和 markdown 链接', () => {
    expect(stripBriefRefCodes('见 [会议纪要](https://x) 与 [注]')).toBe('见 [会议纪要](https://x) 与 [注]');
  });
});

describe('带什么清单', () => {
  const audit = {
    headline: '口径超前于事实',
    questions: [{ q: 'Q1' }, { q: 'Q2' }, { q: 'Q3' }, { q: 'Q4' }],
    mismatches: [{ topic: '代发试点', saidBefore: '上半年铺开', realityNow: '还在谈' }],
    toughestSentence: { director: '吴副厅长', quote: '时间表谁定的？' },
    generatedAt: '2026-12-11T06:00:00Z',
    audienceMode: 'report_audience' as const,
  };
  const now = Date.parse('2026-12-11T00:00:00Z');
  const promises = Array.from({ length: 7 }, (_, i) => ({ what: `承诺${i}`, owner: '刘静', due_at: '2026-11-21T00:00:00Z', overdue: true }));

  it('三个问题、口径、前 5 条承诺（逾期天数扣 7 天宽限）、其余条数按接口总数', () => {
    const list = buildBringList(audit, promises, 220, now);
    expect(list.audience).toBe('汇报对象');
    expect(list.questions).toEqual(['Q1', 'Q2', 'Q3']);
    expect(list.promises).toHaveLength(5);
    expect(list.promises[0].note).toBe('逾期 13 天');
    expect(list.promisesMore).toBe(215);
  });

  it('复制文本含各段标题', () => {
    const md = bringListMarkdown(buildBringList(audit, promises.slice(0, 2), 2, now));
    expect(md).toContain('# 下次董事会带什么');
    expect(md).toContain('## 必须答得上的三个问题');
    expect(md).toContain('- **代发试点**：之前说「上半年铺开」，现在「还在谈」');
    expect(md).toContain('## 要交代的承诺');
    expect(md).not.toContain('另有');
    expect(md).toContain('> 时间表谁定的？');
  });

  it('没有审查也能出承诺部分', () => {
    const list = buildBringList(null, promises.slice(0, 1), 1, now);
    expect(list.headline).toBeNull();
    expect(list.promises).toHaveLength(1);
  });
});

describe('口径 vs 现实时间线', () => {
  const mismatches = [
    { topic: '代发试点', saidBefore: '上半年铺开', realityNow: '还在谈' },
    { topic: '进京露出', saidBefore: '已锁定', realityNow: '未定' },
  ];
  const findings = [
    {
      kind: 'said_vs_reality_gap', severity: 'high' as const, text: '「代发试点」：之前说…',
      evidence: [
        { meetingId: 'm1', title: '周例会', date: '2026-12-10', note: '现在：还在谈' }, // 旧结果：靠 note 前缀
        { assetId: 'a1', title: '发言提纲', date: '2026-12-01', side: 'said' as const },
        { assetId: 'a2', title: '无日期', date: '', side: 'said' as const },
      ],
    },
    { kind: 'overdue_commitments', severity: 'high' as const, text: '6 条逾期', evidence: [] },
  ];

  it('按话题配对，判断边（side 优先，旧结果看 note），丢掉无日期来源，按时间排序；没有来源的话题不出行', () => {
    const rows = buildTimelineRows(mismatches, findings);
    expect(rows).toHaveLength(1);
    expect(rows[0].topic).toBe('代发试点');
    expect(rows[0].points.map((p) => [p.side, p.date, p.href])).toEqual([
      ['said', '2026-12-01', '/assets/a1'],
      ['reality', '2026-12-10', '/meeting/m1/a'],
    ]);
  });

  it('配对后其余发现留在 others', () => {
    const { cards, others } = pairMismatches(mismatches, findings);
    expect(cards[0].finding?.kind).toBe('said_vs_reality_gap');
    expect(cards[1].finding).toBeUndefined();
    expect(others.map((f) => f.kind)).toEqual(['overdue_commitments']);
  });
});
