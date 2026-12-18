import { expect, it, vi } from 'vitest';
import {
  readSnapshotWork,
  snapshotStudy,
  type SnapshotInput,
} from '../../../scripts/knowledge/meeting-snapshot-work.js';

function cohort(): SnapshotInput {
  const workspace = 'w';
  const docs = ['甲', '乙', '丙'].map((id, i) => ({
    workspace,
    id,
    day: '2026-02-0' + (i + 1),
    when: String(1 + 2 * i),
    text: (i === 2 ? '' : '东岭项目讨论。东岭项目决定。') + id + '安排闸门水压试验。\n\n单独检查防洪标尺。',
  }));
  const records = docs.map((d, i) => ({
    workspace,
    meeting: d.id,
    at: String(2 + 2 * i),
    first: true,
    last: true,
    run: d.id,
    source: i === 0 ? ('legacy' as const) : ('stage' as const),
    actions: [(i === 2 ? '' : '东岭项目') + '安排闸门水压试验'],
    claims: [(i === 2 ? '' : '东岭项目') + '检查防洪标尺'],
  }));
  return {
    workspace,
    docs,
    catalog: [{ workspace, id: 's', name: '东岭项目', kind: 'project', status: 'active', createdAt: '0' }],
    records,
    refs: [{ meetingId: '丙', kind: 'project', scopeId: 's' }],
    deny: new Set(),
    facts: [],
    base: { first: [], back: [] },
  };
}
it('can find an unnamed meeting from two named independent sources and two distinct work details', () => {
  const r = snapshotStudy(cohort());
  expect(r.first).toMatchObject({
    legacy: 1,
    stage: 2,
    named: { gain: { covered: 2 } },
    two: { gain: { covered: 1, project: { hit: 1 } } },
  });
  expect(JSON.stringify(r)).not.toMatch(/东岭|标尺|甲|乙|丙/);
});
it.each([
  'other',
  'copy',
  'sameDay',
  'late',
  'duplicate',
  'notYetNamed',
  'exclusion',
  'archived',
  'hiddenSpeech',
  'wrongRun',
  'identical',
])('rejects %s support', (mode) => {
  const c = cohort();
  if (mode === 'other') c.records[0].workspace = 'x';
  if (mode === 'copy') c.docs[0].family = c.docs[1].family = 'version';
  if (mode === 'sameDay') c.docs[0].day = c.docs[2].day;
  if (mode === 'late') c.records[0].at = c.docs[2].when;
  if (mode === 'duplicate') c.records.push(c.records[0]);
  if (mode === 'notYetNamed') c.catalog[0].createdAt = '3';
  if (mode === 'exclusion') c.deny = new Set(['甲:s']);
  if (mode === 'archived') c.catalog[0].status = 'archived';
  if (mode === 'hiddenSpeech') c.docs[0].text = c.docs[0].text.replace('防洪标尺', '<!--防洪标尺-->');
  if (mode === 'wrongRun') c.records[0].first = false;
  if (mode === 'identical') c.records[0].claims = c.records[0].actions;
  expect(snapshotStudy(c).first.two.gain.covered).toBe(0);
});
it('uses a same-run Stage fact grounded at its original turn, not another analysis', () => {
  const c = cohort();
  c.records[2].claims = [];
  const f = {
    workspaceId: 'w',
    meetingId: '丙',
    id: 'f',
    subject: '小组',
    predicate: '检查',
    object: '防洪标尺',
    quote: '单独检查防洪标尺',
    turns: [2],
    createdAt: '6',
    runId: '丙',
  };
  c.facts = [f];
  expect(snapshotStudy(c).first.two.gain.covered).toBe(1);
  const original = c.docs[2].text;
  c.docs[2].text = '<!-- 记录说明 -->\n\n' + original;
  c.facts = [{ ...f, turns: [3] }];
  expect(snapshotStudy(c).first.two.gain.covered).toBe(1);
  c.facts = [f];
  expect(snapshotStudy(c).first.two.gain.covered).toBe(0);
  c.docs[2].text = original;
  for (const patch of [
    { workspaceId: 'x' },
    { turns: [1] },
    { runId: '甲' },
    { createdAt: '7' },
    { quote: '编造的内容' },
  ]) {
    c.facts = [{ ...f, ...patch }];
    expect(snapshotStudy(c).first.two.gain.covered).toBe(0);
  }
});
it('does not use work details found only in the generated summary as original speech', () => {
  const c = cohort();
  c.docs[2].text = [
    'Get达人',
    '📑 智能总结',
    c.docs[2].text,
    '原文',
    '🟢 说话人1 [00:00:03] 另行安排明天的讨论。\n🟣 说话人2 [00:00:12] 我去预订会议室。',
  ].join('\n\n');
  expect(snapshotStudy(c).first.two.gain.covered).toBe(0);
});
it('never counts a pre-existing choice as an incremental discovery or trains on reference labels', () => {
  const c = cohort();
  c.refs = [];
  expect(snapshotStudy(c).first.two.gain.project.unknown).toBe(1);
  c.base.first.push({ meeting: '丙', scope: 's' });
  expect(snapshotStudy(c).first.two.gain.covered).toBe(0);
});
it('never promotes a reference or a contested project even with two lexical votes', () => {
  const c = cohort();
  c.docs[0].text += '仅供参考东岭项目。';
  expect(snapshotStudy(c).first.two.gain.covered).toBe(0);
  c.docs[0].text = '东岭项目南湾项目。南湾项目东岭项目。安排闸门水压试验。\n\n单独检查防洪标尺。';
  c.records[0].claims.push('南湾项目检查防洪标尺');
  c.records[0].actions.push('南湾项目安排闸门水压试验');
  c.catalog.push({ ...c.catalog[0], name: '南湾项目', id: 'q' });
  expect(snapshotStudy(c).first.two.gain.covered).toBe(0);
});
it('selects runs before looking for retained snapshots and restricts old rows to visible local nodes', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readSnapshotWork(db, '', []);
  expect(db.query).not.toHaveBeenCalled();
  await readSnapshotWork(db, 'w', ['a']);
  const [sql, params] = db.query.mock.calls[0];
  expect(params).toEqual(['w', ['a']]);
  for (const x of [
    'r.workspace_id=$1',
    'v.workspace_id=$1',
    'a.workspace_id=$1',
    'a.is_hidden IS NOT TRUE',
    'a.is_deleted IS NOT TRUE',
    'v.run_id=r.id',
    'v.scope_id=r.scope_id',
    'v.created_at<=r.finished_at',
    'n.workspace_id=$1',
    'n.retracted_at IS NULL',
    'n.confidentiality',
    'n.node_status',
    'row_number()',
    '_generated,runId',
  ])
    expect(sql).toContain(x);
  expect(sql).not.toMatch(/scope_members|risks|linked_meeting_ids|open_questions/);
});

