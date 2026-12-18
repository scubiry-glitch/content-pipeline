import { snapshotActions } from '../../../src/modules/meeting-notes/runs/staged/actionVersion.js';
import { followupReport } from '../../../scripts/knowledge/meeting-followup.js';
import {
  assignmentReport,
  type AssignmentInput,
} from '../../../scripts/knowledge/meeting-assignment-control.js';
import {
  materialReport,
  readCitations,
  type Citation,
} from '../../../scripts/knowledge/meeting-reference-sources.js';
import { expect, it } from 'vitest';
import { actionControl, pairSpeech, type Study } from '../../../scripts/knowledge/meeting-action-control.js';

const workspace = 'w',
  quote = '决定审核消防设备安装清单',
  other = '下个月的节日聚餐安排在临江饭店包间';
const first = { workspace, meeting: 'a', at: '13', runId: 'r', first: true, last: true };
const action = {
  workspace,
  meeting: 'a',
  key: 'mn.decision:1',
  quote,
  turns: [1],
  statement: quote,
  created: '11',
  changed: '12',
};
const doc = { workspace, id: 'a', family: 'one', when: '10', text: quote + '。\n\n' + other + '。' };
const target = { ...doc, id: 'b', family: 'two', when: '20', text: '今天查完了消防设备安装清单，等复审。' };
const catalog = {
  workspace,
  id: 'p',
  name: '机房改造',
  kind: 'project' as const,
  status: 'active',
  createdAt: '01',
};
const ref = { kind: 'project', scopeId: 'p', meetingId: 'a', boundAt: '14' };
function sample(): Study {
  return {
    workspace,
    docs: [{ ...doc }, { ...target }],
    catalog: [{ ...catalog }],
    runs: [{ ...first }],
    actions: [{ ...action }],
    triggers: new Set(['b']),
    base: { first: [], back: [] },
  };
}
const grade = (x: Study, refs = [ref], veto: string[] = []) =>
  actionControl(x, async () => ({ refs, deny: new Set(veto) }));

