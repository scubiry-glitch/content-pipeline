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
