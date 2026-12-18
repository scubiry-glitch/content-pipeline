import { expect, it, vi } from 'vitest';
import { readLineExecution } from '../../../src/modules/content-library/views/storylineBoard.js';
import { lineId } from '../../../src/modules/content-library/storylines/identity.js';
import type { KnowledgeProjection } from '../../../src/modules/content-library/views/projection.js';

const read = vi.hoisted(() => vi.fn());
vi.mock('../../../src/modules/meeting-notes/index.js', () => ({ readStorylineLedger: read, readIssueLinks: vi.fn(), readBusinessRelations: vi.fn() }));
const db = { query: vi.fn(async () => ({ rows: [{ id: 'm' }] })) };
const nodes = ['a','b'].map(id => ({ kind: 'meeting_signal', signalType: 'decision', id, meetingId: 'm', origins: ['split'] }));
const projection = {
  nodes, lines: nodes.map(n => ({ key: n.id, label: n.id, lineId: lineId('ws', n.id), members: [n] })),
  aliases: new Map([['old', 'a']]), meta: (members: unknown[]) => ({ count: members.length }),
} as unknown as KnowledgeProjection;

it('单条执行只读当前线和关联履约，不泄漏其他线、总计或未归线内容', async () => {
  read.mockResolvedValue([
    ...nodes.map(n => ({ id: n.id, kind: 'decision', meetingId: 'm', text: '决定' + n.id })),
    { kind: 'commitment', id: 'c', text: '交付报告', implements: 'a' },
    { kind: 'risk', id: 'r', text: '未归线风险' },
  ]);
  for (const ref of ['a', lineId('ws', 'a'), 'old']) {
    const result = await readLineExecution(db as never, 'ws', projection, ref, { scopeId: 'scope' });
    expect(result?.data).toMatchObject({ line: { key: 'a', sourceCount: 2 } });
    expect(JSON.stringify(result)).toContain('交付报告');
    expect(JSON.stringify(result)).not.toMatch(/决定b|未归线风险|unassigned|totals|profiles/);
    expect(read).toHaveBeenLastCalledWith(db, 'ws', 'scope');
  }
});
it('没有执行记录、已拆分和不可见的线分别处理，不能回落到首条', async () => {
  read.mockResolvedValue([{ id: 'b', kind: 'decision', meetingId: 'm', text: '另一条' }]);
  expect((await readLineExecution(db as never, 'ws', projection, 'a', {}))?.data).toMatchObject({ line: null });
  expect((await readLineExecution(db as never, 'ws', projection, 'split', {}))?.data).toMatchObject({ choices: ['a','b'] });
  expect(await readLineExecution(db as never, 'ws', projection, 'missing', {})).toBeUndefined();
});