it('pairs a located quote with equally long non-action speech in that source', () => {
  const x = sample();
  const pairs = pairSpeech(x, true);
  expect(pairs).toHaveLength(1);
  expect(pairs[0].example).toBe(quote);
  expect(pairs[0].control).toHaveLength(quote.length);
  expect(other).toContain(pairs[0].control);
  x.actions.push({ ...action, key: 'mn.commitment:2', turns: [2], quote: other });
  expect(pairSpeech(x, true)).toEqual([]);
});
it.each([
  { workspace: 'other' },
  { turns: [2] },
  { created: '09' },
  { changed: '15' },
  { changed: '10' },
  { quote: '无来源的原文片段' },
  { statement: '' },
])('rejects mismatched or stale activity %j', (p) => {
  const x = sample();
  Object.assign(x.actions[0], p);
  expect(pairSpeech(x, true)).toEqual([]);
});
it('requires an authenticated version if a manifest exists, and rejects duplicate runs', () => {
  const x = sample();
  x.runs[0].actionVersions = [];
  expect(pairSpeech(x, true)).toEqual([]);
  x.runs = [first, { ...first, runId: 'r2' }];
  expect(pairSpeech(x, false)).toEqual([]);
});
it('rejects a hidden control and quote', () => {
  const x = sample();
  x.docs[0].text = quote + '。\n\n<!--' + other + '-->';
  expect(pairSpeech(x, true)).toEqual([]);
  x.docs[0].text = '<!--' + quote + '-->\n\n' + other;
  expect(pairSpeech(x, true)).toEqual([]);
});
it('separates background, action and the paired difference without exposing text', async () => {
  const x = sample();
  const r = await grade(x);
  expect(r.first.action.gain.project.unknown).toBe(1);
  expect(r.first.control.gain.covered).toBe(0);
  expect(r.first.difference.gain.covered).toBe(1);
  expect(r.first.repeated.gain.covered).toBe(0);
  expect(r.first.confirmedMisbindings).toBeNull();
  expect(JSON.stringify(r)).not.toContain(quote);
  x.docs[1].text = '下个月的节日聚餐安排改到晚上。';
  const b = await grade(x);
  expect(b.first.control.gain.covered).toBe(1);
  expect(b.first.difference.gain.covered).toBe(0);
});
it.each([
  { family: 'one' },
  { workspace: 'foreign' },
  { text: quote },
  { text: '<!--消防设备安装清单-->' },
  { text: '比如消防设备安装清单' },
])('does not learn from a sibling, invisible or echoed evidence %j', async (p) => {
  const x = sample();
  Object.assign(x.docs[1], p);
  expect((await grade(x)).back.action.gain.covered).toBe(0);
});
it('does not admit a source at or after arrival, or use late bindings, catalogs or triggers', async () => {
  const x = sample();
  const later = await grade(x, [{ ...ref, boundAt: '20' }]);
  expect(later.first.action.gain.covered).toBe(0);
  expect(later.back.action.gain.covered).toBe(1);
  x.runs[0].at = '20';
  expect((await grade(x)).first.action.gain.covered).toBe(0);
  x.runs[0].at = '13';
  x.catalog[0].createdAt = '20';
  expect((await grade(x)).first.action.gain.covered).toBe(0);
  x.catalog[0].createdAt = '01';
  x.triggers = new Set();
  expect((await grade(x)).first.action.gain.covered).toBe(0);
});
it('keeps labels out of retrieval and applies the target veto only to the frozen choice', async () => {
  const x = sample();
  const r = await actionControl(x, async () => {
    x.docs[1].text = other;
    return { refs: [ref], deny: new Set(['b:p']) };
  });
  expect(r.first.action.veto).toBe(1);
  expect(r.first.action.total).toBe(0);
  expect((await grade(sample(), [ref], ['a:p'])).back.action.total).toBe(0);
});
function two() {
  const x = sample();
  x.docs.push({ ...doc, id: 'c', family: 'three' });
  x.actions.push({ ...action, meeting: 'c' });
  x.runs.push({ ...first, meeting: 'c' });
  return x;
}
it('requires distinct source families, not two records, to replicate an advantage', async () => {
  const x = two(),
    refs = [ref, { ...ref, meetingId: 'c' }, { ...ref, meetingId: 'b' }];
  const r = await grade(x, refs);
  expect(r.first.repeated.gain.project.hit).toBe(1);
  x.docs.reverse();
  x.actions.reverse();
  expect(await grade(x, refs.reverse())).toEqual(r);
  x.docs[0].family = 'one';
  expect((await grade(x, refs)).first.repeated.gain.covered).toBe(0);
});
it('abstains for competing ties and mixed project origins, even after target veto', async () => {
  const x = two();
  x.catalog.push({ ...catalog, id: 'q' });
  const conflict = { ...ref, meetingId: 'c', scopeId: 'q' };
  expect((await grade(x, [ref, conflict], ['b:q'])).first.difference.total).toBe(0);
  expect((await grade(x, [ref, { ...conflict, meetingId: 'a' }])).first.action.total).toBe(0);
});
it('does not fill a vetoed baseline or count a difference as an adjudicated error', async () => {
  const x = sample();
  x.catalog.push({ ...catalog, id: 'q' });
  x.base.first.push({ meeting: 'b', scope: 'q' });
  const r = await grade(x, [ref, { ...ref, meetingId: 'b', scopeId: 'q' }], ['b:q']);
  expect(r.first.action.total).toBe(0);
  expect(
    (await grade(sampleWithQ(), [ref, { ...ref, meetingId: 'b', scopeId: 'q' }])).back.action.gain.project
      .conflict,
  ).toBe(1);
  function sampleWithQ() {
    const a = sample();
    a.catalog.push({ ...catalog, id: 'q' });
    return a;
  }
});
it('does not lend a sibling binding to an unbound source or use a family with contradictory labels', async () => {
  const x = two();
  x.docs[2].family = 'one';
  x.runs.pop();
  x.catalog.push({ ...catalog, id: 'q' });
  expect((await grade(x, [{ ...ref, meetingId: 'c' }])).first.action.total).toBe(0);
  expect((await grade(x, [ref, { ...ref, meetingId: 'c', scopeId: 'q' }])).first.action.total).toBe(0);
});
it('counts both compatible projects separately from two misses when independent arms differ', async () => {
  const x = two();
  x.catalog.push({ ...catalog, id: 'q' });
  const bg = '华南港口货运物流结算合同审批';
  x.docs[2].text = '确定明天核对机房场地租金。\n\n' + bg;
  x.actions[1].quote = '确定明天核对机房场地租金';
  x.docs[1].text += '。华南港口货运物流需要开票。';
  const refs = [ref, { ...ref, meetingId: 'c', scopeId: 'q' }, { ...ref, meetingId: 'b' }];
  expect((await grade(x, refs)).first.overlap.actionOnlyHit).toBe(1);
  expect((await grade(x, [...refs, { ...ref, meetingId: 'b', scopeId: 'q' }])).first.overlap).toMatchObject({
    both: 1,
    neither: 0,
  });
});
it('isolates earlier imports whose analysis finishes during the target run without admitting later feedback', async () => {
  const x = sample();
  x.runs.push({ ...first, meeting: 'b', runId: 'b-run', at: '30' });
  x.runs[0].at = '24';
  const result = await grade(x);
  expect(result.first.action.total).toBe(0);
  expect(result.byCompletion.action.total).toBe(1);
  expect(result.byCompletion.added).toMatchObject({ available: 1, action: 1 });
  const delayed = await grade(x, [{ ...ref, boundAt: '21' }]);
  expect(delayed.byCompletion.action.total).toBe(0);
  expect(delayed.byCompletion.added).toMatchObject({ bindingLate: 1, atFinish: 1 });
  expect((await grade(x, [])).byCompletion.added).toMatchObject({ unbound: 1 });
  x.catalog[0].createdAt = '23';
  expect((await grade(x, [{ ...ref, boundAt: '24' }])).byCompletion.added).toMatchObject({
    directoryLate: 1,
    atFinish: 1,
  });
  x.catalog[0].createdAt = '01';
  x.runs[0].at = '30';
  expect((await grade(x)).byCompletion.action.total).toBe(0);
  x.runs[0].at = '24';
  x.runs.push({ ...first, meeting: 'b', runId: 'other', at: '27' });
  expect((await grade(x)).byCompletion.action.total).toBe(0);
});
it('cannot use a same-time intake or later import at completion', async () => {
  const x = sample();
  x.runs.push({ ...first, meeting: 'b', runId: 'target', at: '30' });
  x.runs[0].at = '28';
  x.docs[0].when = '20';
  x.actions[0].created = '23';
  x.actions[0].changed = '24';
  expect((await grade(x, [{ ...ref, boundAt: '21' }])).byCompletion.action.total).toBe(0);
  x.docs[0].when = '21';
  expect((await grade(x, [{ ...ref, boundAt: '22' }])).byCompletion.action.total).toBe(0);
});
it('checks actions against all shifted positions without using source bindings or future directory names', async () => {
  const x = sample();
  x.triggers = new Set(['a']);
  x.docs = x.docs.slice(0, 1);
  const text = Array.from({ length: 50 }, (_, i) => '下一轮讨论具体资料的核验事项' + i);
  text[8] = '机房改造的预算还在审批';
  text[9] = quote;
  text[10] = '核对机房改造交付时间';
  x.actions[0].turns = [10];
  x.docs[0].text = text.join('。\n\n');
  // Three equal alignments among 50 shifts fail the preselected 5% bound.
  expect((await grade(x, [])).first.local.focused.total).toBe(0);
  text.push(...Array.from({ length: 10 }, (_, i) => '补充议题' + i));
  x.docs[0].text = text.join('。\n\n');
  const r = await grade(x, []);
  expect(r.first.local.near.gain.project.unknown).toBe(1);
  expect(r.first.local.focused.gain.project.unknown).toBe(1);
  expect((await grade(x, [ref], ['a:p'])).first.local.focused.total).toBe(0);
  x.catalog[0].createdAt = '10';
  const cold = await grade(x);
  expect(cold.first.local.focused.total).toBe(0);
  expect(cold.back.local.focused.gain.project.hit).toBe(1);
  x.catalog[0].createdAt = '01';
  x.catalog.push({ ...catalog, id: 'q', kind: 'client' });
  expect((await grade(x)).first.local.near.total).toBe(0);
  x.catalog.pop();
  x.docs[0].text = text.map((t, i) => (i === 9 ? t : '机房改造' + t)).join('。\n\n');
  const broad = await grade(x);
  expect(broad.first.local.near.total).toBe(1);
  expect(broad.first.local.focused.total).toBe(0);
});
it('separates related-party and project counts and never promotes a target veto runner-up', async () => {
  const x = sample();
  x.triggers = new Set(['a']);
  x.docs = x.docs.slice(0, 1);
  x.catalog.push({ ...catalog, id: 'c', kind: 'client', name: '青禾集团' });
  x.docs[0].text = ['机房改造要青禾集团配合', quote, '青禾集团审核机房改造文件'].join('。\n\n');
  x.actions[0].turns = [2];
  const r = await grade(x, [], ['a:p']);
  expect(r.first.local.near.gain).toMatchObject({
    covered: 1,
    client: { unknown: 1 },
    project: { unknown: 0 },
  });
  expect(r.first.local.near.veto.project).toBe(1);
  expect(r.first.local.focused.total).toBe(0);
  x.docs[0].text += '。\n\n明确不属于机房改造，青禾集团不参与';
  expect((await grade(x, [])).first.local.near.total).toBe(0);
});

