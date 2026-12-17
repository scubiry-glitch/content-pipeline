/** ADR-006 阶段 2b：分组建议的读取、刷新与人工确认 */
import { describe, it, expect, vi } from 'vitest';
import {
  acceptScopeSuggestion,
  decideSuggestionBatch,
  replaceScopeSuggestion,
  loadSuggestInputs,
  refreshScopeSuggestions,
  rejectScopeSuggestion,
  summarizeSuggestionStats,
} from '../../../src/modules/meeting-notes/scope/suggestRepository.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';
const M3 = '33333333-3333-4333-8333-333333333333';
const P_MZ = 'aaaaaaaa-0000-4000-8000-000000000001';
const P_GY = 'aaaaaaaa-0000-4000-8000-000000000002';
const C_JS = 'cccccccc-0000-4000-8000-000000000001';

type Call = { sql: string; params: unknown[] };
function fakeDb(fixture: Partial<Record<'scopes' | 'bindings' | 'participants' | 'questions' | 'meetings' | 'decided' | 'suggestion' | 'targets' | 'choices', object[]>> & { ready?: boolean } = {}) {
  const calls: Call[] = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("to_regclass('mn_scope_suggestions')")) return { rows: [{ ready: fixture.ready ?? true }] };
      if (sql.includes('FROM mn_scopes s') && sql.includes('kernel_registry_entries')) return { rows: fixture.scopes ?? [] };
      if (sql.includes('FROM mn_scope_members m JOIN mn_scopes')) return { rows: fixture.bindings ?? [] };
      if (sql.includes('FROM mn_meeting_participants')) return { rows: fixture.participants ?? [] };
      if (sql.includes('FROM v_question_ledger')) return { rows: fixture.questions ?? [] };
      if (sql.includes('left(coalesce(a.content')) return { rows: fixture.meetings ?? [] };
      if (sql.includes("state <> 'pending'")) return { rows: fixture.decided ?? [] };
      if (sql.includes('SELECT id FROM mn_scopes WHERE id=')) return { rows: fixture.targets ?? [] };
      if (sql.includes('SELECT id, meeting_id AS "meetingId"')) return { rows: fixture.choices ?? [] };
      if (sql.includes('WHERE g.id = $1')) return { rows: fixture.suggestion ?? [] };
      if (/^\s*UPDATE mn_scope_suggestions/.test(sql)) return { rows: [{ id: 's1', state: params[2] }], rowCount: 1 };
      if (/^\s*INSERT INTO mn_scope_suggestions/.test(sql)) return { rows: [], rowCount: JSON.parse(params[1] as string).length };
      return { rows: [], rowCount: 0 };
    },
  };
}
const scopes = [
  { id: P_MZ, kind: 'project', name: '美租', aliases: ['meizu', 's-meizu', '-x', '美'] },
  { id: P_GY, kind: 'project', name: '贵阳旅居', aliases: ['贵州候鸟'] },
  { id: C_JS, kind: 'client', name: '江苏银行', aliases: [] },
];
const noLines = async () => ({ lines: [] });
const writes = (db: ReturnType<typeof fakeDb>) =>
  db.calls.filter((c) => /^\s*(INSERT|DELETE|UPDATE)/.test(c.sql)).map((c) => c.sql.trim().replace('mn_scope_suggestions g SET','mn_scope_suggestions SET').split(/\s+/).slice(0, 3).join(' '));

describe('loadSuggestInputs', () => {
  it('别名去掉 slug 形式与单字；故事线成员按问题映射回会议', async () => {
    const db = fakeDb({
      scopes,
      questions: [{ id: 'q1', meeting_id: M1 }, { id: 'q2', meeting_id: M2 }],
      participants: [{ meeting_id: M1, person_id: 'u1', name: '张三' }],
      bindings: [{ meeting_id: M2, scope_id: P_MZ }],
    });
    const lines = async () => ({
      lines: [{ label: '美租运营', members: [
        { kind: 'meeting_question', id: 'q1' }, { kind: 'meeting_question', id: 'q2' },
        { kind: 'document', id: 'd1' }, { kind: 'meeting_question', id: 'q-unknown' },
      ] }],
    });
    const inputs = await loadSuggestInputs(db, WS, lines);
    expect(inputs.scopes[0]).toEqual({ id: P_MZ, kind: 'project', name: '美租', names: ['美租', 'meizu'] });
    expect(inputs.lines).toEqual([{ label: '美租运营', meetingIds: [M1, M2] }]);
    expect(inputs.participants).toEqual([{ meetingId: M1, personId: 'u1' }]);
    expect(inputs.personNames).toEqual({ u1: '张三' });
    expect(inputs.bindings).toEqual([{ meetingId: M2, scopeId: P_MZ }]);
    for (const c of db.calls) expect(c.params[0]).toBe(WS);
  });
});