it('checks availability of source feedback only after matching the two work views', () => {
  const c = cohort();
  c.docs[1].text = '无关内容';
  c.refs.push({ meetingId: '甲', kind: 'project', scopeId: 's', boundAt: '4' });
  const run = () => snapshotStudy(c).first;
  expect(run().history.gain.project.hit).toBe(1);
  expect(run().stageOnly.gain.covered).toBe(0);
  c.refs[1].boundAt = '5';
  expect(run().history.gain.covered).toBe(0);
  expect(run().retrospective?.gain.project.hit).toBe(1);
  c.refs[1].boundAt = '4';
  c.refs.pop();
  expect(run().history.gain.covered).toBe(0);
});
it('does not break a source tie by inspecting the available project labels', () => {
  const c = cohort();
  c.refs.push({ meetingId: '甲', kind: 'project', scopeId: 's', boundAt: '4' });
  expect(snapshotStudy(c).first.history.gain.covered).toBe(0);
});
it('requires agreement from independent families and removes the target family before using feedback', () => {
  const c = cohort();
  c.docs[0].text += '新增检验规范。';
  c.records[0].actions.push('新增检验规范');
  c.refs.push(
    { meetingId: '甲', kind: 'project', scopeId: 's', boundAt: '4' },
    { meetingId: '乙', kind: 'project', scopeId: 's', boundAt: '4' },
  );
  const run = () => snapshotStudy(c).first;
  expect(run().independent.gain.project.hit).toBe(1);
  c.docs[0].family = c.docs[2].family = 'family';
  expect(run().independent.gain.covered).toBe(0);
});

it('does not select an arbitrary equally similar version of the same source', () => {
  const c = cohort();
  c.docs[0].family = c.docs[1].family = 'duplicate';
  c.refs.push({ meetingId: '甲', kind: 'project', scopeId: 's', boundAt: '4' });
  expect(snapshotStudy(c).first.history.gain.covered).toBe(0);
  c.records.reverse();
  c.docs.reverse();
  expect(snapshotStudy(c).first.history.gain.covered).toBe(0);
});