const citation: Citation = {
  workspace,
  id: 'doc',
  digest: 'sha',
  bodyHash: 'unique',
  at: '05',
  quote: '机房改造委托核查消防设备安装清单和急停开关。',
};
const material = (x: Study, docs = [citation], exclude: string[] = []) =>
  materialReport(x, docs, async () => ({ refs: [{ ...ref, meetingId: 'b' }], deny: new Set(exclude) }));
it('locates the same work in cited material, a previous action and new speech without any earlier meeting labels', async () => {
  const x = sample();
  x.triggers = new Set(['a', 'b']);
  const result = await material(x);
  expect(result.first.direct.gain.project.hit).toBe(1);
  expect(result.first.action.gain.project.unknown).toBe(1);
  expect(result.first.peer.gain.project.hit).toBe(1);
  expect(result.first.peer.gain.covered).toBe(1);
  expect(JSON.stringify(result)).not.toContain('消防');
  x.docs[1].family = x.docs[0].family;
  expect((await material(x)).back.peer.gain.covered).toBe(0);
  x.docs[1].family = 'two';
  x.runs[0].at = '20';
  expect((await material(x)).first.peer.gain.covered).toBe(0);
  expect((await material(x)).back.peer.gain.covered).toBe(1);
});
it('rejects unavailable, copied, withdrawn or conflicting evidence before scoring', async () => {
  const x = sample();
  for (const docs of [
    [{ ...citation, workspace: 'w2' }],
    [{ ...citation, id: 'b' }],
    [{ ...citation, at: '' }],
    [{ ...citation, quote: '机房改造仅供参考，消防设备安装清单' }],
    [{ ...citation, quote: '机房改造<!--消防设备安装清单-->' }],
    [{ ...citation, quote: '机房改造。' + target.text }],
  ]) {
    expect((await material(x, docs)).back.direct.gain.project.hit).toBe(0);
  }
  const late = await material(x, [{ ...citation, at: '20' }]);
  expect(late.first.direct.gain.covered).toBe(0);
  expect(late.back.direct.gain.project.hit).toBe(1);
  x.catalog.push({ ...catalog, id: 'q', name: '工厂迁移' });
  const conflict = await material(
    x,
    [citation, { ...citation, id: 'doc2', digest: 'd2', quote: '工厂迁移合同附件含消防设备安装清单。' }],
    ['b:q'],
  );
  expect(conflict.first.direct.gain.covered).toBe(0);
});
it('separates a heading elsewhere in a document, target negatives, and existing baseline predictions', async () => {
  const x = sample(),
    elsewhere = [
      { ...citation, quote: '机房改造合同附件。' },
      { ...citation, quote: '核对消防设备安装清单并逐项登记。' },
    ];
  const r = await material(x, elsewhere);
  expect(r.back.document.gain.project.hit).toBe(1);
  expect(r.back.direct.gain.covered).toBe(0);
  expect((await material(x, [citation], ['b:p'])).back.direct.veto.project).toBe(1);
  x.base.first = [{ meeting: 'b', scope: 'p' }];
  expect((await material(x)).first.direct.gain.project.hit).toBe(0);
  x.docs[1].text += '。与机房改造无关。';
  expect((await material(x)).back.direct.gain.project.hit).toBe(0);
});
it('never uses a shared directory name as work evidence and filters archive access at source', async () => {
  const x = sample();
  x.catalog.push({ ...catalog, kind: 'client', id: 'c', name: '消防设备安装清单' });
  expect((await material(x)).back.direct.gain.covered).toBe(0);
  const batch: number[] = [];
  await readCitations(
    {
      query: async (sql: string, params: unknown[]) => {
        expect(params[0]).toBe(workspace);
        if (params.length === 1) return { rows: Array.from({ length: 81 }, (_, i) => ({ id: String(i) })) };
        batch.push((params[2] as string[]).length);
        expect(sql).toContain('c.asset_id=ANY($3::text[])');
        for (const guard of [
          "c.facts_state='cited'",
          "a.confidentiality='public'",
          'i.workspace_id=$1',
          'a.is_hidden IS NOT TRUE',
          'a.is_deleted IS NOT TRUE',
          "f.context->>'workspaceId'",
          "f.context->>'documentSha256'=a.document_sha256",
          'f.is_current',
          'f.superseded_by IS NULL',
          'strpos(a.content',
          'v_mn_meeting',
        ])
          expect(sql).toContain(guard);
        return { rows: [] };
      },
    } as never,
    workspace,
  );
  expect(batch).toEqual([80, 1]);
});
it('rejects all excerpts from a partly copied source, without leaking copies from later meetings into first pass', async () => {
  const x = sample(),
    copied = '此次评审完毕后将全部器材证书和清单复印件寄给指定收件人核对后盖章回传。';
  const docs = [citation, { ...citation, quote: copied }];
  x.docs.push({ ...doc, id: 'other', when: '25', text: '会议开始。' + copied });
  const r = await material(x, docs);
  expect(r.first.direct.gain.project.hit).toBe(1);
  expect(r.back.direct.gain.covered).toBe(0);
  x.docs[1].text += copied;
  expect((await material(x, docs)).first.direct.gain.covered).toBe(0);
});