describe('refreshScopeSuggestions', () => {
  const fixture = {
    scopes,
    meetings: [
      { id: M1, title: '美租 × 江苏银行周会', body: '贵州候鸟' },
      { id: M2, title: '美租复盘', body: '' }, // 已有项目，只建议相关方
      { id: 'not-a-uuid', title: '美租', body: '' },
    ],
    bindings: [{ meeting_id: M2, scope_id: P_MZ }],
    decided: [{ meeting_id: M1, scope_id: P_GY }], // 驳回过的不再出现
  };

  it('只为缺少该类分组的会议建议，排除已决定的分组；先删旧的待定建议再写新建议', async () => {
    const db = fakeDb(fixture);
    const r = await refreshScopeSuggestions(db, WS, { source: 'nightly', apply: true, loadLines: noLines, now: new Date('2026-12-10T00:00:00Z') });
    const picks = r.rows.map((x) => [x.meetingId, x.kind, x.scopeId, x.rank]);
    expect(picks).toEqual([
      [M1, 'project', P_MZ, 1],
      [M1, 'client', C_JS, 1],
    ]);
    expect(r).toMatchObject({ meetings: 2, suggested: 1, written: 2 });
    expect(writes(db)).toEqual(['DELETE FROM mn_scope_suggestions', 'INSERT INTO mn_scope_suggestions']);
    const del = db.calls.find((c) => c.sql.includes('DELETE FROM mn_scope_suggestions'))!;
    expect(del.params[1]).toEqual([M1, M2]);
    const ins = db.calls.find((c) => c.sql.includes('INSERT INTO mn_scope_suggestions'))!;
    expect(ins.sql).toMatch(/ON CONFLICT \(workspace_id, meeting_id, scope_id\) DO UPDATE/);
    expect(ins.sql).toMatch(/WHERE mn_scope_suggestions\.state = 'pending'/);
    expect(ins.params.slice(2)).toEqual(['nightly', new Date('2026-12-10T00:00:00Z')]);
    const row = JSON.parse(ins.params[1] as string)[0];
    expect(row).toMatchObject({ meeting_id: M1, scope_id: P_MZ, scope_kind: 'project', rank: 1 });
    expect(row.reasons[0].text).toBe('标题提到「美租」');
  });

  it('指定会议时只刷新这些会议', async () => {
    const db = fakeDb(fixture);
    await refreshScopeSuggestions(db, WS, { source: 'meeting', apply: true, loadLines: noLines, meetingIds: [M1] });
    const meetingsQuery = db.calls.find((c) => c.sql.includes('left(coalesce(a.content'))!;
    expect(meetingsQuery.params).toEqual([WS, [M1]]);
  });

  it('表还没建（050 未执行）：预演照常，写入报错', async () => {
    const dry = await refreshScopeSuggestions(fakeDb({ ...fixture, ready: false }), WS, { source: 'manual', apply: false, loadLines: noLines });
    expect(dry.rows).toHaveLength(2);
    await expect(
      refreshScopeSuggestions(fakeDb({ ...fixture, ready: false }), WS, { source: 'manual', apply: true, loadLines: noLines }),
    ).rejects.toThrow(/050/);
  });

  it('预演不写库', async () => {
    const db = fakeDb(fixture);
    const r = await refreshScopeSuggestions(db, WS, { source: 'manual', apply: false, loadLines: noLines });
    expect(r.written).toBe(0);
    expect(r.rows).toHaveLength(2);
    expect(writes(db)).toEqual([]);
  });
});

