import { describe, expect, it } from 'vitest';
import { issueCard } from '../../src/modules/research-products/delivery.js';

function runOf(kind: 'topics' | 'daily' | 'study', result: Record<string, unknown>) {
  return {
    workspace_id: 'ws-1',
    kind,
    product: 'learning',
    issue_date: '2026-12-09',
    input: { evidence: [{ id: 'e1' }, { id: 'e2' }] },
    result,
  } as unknown as Parameters<typeof issueCard>[0];
}

describe('issueCard 结构化卡片', () => {
  it('选题单：紫色头部、层级徽章、责任/行动双栏、观察项 note、宽屏', () => {
    const card = issueCard(
      runOf('topics', {
        topics: [
          { tier: '加速趋势', title: '通知存款退场', mechanism: '利率管理规定生效', responsible: '计财部', action: '盘活类活期余额' },
          { tier: '前瞻', title: '理财自律准则', mechanism: '季度新品上限', responsible: '财富管理部', action: '观察货架结构' },
        ],
        rejected: [{ title: 'x' }, { title: 'y' }],
      }),
      '99wiki',
    ) as any;
    expect(card.msg_type).toBe('interactive');
    expect(card.card.config.wide_screen_mode).toBe(true);
    expect(card.card.header.template).toBe('violet');
    expect(card.card.header.title.content).toContain('🧭');
    expect(card.card.header.title.content).toContain('99wiki');
    expect(card.card.header.title.content).toContain('2026-12-09');
    expect(card.card.header.title.content).not.toContain('GMT');
    const joined = JSON.stringify(card.card.elements);
    expect(joined).toContain('📈');
    expect(joined).toContain('🔭');
    expect(joined).toContain('责任部门');
    expect(joined).toContain('行动与验证');
    expect(joined).toContain('另有 2 项候选继续观察');
    expect(joined).toContain('入选 2 题');
    expect(joined).toContain('密级：内部');
  });

  it('日报：蓝色头部、关键数双栏、栏目分块、启示编号', () => {
    const card = issueCard(
      runOf('daily', {
        dateNote: '隔夜利率下行',
        keyData: [{ label: 'DR007', value: '1.52%' }],
        sections: [{ title: '监管动态', items: [{ title: '并购贷款办法', fact: '发布', interpretation: '拓宽并购融资' }] }],
        insights: [{ text: '关注负债成本' }],
        gaps: ['一处待核'],
      }),
      '99wiki',
    ) as any;
    expect(card.card.header.template).toBe('blue');
    expect(card.card.header.title.content).toContain('📊');
    const joined = JSON.stringify(card.card.elements);
    expect(joined).toContain('DR007');
    expect(joined).toContain('▍监管动态');
    expect(joined).toContain('💡 对我行启示');
    expect(joined).toContain('待核缺口 1 项');
  });

  it('专题：青色头部、标题与摘要', () => {
    const card = issueCard(
      runOf('study', { draft: { title: '某专题', summary: { text: '综述要点' } }, reviews: [{}] }),
      '99wiki',
    ) as any;
    expect(card.card.header.template).toBe('turquoise');
    expect(card.card.header.title.content).toContain('📑');
    expect(JSON.stringify(card.card.elements)).toContain('某专题');
    expect(JSON.stringify(card.card.elements)).toContain('蓝军评审 1 轮');
  });
});