function responsibilities(): AssignmentInput {
  const x: AssignmentInput = { ...sample(), people: [] };
  const key = '清泉中心';
  x.catalog[0].name = key;
  x.catalog.push({ ...catalog, id: 'q' });
  x.actions = [];
  x.docs = [];
  x.runs = [];
  x.people = ['alice', 'bob'].map((id) => ({ workspace, id, at: '01' }));
  function add(id: string, when: string, work: string[]) {
    const at = when + '2';
    x.runs.push({ ...first, meeting: id, runId: id + '-run', at });
    x.docs.push({ ...doc, id, when, family: id, text: work.join('。\n\n') + '。' });
    work.forEach((task, i) =>
      x.actions.push({
        ...action,
        meeting: id,
        key: 'mn.commitment:' + id + i,
        actor: i ? 'bob' : 'alice',
        created: when + '0',
        changed: when + '1',
        task,
        statement: task,
        quote: task,
        turns: [i + 1],
      }),
    );
  }
  add('a', '10', [key + '要求设备安装清单提交复核', '重新制定校车路线']);
  add('c', '11', ['组织制定校车路线', '明早设备安装清单提交复核']);
  add('b', '20', ['今日设备安装清单提交复核完成']);
  return x;
}
const assignmentGrade = async (x: AssignmentInput, refs = projects, veto: string[] = []) => {
  const r = await assignmentReport(
    x,
    async () => ({ refs, deny: new Set(veto) }),
    async (xs) => xs.map(() => [[1]]),
  );
  return { first: r.first.lexical, back: r.back.lexical };
};
const projects = [ref, { ...ref, meetingId: 'c', scopeId: 'q' }, { ...ref, meetingId: 'b', boundAt: '22' }];
it('compares assignments against a different owner of the same role and source before reading labels', async () => {
  const x = responsibilities();
  const r = await assignmentReport(
    x,
    async () => {
      x.actions.length = 0;
      return { refs: projects, deny: new Set() };
    },
    async (xs) => xs.map(() => [[1]]),
  );
  const a = r.first.lexical;
  expect(a.assigned.assisted.project.hit).toBe(1);
  expect(a.assigned.direct.project.hit).toBe(1);
  expect(a.swapped.assisted.project.conflict).toBe(1);
  expect(a.hidden.assisted.project.conflict).toBe(1);
  expect(a.assignedVsSwapped).toMatchObject({ assignedOnly: 1 });
  expect(a.confirmedMisbindings).toBeNull();
  expect(JSON.stringify(r)).not.toMatch(/alice|bob|清泉中心|设备安装/);
});
it('keeps identity, evidence time, family, and decision versus commitment separate', async () => {
  for (const reason of [
    'foreign',
    'late',
    'duplicate',
    'family',
    'role',
    'invisible',
    'copy',
    'trigger',
    'occupied',
  ]) {
    const x = responsibilities();
    if (reason === 'foreign') x.people[0].workspace = 'other';
    if (reason === 'late') x.people[0].at = '15';
    if (reason === 'duplicate') x.people.push(x.people[0]);
    if (reason === 'family') x.docs[0].family = 'b';
    if (reason === 'role') Object.assign(x.actions[1], { task: undefined, key: 'mn.decision:1' });
    if (reason === 'invisible') x.docs[0].text = '<!--' + x.docs[0].text + '-->';
    if (reason === 'copy') x.actions[0].quote = x.docs[0].text = x.actions[4].quote;
    if (reason === 'trigger') x.triggers = new Set();
    if (reason === 'occupied') x.base.first.push({ meeting: 'b', scope: 'q' });
    const r = (await assignmentGrade(x, projects)).first;
    expect(r.assigned.selected, reason).toBe(0);
  }
});
it('freezes the strongest source even if its project is denied, opposed or learned too late', async () => {
  const x = responsibilities();
  const later = projects.map((r) => (r.meetingId === 'a' ? { ...r, boundAt: '20' } : r));
  const { first: f, back } = await assignmentGrade(x, later);
  expect(f.assigned.assisted.covered).toBe(0);
  expect(f.assigned.direct.covered).toBe(1);
  expect(back.assigned.assisted.project.hit).toBe(1);
  const rejected = (await assignmentGrade(x, projects, ['b:p'])).first.assigned;
  expect(rejected.assisted.covered + rejected.direct.covered).toBe(0);
  expect(rejected.veto).toBe(1);
  expect(
    (await assignmentGrade(x, [...projects, { ...ref, scopeId: 'q' }])).first.assigned.assisted.covered,
  ).toBe(0);
});