describe('人工确认', () => {
  const pending = { id: 's1', meeting_id: M1, scope_id: P_MZ, scope_kind: 'project', state: 'pending', scope_status: 'active' };

  it('采纳：绑定会议（记采纳人与原因）→ 标记已采纳 → 清掉同场其他待定项目建议', async () => {
    const db = fakeDb({ suggestion: [pending] });
    const bindMeeting = vi.fn(async () => undefined);
    const r = await acceptScopeSuggestion(db, { bindMeeting }, WS, 's1', 'user-uuid');
    expect(bindMeeting).toHaveBeenCalledWith(P_MZ, M1, { workspaceId: WS, boundBy: 'user-uuid', reason: 'suggestion-accepted' });
    expect(r).toMatchObject({ state: 'accepted' });
    expect(writes(db)).toEqual(['UPDATE mn_scope_suggestions SET', 'DELETE FROM mn_scope_suggestions']);
    const lock = db.calls.find((c) => c.sql.includes('WHERE g.id = $1'))!;
    expect(lock.params).toEqual(['s1', WS]);
  });

  it('采纳相关方：不清其他相关方建议（相关方可多选）', async () => {
    const db = fakeDb({ suggestion: [{ ...pending, scope_id: C_JS, scope_kind: 'client' }] });
    await acceptScopeSuggestion(db, { bindMeeting: vi.fn(async () => undefined) }, WS, 's1', null);
    expect(writes(db)).toEqual(['UPDATE mn_scope_suggestions SET']);
  });

  it('不存在 / 已处理 / 分组已归档 → 带错误码，不绑定', async () => {
    const bindMeeting = vi.fn(async () => undefined);
    await expect(acceptScopeSuggestion(fakeDb(), { bindMeeting }, WS, 's1', null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      acceptScopeSuggestion(fakeDb({ suggestion: [{ ...pending, state: 'rejected' }] }), { bindMeeting }, WS, 's1', null),
    ).rejects.toMatchObject({ code: 'NOT_PENDING' });
    await expect(
      acceptScopeSuggestion(fakeDb({ suggestion: [{ ...pending, scope_status: 'archived' }] }), { bindMeeting }, WS, 's1', null),
    ).rejects.toMatchObject({ code: 'SCOPE_ARCHIVED' });
    expect(bindMeeting).not.toHaveBeenCalled();
  });

  it('更换只绑定指定目标，原建议驳回，项目的其他待定建议清理', async () => {
    const db = fakeDb({suggestion: [pending], targets: [{id: P_GY}]});
    const bindMeeting = vi.fn();
    await replaceScopeSuggestion(db, {bindMeeting}, WS, 's1', null, P_GY);
    expect(bindMeeting).toHaveBeenCalledWith(P_GY, M1, {workspaceId:WS, boundBy: undefined, reason: 'suggestion-replaced:s1'});
    expect(db.calls.find(c => c.sql.includes('SELECT id FROM mn_scopes WHERE id='))?.params).toEqual([P_GY,WS,'project']);
    expect(db.calls.some(c => c.params[2] === 'rejected')).toBe(true);
    expect(writes(db)).toEqual(['UPDATE mn_scope_suggestions SET','UPDATE mn_scope_suggestions SET','DELETE FROM mn_scope_suggestions']);
  });

  it('不可用的替换目标不改变建议和绑定', async () => {
    const db = fakeDb({suggestion:[pending]});
    const bindMeeting = vi.fn();
    await expect(replaceScopeSuggestion(db,{bindMeeting},WS,'s1',null,C_JS)).rejects.toMatchObject({code:'INVALID_TARGET'});
    expect(writes(db)).toEqual([]);
    expect(bindMeeting).not.toHaveBeenCalled();
  });

  it('批量采纳遇到同会议多个项目时整批不写入，驳回允许多选', async () => {
    const db = fakeDb({choices:[{meetingId:M1,kind:'project',id:'s1'}, {meetingId:M1,kind:'project',id:'s2'}]});
    const bindMeeting = vi.fn();
    await expect(decideSuggestionBatch(db,{bindMeeting},WS,['s1','s2'],'accept',null)).rejects.toMatchObject({code:'PROJECT_CONFLICT'});
    expect(writes(db)).toEqual([]);
    expect(await decideSuggestionBatch(db,{bindMeeting},WS,['s1','s2'],'reject',null)).toEqual({processed:1, skipped:1});
    expect(bindMeeting).not.toHaveBeenCalled();
  });

  it('驳回：只改待定的；记住驳回人', async () => {
    const db = fakeDb({ suggestion: [pending] });
    const r = await rejectScopeSuggestion(db, WS, 's1', 'user-uuid');
    expect(r).toMatchObject({ state: 'rejected' });
    const upd = db.calls.find((c) => c.sql.includes('UPDATE mn_scope_suggestions'))!;
    expect(upd.sql).toMatch(/state = 'pending'/);
    expect(upd.params).toEqual(['s1', WS, 'rejected', 'user-uuid']);
  });
});

describe('summarizeSuggestionStats', () => {
  it('采纳率 = 采纳 / (采纳 + 驳回)，按类型和名次', () => {
    const s = summarizeSuggestionStats([
      { scope_kind: 'project', state: 'accepted', rank: 1, n: 6 },
      { scope_kind: 'project', state: 'accepted', rank: 2, n: 2 },
      { scope_kind: 'project', state: 'rejected', rank: 1, n: 2 },
      { scope_kind: 'project', state: 'pending', rank: 1, n: 40 },
      { scope_kind: 'client', state: 'pending', rank: 1, n: 10 },
    ]);
    expect(s.project).toEqual({ pending: 40, accepted: 8, rejected: 2, adoption: 0.8, acceptedByRank: { 1: 6, 2: 2, 3: 0 } });
    expect(s.client).toEqual({ pending: 10, accepted: 0, rejected: 0, adoption: null, acceptedByRank: { 1: 0, 2: 0, 3: 0 } });
  });
});
