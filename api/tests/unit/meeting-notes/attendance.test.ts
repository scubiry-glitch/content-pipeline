import { expect, it } from 'vitest';
import { extract, promote, audit, sibling } from '../../../src/modules/meeting-notes/runs/staged/attendance.js';
const source =
  '> 来源：录音。参会：刘林（产品）、王林、陈阳团队等。\n行动项：孙强联系李涛\n我是测试公司产品付小寒，您好。\n刚才董院长提到。';
const names = (s: string) => extract(s).map((x) => x.name);
it('reads the complete list, roles, introduction and address', () => {
  expect(names(source)).toEqual(['刘林', '王林', '陈阳团队', '付小寒', '董院长']);
  expect(names('- **参会人**：张山、李林、赵丹、周平、吴明')).toHaveLength(5);
});
it('does not infer invitees, absent people or roles as individuals', () => {
  expect(names('拟参会：王林\n参会：李涛（缺席）、张总（请假）\n我是产品经理。')).toEqual([]);
});
it('preserves reviewed names, suppresses rejected and tracks every candidate', () => {
  const input = {
    source,
    previous: [{ id: 'a', name: '旧名' }],
    protected: true,
    rejected: ['王林'],
    generated: [{ id: 'b', name: '机主' }],
    proposals: ['孙强', '董院长'],
  };
  const p = promote(input);
  expect(p.people.map((x) => x.name)).toEqual(['旧名', '刘林', '陈阳团队', '付小寒', '董院长']);
  expect(p.receipts.map((x) => x.reason)).toContain('rejected');
  expect(p.receipts.map((x) => x.reason)).toContain('unsupported');
  expect(promote({ ...input, previous: p.people }).people).toEqual(p.people);
});
it('detects conflicting aliases and missing speakers', () => {
  const p = promote({ source: '参会：刘林、王林', confirmed: [{ id: '1', raw_label: '王林', name: '刘林' }] });
  expect(p.people).toHaveLength(1);
  expect(p.receipts.some((x) => x.reason === 'alias_conflict')).toBe(true);
  expect(audit(source, [], [{ label: '说话人1', chars: 200 }])).toContain('missing_attendee');
});
it('shares attendance only for same workspace and event', () => {
  const a = { workspace: 'w', event: 'e', source };
  expect(sibling(a, { ...a, workspace: 'x' })).toEqual([]);
  expect(sibling(a, { ...a, event: '' })).toEqual([]);
  expect(sibling(a, a).map((x) => x.name)).toEqual(['刘林', '王林', '陈阳团队', '付小寒']);
});
import { repairAttendance } from '../../../src/modules/meeting-notes/runs/staged/attendanceWorker.js';
it('sends only a roster patch and refuses stale work', async () => {
  const sql: string[] = [];
  const db = {
    query: async (s: string) => {
      sql.push(s);
      return {
        rows: s.startsWith('SELECT a.id')
          ? [{ id: 'm', content: source, metadata: { participants: [] }, version: 'old', reviews: [], peers: [] }]
          : [],
      };
    },
  };
  const res = await repairAttendance(db as any, 'w', true);
  expect(res.stale).toBe(1);
  expect(sql.at(-1)).toContain('workspace_id');
  expect(sql.at(-1)).not.toContain("'{analysis}'");
});
import { batchAttendance } from '../../../src/modules/meeting-notes/runs/staged/attendance.js';
it('localizes candidates to the original line without assigning the entire channel', () => {
  const p = batchAttendance({
    source,
    proposals: ['付小寒（产品）', '孙强'],
    speakers: [{ label: '1fan', chars: 300 }],
  });
  expect(p.people.find((x) => x.name === '付小寒')?.id).toMatch(/^local:/);
  expect(p.receipts.find((x) => x.name === '孙强')?.reason).toBe('unsupported');
  expect(p.people.some((x) => x.name === '1fan')).toBe(false);
});
it('refuses unsupported introductions or negative context', () => {
  expect(names('我是白挂，知道吗？\n我是史金哥，请把我当作客户。\n不是，我是彭博。')).toEqual([]);
});
import { reviewedNames } from '../../../src/modules/meeting-notes/runs/staged/attendanceWorker.js';
it('preserves the manual delta on a second rerun without locking generated entries', () => {
  const manual = { id: 'm', name: '校对名' },
    generated = { id: 'g', name: '生成名' };
  const plan = promote({ previous: [manual], protected: true, source: '', generated: [generated] });
  expect(
    reviewedNames({
      participants: plan.people,
      analysis: { participants: plan.people, attendanceReceipts: plan.receipts },
    }),
  ).toEqual([manual]);
});
it('resolves a numbered introduction to its local turn without creating a second speaker', () => {
  const p = promote({ source: '说话人1：大家好，我叫李涛。', generated: [{ name: '说话人1', id: 's1' }] });
  expect(p.people).toMatchObject([{ id: 's1', name: '李涛', rawLabel: '说话人1' }]);
});
it('does not bind a mixed channel to either introduction', () => {
  const p = promote({
    source: '说话人1：我叫李涛。\n说话人1：我叫张林。',
    generated: [{ name: '说话人1', id: 's1' }],
  });
  expect(p.people[0].name).toBe('说话人1');
  expect(p.receipts.some((x) => x.reason === 'mixed_channel')).toBe(true);
});
it('does not infer presence solely from resolving a task recipient', () => {
  const input = { source: '会后联系李涛', confirmed: [{ id: '1', name: '李涛', raw_label: '李涛' }] };
  expect(promote(input).people).toEqual([]);
  expect(promote({ ...input, source: '参会：李涛' }).people[0].id).toBe('1');
});
it('does not reintroduce a name with an account suffix or replace a prior binding', () => {
  const previous = [{ id: '1', name: '李涛' }];
  const plan = batchAttendance({
    source: '李涛(小李)(00:00:00):',
    previous,
    speakers: [{ label: '李涛(小李)', chars: 120 }],
    proposals: ['李涛(小李)'],
  });
  expect(plan.people).toEqual(previous);
});
import { affectedReferences } from '../../../src/modules/meeting-notes/runs/staged/attendanceWorker.js';
it('flags references to participants that would disappear', () => {
  expect(
    affectedReferences(
      {
        tension: [{ between: ['x', 'y'] }],
        summary: { actionItems: [{ owner: '李涛' }] },
        newCognition: [{ who: 'x' }],
      },
      [{ id: 'x', name: '李涛' }],
      [],
    ),
  ).toEqual(['tension', 'newCognition', 'actionItems']);
});
it('does not carry a prior source correction into replacement text',()=>{
 const person={id:'local:x',name:'李涛'};
 expect(reviewedNames({participants:[person],rosterReview20261213:{sourceHash:'before'}},'after')).toEqual([]);
});