it('compares paraphrases offline on matched sources with no roster name, project feedback or future runs', async () => {
  const x = responsibilities();
  x.actions[4].rawName = '今日';
  const order: string[] = [];
  const r = await assignmentReport(
    x,
    async () => {
      order.push('feedback');
      return { refs: projects, deny: new Set() };
    },
    async (texts) => {
      order.push('encode');
      expect(texts.join('')).not.toMatch(/今日|alice|bob/);
      return texts.map((t) => [t.includes('明早') || t.includes('校车') ? [0, 1] : [1, 0]]);
    },
  );
  expect(order).toEqual(['encode', 'feedback']);
  expect(r.first.semantic.assigned.assisted.project.hit).toBe(1);
  expect(r.first.lexical.hidden.assisted.project.conflict).toBe(1);
  expect(r.first.semantic.hidden.assisted.project.hit).toBe(1);
  expect(r.first.semantic.assignedVsSwapped.sameSource).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/安装|清泉|alice|bob/);
});
it('fixes equal exposure by turn distance before comparing task similarity', async () => {
  const x = responsibilities();
  const quote = '设备安装清单提交复核完成备查';
  x.docs[0].text += '\n\n' + quote + '。';
  x.actions.unshift({
    ...x.actions[1],
    key: 'mn.commitment:extra',
    turns: [3],
    statement: quote,
    task: quote,
    quote,
  });
  const { first } = await assignmentGrade(x);
  expect(first.anyOwner.assisted.project.hit).toBe(1);
  expect(first.swapped.assisted.project.conflict).toBe(1);
  expect(first.hidden.assisted.project.conflict).toBe(1);
  expect(first.reach.pairs).toBe(2);
});

