import { describe, it, expect, vi } from 'vitest';
import { computeTensions } from '../../../src/modules/meeting-notes/axes/tension/tensionComputer.js';
import { withTensionDisplayParties } from '../../../src/modules/meeting-notes/l3/meetingViewRows.js';

function makeDeps(llmResponse: string) {
  const query = vi.fn(async (sql: string) => {
    if (/FROM assets/i.test(sql)) return { rows: [{ id: 'm1', title: 't', content: 'c', metadata: {} }] };
    return { rows: [{ id: 'row1' }] };
  });
  const deps: any = {
    db: { query },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue(llmResponse) },
    embedding: { embed: vi.fn(), embedBatch: vi.fn() },
    expertApplication: { resolveForMeetingKind: vi.fn(() => null), shouldSkipExpertAnalysis: vi.fn(() => false) },
  };
  return { deps, query };
}

describe('tension · roster', () => {
  it('确认姓名后仍按录音标签和原文轮次展示引文', async () => {
    const card = { id: 't1', topic: '材料交付', between: ['person-a', 'person-b'], moments: [
      { who: 'person-a', turn: 1, quote: '建议在本月先交一份样稿。' },
      { who: 'person-b', turn: 2, quote: '需要收到反馈以后再定稿。' },
      { who: 'person-a', turn: 2, quote: '需要收到反馈以后再定稿。' },
    ] };
    const page = { run: 'r1', cards: [card], roster: [
      { id: 'person-a', name: '甲组代表', rawLabel: '松石' }, { id: 'person-b', name: '乙组代表' },
    ], content: '松石(00:00:01):\n建议在本月先交一份样稿。\n\n乙组代表(00:00:08):\n需要收到反馈以后再定稿。' };
    const binding = { raw_label: '松石', id: 'person-a', name: '甲组代表' };
    const db = { query: async (sql: string) => ({rows: sql.includes('FROM assets') ? [page] : [binding]}) };
    const axis = { stage_run: page.run, stage_card: card.id, topic: card.topic,
      between_ids: ['person-a'], between_names: ['甲组代表'], moments: [] };
    const view = async () => (await withTensionDisplayParties(db, 'm1', [axis]))[0];
    expect((await view()).display_moments?.map(({who, turn}: any) => [who, turn])).toEqual([['person-a', 1], ['person-b', 2]]);
    binding.id = 'different-person';
    expect((await view()).display_moments).toBeUndefined();
    binding.id = 'person-a';
    page.content += '\n\n甲组代表(00:00:18):\n另一项材料明天交付。';
    expect((await view()).display_moments).toBeUndefined();
  });
  it('从本次原文的唯一花名和会内账号恢复各自的引文，拒绝错引、重名和错版本', async () => {
    const content = '林明(小林)(00:01:02):\n我建议在本月先试点。\n\n801-云厅(00:01:11):\n我希望等采购完成再开通。';
    const card = { id: 'T1', topic: '试点的采购流程', between: ['global-1', '801-云厅'], moments: [
      '小林：我希望等采购完成再开通。', '小林：我建议在本月先试点。', '801-云厅：我希望等采购完成再开通。',
    ] };
    const page = { run: 'r1', cards: [card], roster: [{ id: 'p9', name: '林明(小林)' }], content };
    const db = { query: async (sql: string) => ({ rows: sql.includes('FROM assets') ? [page] : [] }) };
    const axis = { stage_run: 'r1', stage_card: 'T1', topic: card.topic, between_ids: ['global-1'], between_names: ['小林'], moments: [] };
    const view = async (row = axis) => (await withTensionDisplayParties(db, 'm', [row]))[0];
    const result = await view();
    expect(result.between_ids).toEqual(['global-1']);
    expect(result.display_between).toEqual(['global-1','801-云厅']);
    expect(result.moments).toEqual(axis.moments);
    expect(result.display_moments.map((q: any) => [q.who, q.turn])).toEqual([['global-1',1],['801-云厅',2]]);
    card.between.pop();
    const recorded = { ...axis, stage_parties: [{ name:'小林',personId:'global-1' },{ name:'801-云厅',personId:null }] };
    expect((await view(recorded)).display_between).toEqual(['global-1','801-云厅']);
    card.between.push('801-云厅');
    expect((await view({ ...axis, stage_run: 'old' })).display_between).toEqual(['global-1']);
    page.content += '\n\n林书(小林)(00:01:28):\n另外一场试点下周讨论。';
    expect((await view()).display_between).toEqual(['global-1']);
    page.content = content;
    card.moments.pop();
    expect((await view()).display_moments.map((q: any) => q.turn)).toEqual([1]);
    expect((await view()).display_between).toEqual(['global-1']);
  });
  it('只从同版本同卡补会内人物，保留跨会绑定及人工合并', async () => {
    const card = { id: 'T1', topic: '交付日期', between: ['安全负责人', '质量负责人'] };
    const page = { run: 'r1', cards: [card], roster: [{ id: 'p1', name: card.between[0] }, { id: 'p2', name: card.between[1] }] };
    const bindings = [{ raw_label: '质量负责人', id: 'global-2', name: '小周' }];
    const db = { query: async (sql: string) => ({ rows: sql.includes('FROM assets') ? [page] : bindings }) };
    const axis = { stage_run: 'r1', stage_card: 'T1', topic: card.topic, between_ids: [] as string[], moments: [] };
    const view = async (row: typeof axis) => (await withTensionDisplayParties(db, 'm1', [row]))[0];
    expect(await view(axis)).toEqual({ topic: card.topic, moments: [], between_ids: [], display_between: ['p1', 'p2'] });
    expect((await view({ ...axis, between_ids: ['global-2'] })).display_between).toEqual(['p1', 'global-2']);
    expect((await view({ ...axis, between_ids: ['unknown'] })).display_between).toEqual(['unknown']);
    expect((await view({ ...axis, stage_run: 'old' })).display_between).toEqual([]);
    expect((await view({ ...axis, topic: '预算' })).display_between).toEqual([]);
    page.cards.push(card);
    expect((await view(axis)).display_between).toEqual([]);
    page.cards.pop();
    bindings.push({ raw_label: '安全负责人', id: 'global-2', name: '小周' });
    expect((await view(axis)).display_between).toEqual([]);
  });
  it('循环内每个 participant 走 roster，命不中不造人', async () => {
    const { deps, query } = makeDeps(JSON.stringify([{ between: ['张三', '陌生人'], topic: 't', summary: 's' }]));
    const roster = { resolveAsync: vi.fn(async (n: string) => (n === '张三' ? 'mp-a' : null)) } as any;
    await computeTensions(deps, { meetingId: 'm1', personRoster: roster });
    expect(roster.resolveAsync).toHaveBeenCalledWith('张三');
    expect(roster.resolveAsync).toHaveBeenCalledWith('陌生人');
    expect(query.mock.calls.some((c: any) => /INSERT INTO mn_people/i.test(c[0]))).toBe(false);
  });
});
