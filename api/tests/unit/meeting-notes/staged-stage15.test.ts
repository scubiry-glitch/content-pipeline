/**
 * ADR-005 G1.4 · Stage 1.5 身份解析 + 落库
 *
 * - migration 041：承诺 person_id 可空 + raw_name；决策/问题加 *_raw_name；source 允许 'staged'
 * - 解析：先 refId，再花名册；未命中写 mn_unresolved_mentions，数据行不丢
 * - 落库：节点走 NodeIdentityWriter（source='staged'），L1 边写 mn_relations
 * - 回填：复核确认人物后，按 raw_name 回填 person_id
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { validateSideQuotes } from '../../../src/modules/meeting-notes/runs/staged/stage3.js';
import { makePersonResolver } from '../../../src/modules/meeting-notes/runs/staged/stage5.js';
import { parseSkeleton, mergeSkeletons } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import {
  resolveIdentities,
  persistStagedSkeleton,
  backfillResolvedPerson,
} from '../../../src/modules/meeting-notes/runs/staged/stage15.js';

const MIG = join(__dirname, '../../../src/modules/meeting-notes/migrations/041-staged-raw-names.sql');

describe('migration 041', () => {
  const sql = readFileSync(MIG, 'utf8');
  it('承诺 person_id 可空 + raw_name；决策/问题 raw_name；source 允许 staged；无破坏性 DROP', () => {
    expect(sql).toMatch(/ALTER TABLE mn_commitments\s+ALTER COLUMN person_id DROP NOT NULL/i);
    expect(sql).toMatch(/mn_commitments\s+ADD COLUMN IF NOT EXISTS raw_name TEXT/i);
    expect(sql).toMatch(/mn_decisions\s+ADD COLUMN IF NOT EXISTS proposer_raw_name TEXT/i);
    expect(sql).toMatch(/mn_open_questions\s+ADD COLUMN IF NOT EXISTS owner_raw_name TEXT/i);
    for (const t of ['mn_commitments', 'mn_decisions', 'mn_assumptions', 'mn_open_questions', 'mn_risks']) {
      expect(sql).toContain(`${t}_source_check`);
    }
    expect(sql).toContain("'staged'");
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
    expect(sql).toMatch(/回滚/);
  });
  it('已登记到 FILES', () => {
    const src = readFileSync(join(__dirname, '../../../src/db/ensureMeetingNotesSchema.ts'), 'utf8');
    expect(src).toContain("'041-staged-raw-names.sql'");
  });
});

const s0 = buildStage0({
  content: '张三：华东试点要不要加预算？\n李四：贝壳那边签了，我下周五前给方案。\n张三：王五负责对接法务。',
  people: [{ id: 'u-z', canonicalName: '张三', aliases: [] }, { id: 'u-l', canonicalName: '李四', aliases: ['老李'] }],
  entities: [{ id: 'e-bk', name: '贝壳', type: 'company' }],
});

function skeleton() {
  return mergeSkeletons([parseSkeleton(JSON.stringify({
    decisions: [{ localId: 'D1', title: '华东试点加预算', anchorTurns: [1], proposer: { name: '张三', refId: 'P:01' } }],
    commitments: [
      { localId: 'C1', text: '下周五前给方案', owner: { name: '老李', refId: null }, anchorTurns: [2] },
      { localId: 'C2', text: '对接法务', owner: { name: '王五', refId: null }, anchorTurns: [3] },
    ],
    openQuestions: [{ localId: 'Q1', text: '预算加多少', category: 'strategic', anchorTurns: [1] }],
    risks: [{ localId: 'R1', text: '贝壳合同条款强势', severity: 'high', anchorTurns: [2], about: [{ name: '贝壳', refId: null }] }],
    relations: [
      { src: 'C1', dst: 'D1', rel: 'implements', anchorTurns: [2], quote: '我下周五前给方案' },
      { src: 'R1', dst: 'E:01', rel: 'about', anchorTurns: [2] },
    ],
  }), s0.refMap).skeleton]);
}

describe('resolveIdentities', () => {
  it('refId 优先，其次花名册/注册表名字；未命中保留 raw name 并列入 unresolved', () => {
    const r = resolveIdentities(skeleton(), { stage0: s0 });
    expect(r.skeleton.decisions[0].proposer).toMatchObject({ name: '张三', personId: 'u-z' });
    expect(r.skeleton.commitments[0].owner).toMatchObject({ name: '老李', personId: 'u-l' }); // 别名命中
    expect(r.skeleton.commitments[1].owner).toMatchObject({ name: '王五', personId: null });
    expect(r.skeleton.risks[0].about[0]).toMatchObject({ name: '贝壳', entityId: 'e-bk' });
    expect(r.unresolvedPeople).toEqual(['王五']);
    expect(r.stats).toMatchObject({ peopleResolved: 2, peopleUnresolved: 1, entitiesResolved: 1 });
  });

  it('有花名册时走 roster.resolve（由花名册记录未解析）', () => {
    const roster: any = { resolve: vi.fn((n: string) => ({ 王五: 'u-w', 老李: 'u-l' } as Record<string, string>)[n] ?? null) };
    const r = resolveIdentities(skeleton(), { stage0: s0, roster });
    expect(roster.resolve).toHaveBeenCalledWith('王五');
    expect(r.skeleton.commitments[1].owner.personId).toBe('u-w');
    expect(r.unresolvedPeople).toEqual([]);
  });

  it('编号声道按本场绑定解析，并保留未实名声道的原话', () => {
    const content = ['Get达人', '📑 智能总结', '', '# 原文', '', '🟢 说话人1 [00:00:01] 先确认范围。', '',
      '🔵 说话人2 [00:00:08] 我来负责周五的交付。'].join('\n');
    const people = [
      { id: 'elsewhere', canonicalName: '说话人1', aliases: [] },
      { id: 'alias-only', canonicalName: '李四', aliases: ['说话人2'] },
      { id: 'named', canonicalName: '张三', aliases: [] },
    ];
    const build = (bound: boolean) => buildStage0({content, people, attendeeIds: ['named'],
      matchSpeaker: name => bound && name === '说话人2' ? { tier: 'meeting_binding', personId: 'alias-only' } : null});
    const sk = skeleton();
    const unbound = build(false);
    expect(unbound.people.map(p => p.id)).toEqual(['named']);
    const ref = { name: '说话人2', refId: unbound.people[0].ref };
    sk.decisions[0].proposer = ref;
    const wrongRoster = { resolve: () => 'elsewhere' };
    expect(resolveIdentities(sk, {stage0: unbound, roster: wrongRoster}).skeleton.decisions[0].proposer)
      .toMatchObject({ name: '说话人2', personId: null, refId: null });
    expect(makePersonResolver(unbound, wrongRoster).idOf({...ref, personId: 'elsewhere'})).toBe('说话人2');
    const turn = unbound.turns.find(t => t.text.includes('我来负责周五的交付。'))!.n;
    const quotes = validateSideQuotes([{side: ref, turn, quote: '我来负责周五的交付。'}], [turn], unbound, {checked: 0, matched: 0});
    expect(quotes[0]?.side).toEqual({name: '说话人2', refId: null});

    const bound = build(true);
    sk.decisions[0].proposer = { name: '说话人2', refId: bound.people.find(p => p.id === 'named')!.ref };
    expect(resolveIdentities(sk, {stage0: bound}).skeleton.decisions[0].proposer?.personId).toBe('alias-only');
    expect(makePersonResolver(bound, wrongRoster).idOf(sk.decisions[0].proposer)).toBe('alias-only');
  });
});

function fakeDb() {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (/SELECT id, .* AS text, anchor_turns/s.test(sql)) return { rows: [], rowCount: 0 };
    if (/FROM mn_relations/.test(sql) && /^\s*SELECT/.test(sql)) return { rows: [], rowCount: 0 };
    if (/INSERT INTO mn_relations/.test(sql)) return { rows: [{ id: `rel-${calls.length}` }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  return { db: { query } as any, calls };
}

describe('persistStagedSkeleton', () => {
  it('未解析人物的承诺仍然落库（person_id NULL + raw_name），未解析名进复核队列，L1 边落 mn_relations', async () => {
    const { db, calls } = fakeDb();
    const resolved = resolveIdentities(skeleton(), { stage0: s0 });
    const r = await persistStagedSkeleton({ db } as any, {
      meetingId: '11111111-1111-1111-1111-111111111111',
      workspaceId: '22222222-2222-2222-2222-222222222222',
      runId: 'run-1',
      promptVersion: 'stage1@v1',
      resolved,
    });
    const commitIns = calls.filter((c) => /INSERT INTO mn_commitments/.test(c.sql));
    expect(commitIns).toHaveLength(2);
    const wang = commitIns.find((c) => c.params.includes('对接法务'))!;
    expect(wang.sql).toMatch(/raw_name/);
    expect(wang.params).toContain('王五');
    expect(wang.params).toContain(null); // person_id
    expect(wang.params).toContain('staged');
    expect(calls.some((c) => /INSERT INTO mn_decisions/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /INSERT INTO mn_open_questions/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /INSERT INTO mn_risks/.test(c.sql))).toBe(true);
    const unres = calls.filter((c) => /INSERT INTO mn_unresolved_mentions/.test(c.sql));
    expect(unres).toHaveLength(1);
    expect(unres[0].params).toContain('王五');
    const relIns = calls.filter((c) => /INSERT INTO mn_relations/.test(c.sql));
    expect(relIns).toHaveLength(2);
    expect(r.nodes).toMatchObject({ decisions: 1, commitments: 2, openQuestions: 1, risks: 1 });
    expect(r.relations.written).toBe(2);
    // 新节点有确定 id，边端点指向它
    const implementsRel = relIns.find((c) => c.params.includes('implements'))!;
    expect(implementsRel.params).toContain('mn.commitment');
    expect(implementsRel.params).toContain('mn.decision');
    const aboutRel = relIns.find((c) => c.params.includes('about'))!;
    expect(aboutRel.params).toContain('e-bk');
  });

  it('花名册存在时由花名册 flush 未解析名，不重复写', async () => {
    const { db, calls } = fakeDb();
    const roster: any = { resolve: vi.fn(() => null), flushUnresolved: vi.fn(async () => 1) };
    const resolved = resolveIdentities(skeleton(), { stage0: s0, roster });
    await persistStagedSkeleton({ db } as any, {
      meetingId: '11111111-1111-1111-1111-111111111111', workspaceId: null, runId: 'r', promptVersion: 'stage1@v1', resolved, roster,
    });
    expect(roster.flushUnresolved).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => /INSERT INTO mn_unresolved_mentions/.test(c.sql))).toHaveLength(0);
  });
});

describe('backfillResolvedPerson', () => {
  it('确认人物后按 raw_name 回填 person_id（承诺 / 决策 / 问题），只动空值', async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 2 }));
    const n = await backfillResolvedPerson({ query } as any, { meetingId: 'm1', workspaceId: null, names: ['王五', ' 王五 '], personId: 'u-w' });
    expect(n).toBe(10);
    const sqls = query.mock.calls.map((c: any) => c[0] as string);
    expect(sqls.some((s) => /UPDATE mn_commitments\s+SET person_id/.test(s) && /person_id IS NULL/.test(s))).toBe(true);
    expect(sqls.some((s) => /UPDATE mn_decisions\s+SET proposer_person_id/.test(s))).toBe(true);
    expect(sqls.some((s) => /UPDATE mn_open_questions\s+SET owner_person_id/.test(s))).toBe(true);
    expect(sqls.some((s) => /UPDATE mn_stances\s+SET person_id/.test(s))).toBe(true);
    expect(sqls.some((s) => /UPDATE mn_claims\s+SET speaker_person_id/.test(s))).toBe(true);
    expect((query.mock.calls[0] as any)[1]).toEqual(['u-w', ['王五'], 'm1', null]);
  });
});

describe('复核绑定 → 回填', () => {
  it('bindUnresolvedMention 绑定后按 raw_name 回填无主行（仅本场时限定 meeting）', async () => {
    const { bindUnresolvedMention } = await import('../../../src/modules/meeting-notes/review/unresolvedReviewService.js');
    const calls: Array<{ sql: string; params: any[] }> = [];
    const db: any = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        calls.push({ sql, params });
        if (/FROM mn_unresolved_mentions m WHERE m.id/.test(sql)) {
          return { rows: [{ id: 'mm1', meeting_id: 'm1', raw_name: '王总', normalized_name: '王总', workspace_id: 'ws1' }] };
        }
        if (/FROM mn_people WHERE id/.test(sql)) return { rows: [{ id: 'u-w', canonical_name: '王五', aliases: [], workspace_id: 'ws1' }] };
        if (/^\s*UPDATE mn_commitments/.test(sql)) return { rows: [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
    const r = await bindUnresolvedMention(db, 'mm1', 'u-w');
    const bf = calls.find((c) => /UPDATE mn_commitments/.test(c.sql))!;
    expect(bf).toBeDefined();
    expect(bf.params[0]).toBe('u-w');
    expect(bf.params[1]).toContain('王总');
    expect(r.backfilled).toBe(1);
  });
});

it('合并多轮承诺后保留完整锚点，逐字引文与 source_turn 指向实际发言', async () => {
  const { db, calls } = fakeDb();
  const sk = skeleton();
  Object.assign(sk.commitments[0], { anchorTurns: [1, 2], quote: '我下周五前给方案' });
  const resolved = resolveIdentities(sk, { stage0: s0 });
  await persistStagedSkeleton({ db } as any, {
    meetingId: 'm', workspaceId: 'ws', runId: 'r', promptVersion: 'stage1@v1', resolved,
  });
  const row = calls.find(c => /INSERT INTO mn_commitments/.test(c.sql) && c.params.includes('下周五前给方案'))!;
  expect(JSON.parse(row.params[7])).toEqual([{ turn: 2, quote: '我下周五前给方案' }]);
  expect(row.params[8]).toBe(2);
  expect(resolved.skeleton.commitments[0].anchorTurns).toEqual([1, 2]);
});