function continuation() {
  const x = sample();
  const item = '机房改造消防设备安装清单如何验收';
  const sibling = '机房改造消防设备应急照明如何维护';
  x.docs[0].text = item + '？\n\n' + sibling + '？';
  x.actions = [item, sibling].map((quote, i) => ({
    ...action,
    key: 'mn.question:' + i,
    turns: [i + 1],
    quote,
    statement: quote,
  }));
  return {
    ...x,
    people: [],
    days: new Map([
      ['a', '2025-02-01'],
      ['b', '2025-02-03'],
    ]),
  };
}
function follow(
  x: AssignmentInput & { days: Map<string, string> },
  deny: string[] = [],
  to = 'mn.question:0',
) {
  return followupReport(
    x,
    async () => ({
      nodes: x.actions.map((a) => ({ workspace, meeting: a.meeting, key: a.key, at: '12' })),
      edges: [
        {
          workspace,
          meeting: 'b',
          id: 'edge',
          from: 'mn.meeting:b',
          to,
          rel: to.startsWith('mn.commitment:') ? 'progresses' : 're_raises',
          layer: 'L2',
          at: '30',
          quote: '查完了消防设备安装清单',
          turns: [1],
        },
      ],
    }),
    async () => ({ refs: [ref, { ...ref, meetingId: 'b' }], deny: new Set(deny) }),
  );
}
it('retrieves one earlier question from original speech without an owner and audits the exact item separately', async () => {
  const x = continuation();
  const r = await follow(x);
  expect(r.first.distinct).toMatchObject({
    selected: 1,
    withoutActor: 1,
    related: { same: 1 },
    direct: { project: { hit: 1 } },
    audit: { eligible: 1, exact: 1, siblings: 1 },
  });
  const other = await follow(x, [], 'mn.question:1');
  expect(other.first.distinct.audit).toMatchObject({ exact: 0, siblingInstead: 1 });
  expect(other.first.distinct.direct).toEqual(r.first.distinct.direct);
  expect((await follow(x, ['a:p'])).back.distinct.direct.covered).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/机房|清单|mn.question/);
});
it('rejects duplicate meetings, hidden responses, copied questions and ties, with time and baseline gates', async () => {
  const x = continuation();
  x.runs[0].at = '21';
  const late = await follow(x);
  expect(late.first.distinct.selected).toBe(0);
  expect(late.back.distinct.selected).toBe(1);
  for (const patch of [
    { family: 'one' },
    { text: '<!--' + target.text + '-->' },
    { text: x.actions[0].quote },
    { text: '今天查完了消防设备。' },
  ]) {
    const y = continuation();
    Object.assign(y.docs[1], patch);
    expect((await follow(y)).back.distinct.selected).toBe(0);
  }
  x.base.back.push({ meeting: 'b', scope: 'p' });
  expect((await follow(x)).back.distinct.selected).toBe(0);
});
it('keeps later state changes out of historical predictions and audits current item and project independently', async () => {
  const x = continuation();
  for (const a of x.actions) a.changed = '29';
  const r = await follow(x);
  expect(r.first.all.selected).toBe(0);
  expect(r.back.all.selected).toBe(0);
  expect(r.current.all.audit).toMatchObject({ eligible: 1, exact: 1, project: { same: 1 } });
  expect(r.current.all.direct.project.hit).toBe(1);
  const { quote } = x.actions[0];
  x.runs[0].actionVersions = snapshotActions(
    first,
    {
      decisions: [],
      commitments: [],
      openQuestions: [
        {
          localId: 'Q1',
          text: quote,
          quote,
          category: 'operational',
          anchorTurns: [1],
          owner: null,
        },
      ],
    },
    { Q1: { type: 'mn.question', id: '0' } },
  );
  const preserved = await follow(x);
  expect(preserved.first.all.audit.exact).toBe(1);
  expect(preserved.back.all.direct.project.hit).toBe(1);
  x.actions[0].rawName = '另一个人';
  expect((await follow(x)).first.all.selected).toBe(0);
  x.actions[0].turns = [2];
  expect((await follow(x)).current.all.audit.eligible).toBe(0);
});

