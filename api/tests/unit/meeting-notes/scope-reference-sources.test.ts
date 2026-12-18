import { expect, it, vi } from 'vitest';
import { sourceAudit, readSources } from '../../../scripts/knowledge/meeting-reference-sources.js';

function setup(): Parameters<typeof sourceAudit>[0] {
  const workspace = 'local';
  const docs = ['a', 'b', 'c'].map((id) => ({
    workspace,
    id,
    when: '2',
    text: '白帆参加了。白帆的材料。西站接单。',
  }));
  const catalog = ['白帆', '蓝河', '制作'].map((name, i) => ({
    workspace,
    name,
    id: String(i),
    aliases: i === 1 ? ['西站'] : [],
    createdAt: '1',
    status: 'active',
    kind: i === 2 ? ('project' as const) : ('client' as const),
  }));
  const refs = [
    { meetingId: 'a', scopeId: '1', kind: 'client' },
    { meetingId: 'b', scopeId: '2', kind: 'project' },
  ];
  const rows = [
    { meeting: 'a', scope: '1' },
    { meeting: 'b', scope: '2' },
  ];
  return {
    workspace,
    docs,
    catalog,
    refs,
    deny: new Set(['a:0']),
    base: { first: rows, back: rows },
    sources: [
      { ...refs[0], workspace, source: 'replace', previous: '0' },
      { ...refs[1], workspace, source: 'other', previous: null },
    ],
  };
}
it('keeps all meetings and predictions fixed while removing untraced labels', () => {
  const r = sourceAudit(setup());
  expect(r.total).toBe(3);
  expect(r.first.all.covered).toBe(2);
  expect(r.first.reviewed.covered).toBe(2);
  expect(r.first.reviewed.client.hit).toBe(1);
  expect(r.back.all.project.hit).toBe(1);
  expect(r.back.reviewed.project.unknown).toBe(1);
  expect(r.project.other).toEqual({ links: 1, meetings: 1 });
});
it('keeps rejected suggestions as negative controls only, including current aliases', () => {
  const r = sourceAudit(setup());
  expect(r.client.pairs).toMatchObject({
    both: 1,
    previousOnly: 0,
    currentOnly: 0,
    neither: 0,
    available: 1,
  });
  expect(r.client.shortOnly).toBe(1);
  expect(r.client.replace.links).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/白帆|蓝河|西站|local/);
});
it('excludes foreign records and denied targets', () => {
  const x = setup();
  x.sources[0].workspace = 'other';
  x.deny = new Set(['b:2']);
  x.docs.push({ id: 'outside', workspace: 'other', when: '1', text: '秘密' });
  const r = sourceAudit(x);
  expect(r.total).toBe(3);
  expect(r.client.other.links).toBe(1);
  expect(r.project.all.links).toBe(0);
  expect(r.back.reviewed.client.unknown).toBe(1);
});
it('counts accepted suggestions separately from replacements and upload choices', () => {
  const x = setup();
  x.sources[0].source = 'accept';
  x.sources[1].source = 'upload';
  const r = sourceAudit(x);
  expect(r.client.accept.links).toBe(1);
  expect(r.client.pairs.both).toBe(0);
  expect(r.project.upload.links).toBe(1);
  expect(r.first.reviewed.project.unknown).toBe(1);
});
it('does not turn a late target into a first-pass match or omit it from the denominator', () => {
  const x = setup();
  x.catalog[1].createdAt = '2';
  const r = sourceAudit(x);
  expect(r.first.all.covered).toBe(1);
  expect(r.back.all.covered).toBe(2);
  expect(r.client.pairs.available).toBe(0);
  expect(r.client.all.meetings).toBe(1);
});
it('counts only visible text and keeps separate labels on one meeting', () => {
  const x = setup();
  x.docs[0].text = '<!-- 西站 -->白帆';
  x.refs.push({ meetingId: 'a', scopeId: '3', kind: 'client' });
  x.catalog.push({ ...x.catalog[1], id: '3', name: '三字名', aliases: [] });
  const r = sourceAudit(x);
  expect(r.client.all).toEqual({ links: 2, meetings: 1 });
  expect(r.client.pairs.previousOnly).toBe(1);
  expect(r.client.shortOnly).toBe(0);
});
it('leaves absent, inactive or mismatched previous suggestions out of comparisons', () => {
  for (const change of ['missing', 'kind', 'inactive']) {
    const x = setup();
    if (change === 'missing') x.sources[0].previous = null;
    if (change === 'kind') x.catalog[0].kind = 'project';
    if (change === 'inactive') x.catalog[0].status = 'archived';
    expect(sourceAudit(x).client.pairs.both).toBe(0);
  }
});
it('queries same workspace, meeting, kind and reviewer without returning free text', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  await readSources({ query }, 'local', ['a']);
  const [sql, args] = query.mock.calls[0];
  expect(args).toEqual(['local', ['a']]);
  for (const s of [
    'm.workspace_id=$1',
    'q.workspace_id=$1',
    'q.meeting_id=m.meeting_id',
    'q.scope_kind=s.kind',
    'q.decided_by=m.bound_by',
    "q.state='rejected'",
    "q.state='accepted'",
    'old.workspace_id=$1',
    'old.meeting_id=m.meeting_id',
    'old.scope_id=q.scope_id',
  ])
    expect(sql).toContain(s);
  expect(sql).not.toContain('q.reasons');
});