it('audits old implementation quotes without borrowing the later actor, wording or project', async () => {
  const x = continuation();
  const key = 'mn.commitment:0';
  const edge = {
    workspace,
    meeting: 'a',
    runId: 'r',
    key,
    decision: action.key,
    created: '12',
    changed: '12',
    evidence: [{ turn: 1, quote: x.actions[0].quote }],
  };
  x.actions = [
    { ...x.actions[0], key, changed: '29', statement: '机房改造另行安排', actor: 'later' },
    { ...action, changed: '29' },
  ];
  const data = { ...x, implementations: [edge] };
  const r = await follow(data, [], key);
  expect(r.first.all.audit.eligible).toBe(0);
  expect(r.witness.first).toMatchObject({
    recovery: { items: 1, meetings: 1, withoutAction: 1 },
    distinct: { direct: { covered: 0 }, audit: { eligible: 1, exact: 1, restored: 1, restoredExact: 1 } },
  });
  expect(JSON.stringify(r)).not.toMatch(/机房|清单|later|mn.commitment/);
  for (const patch of [
    { runId: 'other' },
    { workspace: 'other' },
    { changed: '14' },
    { created: '09' },
    { evidence: [{ turn: 2, quote: x.actions[1].quote }] },
    { decision: 'mn.decision:absent' },
  ]) {
    data.implementations = [{ ...edge, ...patch }];
    expect((await follow(data, [], key)).witness.back.recovery.items).toBe(0);
  }
  data.implementations = [edge, { ...edge, key: 'mn.commitment:2' }];
  data.actions.push({ ...x.actions[0], key: 'mn.commitment:2' });
  expect((await follow(data, [], key)).witness.first.recovery.items).toBe(0);
  data.actions.pop();
  data.implementations = [edge];
  data.runs[0].actionVersions = [];
  expect((await follow(data, [], key)).witness.first.recovery.items).toBe(0);
  delete data.runs[0].actionVersions;
  data.docs[0].text = '<!--' + data.docs[0].text + '-->';
  expect((await follow(data, [], key)).witness.back.recovery.items).toBe(0);
});

it('selects a prior transcript from independent Stage turns with the actor withheld, then checks the named party', async () => {
  const x = continuation();
  const name = '青禾集团';
  const lines = ['青禾集团本周查完了消防设备安装清单', '明天还有机房改造的应急照明测试'];
  x.docs[1].text = lines.join('。\n\n') + '。';
  x.docs[0].text = '青禾集团昨日发来消防设备安装清单。\n\n机房改造的应急照明要先复核。';
  x.docs.push({ ...doc, id: 'c', family: 'three', text: '青禾集团采购新设备。' });
  x.days.set('c', '2025-02-02');
  x.actions[0].quote = x.actions[0].statement = '昨日发来消防设备安装清单';
  x.catalog.push({ ...catalog, id: 'org', name, kind: 'client' });
  x.runs.push({ ...first, meeting: 'b', at: '23', runId: 'hiddenRun' });
  const facts = lines.map((quote, i) => ({
    id: 'f' + i,
    subject: i ? '照明' : name,
    predicate: '审核',
    object: '设备',
    workspaceId: workspace,
    meetingId: 'b',
    createdAt: '22',
    runId: 'hiddenRun',
    quote,
    turns: [i + 1],
  }));
  const endpoint = {
    ...facts[0],
    side: 'subject' as const,
    entityType: 'company' as const,
    entity: 'e',
    name,
  };
  const data = { ...x, facts, endpoints: [endpoint], registry: { workspace, reservations: [] } };
  const r = await follow(data);
  expect(r.first.all.audit.shortlist).toMatchObject({ included: 1, exact: 1 });
  expect(r.source.first).toMatchObject({
    masked: { selected: 1, multi: 1, eligible: 1, top1: 1, recent: 0 },
    direct: { covered: 1, client: { unknown: 1 } },
  });
  expect(JSON.stringify(r.source)).not.toMatch(/青禾|消防|hiddenRun|mn.question/);
  expect((await follow(data, ['a:org'])).source.first.direct.covered).toBe(0);
  for (const patch of [{ workspaceId: 'other' }, { runId: 'other' }, { createdAt: '24' }, { turns: [2] }]) {
    const change = { ...data, facts: [{ ...facts[0], ...patch }, facts[1]] };
    expect((await follow(change)).source.first.direct.covered).toBe(0);
  }
  const claim = { name, role: 'client', owner: 'org', registeredAt: '09' };
  const canonical = { ...catalog, id: 'org', name: '青禾制造', kind: 'client' as const, entityId: 'e' };
  const renamed = { ...data, catalog: [canonical], registry: { workspace, reservations: [claim] } };
  const stale = await follow(renamed);
  expect(stale.source.back).toMatchObject({
    absentFromDirectory: 0,
    identity: { stale: 1 },
    direct: { covered: 0 },
  });
  const elsewhere = await follow({ ...data, catalog: [canonical] });
  expect(elsewhere.source.back).toMatchObject({
    absentFromDirectory: 0,
    identity: { conflict: 1 },
    direct: { covered: 0 },
  });
  const alias = { ...renamed, registry: { workspace, reservations: [{ ...claim, alias: true }] } };
  expect((await follow(alias)).source.first.direct.covered).toBe(0);
  expect((await follow(alias)).source.back).toMatchObject({ identity: { alias: 1 }, direct: { covered: 1 } });
  expect((await follow(alias, ['b:org'])).source.back.direct.covered).toBe(0);
  for (const directory of [
    [{ ...canonical, entityId: 'other' }],
    [{ ...canonical, status: 'archived' }],
    [canonical, { ...canonical, id: 'branch', parentId: 'org', name: '东区' }],
    [canonical, { ...canonical, id: 'other', name }],
  ])
    expect((await follow({ ...alias, catalog: directory })).source.back.direct.covered).toBe(0);
  const taken = { ...data, registry: { workspace, reservations: [{ name, owner: null, person: true }] } };
  expect((await follow(taken)).source.back.direct.covered).toBe(0);
  expect((await follow({ ...data, catalog: [] })).source.back.absentFromDirectory).toBe(1);
  const wrong = { ...data, registry: { workspace: 'foreign', reservations: [] } };
  expect((await follow(wrong)).source.back.direct.covered).toBe(0);
  const noFacts = {
    ...data,
    facts: [],
    endpoints: [],
    actions: [
      ...data.actions,
      {
        ...action,
        key: 'mn.commitment:next',
        meeting: 'b',
        quote: lines[0],
        statement: lines[0],
        created: '21',
        changed: '22',
      },
    ],
  };
  const alternate = await follow(noFacts);
  expect(alternate.source.first.full.eligible).toBe(0);
  expect(alternate.source.first.joint.top1).toBe(1);
  noFacts.actions[noFacts.actions.length - 1].changed = '25';
  expect((await follow(noFacts)).source.first.joint.eligible).toBe(0);
  const swapped = {
    ...data,
    docs: data.docs.map((d) => (d.id === 'a' ? { ...d, text: d.text.replace(name, '另一机构') } : d)),
  };
  expect((await follow(swapped)).source.first.direct.covered).toBe(0);
  data.docs[0].when = '21';
  expect((await follow(data)).source.first.direct.covered).toBe(0);
  expect((await follow(data)).source.back.direct.covered).toBe(1);
  data.docs[0].when = '10';
  data.docs[0].text = '<!--' + data.docs[0].text + '-->';
  expect((await follow(data)).source.back.direct.covered).toBe(0);
});
