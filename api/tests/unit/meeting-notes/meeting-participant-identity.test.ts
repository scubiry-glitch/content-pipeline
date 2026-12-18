import { describe, expect, it, vi } from 'vitest';
import {
  confirmMeetingParticipantBinding,
  listMeetingParticipantReview,
  observeMeetingParticipants,
  resolveConfirmedMeetingParticipant,
} from '../../../src/modules/meeting-notes/review/meetingParticipantIdentity.js';

describe('meetingParticipantIdentity', () => {
  it('保留已排除标签的记录，并从待绑定人员中移出', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{
      id: 'a1', raw_label: '采购流程', normalized_label: '采购流程', status: 'rejected',
    }] });
    const items = await listMeetingParticipantReview({db:{query}} as any, 'meeting-1');
    expect(items[0]).toMatchObject({status:'rejected', needsReview:false, candidates:[]});
    expect(query).toHaveBeenCalledTimes(1);
  });
  it.each(['说话人 01', '说话人A'])('stores %s only as a meeting-local ASR observation', async (label) => {
    const query = vi.fn(async () => ({ rows: [] }));
    const deps = { db: { query } } as any;

    await observeMeetingParticipants(deps, 'asset_legacy_1', [
      { rawLabel: label, source: 'parseMeeting' },
    ]);

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('INSERT INTO mn_meeting_participants');
    expect(sql).not.toContain('mn_people');
    expect(params.slice(0, 4)).toEqual([
      'asset_legacy_1',
      label,
      label,
      'generic_asr',
    ]);
  });

  it('does not observe labels that are clearly not people', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const deps = { db: { query } } as any;

    await observeMeetingParticipants(deps, 'meeting-1', [{ rawLabel: '第七部分' }]);

    expect(query).not.toHaveBeenCalled();
  });

  it('returns only an explicitly confirmed binding', async () => {
    const query = vi.fn(async () => ({
      rows: [{ normalized_label: '说话人1', person_id: 'a1b2c3d4-1111-4222-8333-123456789abc' }],
    }));
    const deps = { db: { query } } as any;

    await expect(resolveConfirmedMeetingParticipant(deps, 'asset_legacy_1', '说话人1')).resolves.toBe(
      'a1b2c3d4-1111-4222-8333-123456789abc',
    );
    expect(query.mock.calls[0][0]).toContain("status = 'confirmed'");
    expect(query.mock.calls[0][1]).toEqual(['asset_legacy_1']);
  });

  describe('确认绑定时记录称呼', () => {
    const person = 'a1b2c3d4-1111-4222-8333-123456789abc';
    async function confirm(rawLabel: string, opts: Record<string, unknown> = {}) {
      const calls: Array<{ sql: string; params: unknown[] }> = [];
      const query = vi.fn(async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        if (/FOR UPDATE OF a, mp/.test(sql)) {
          return { rows: [{
            id: 'part-1', raw_label: rawLabel, normalized_label: rawLabel, status: 'pending', content: '零售部胡总汇报。',
            meeting_workspace: 'ws-1', person_id: person, canonical_name: '胡胜', workspace_id: 'ws-1',
            person_kind: 'person', person_org: '零售部', person_role: '副总',
          }] };
        }
        if (/UPDATE mn_people p/.test(sql)) return { rows: [{ id: person }] };
        if (/SET confirmed_person_id/.test(sql)) return { rows: [{ id: 'part-1' }] };
        if (/FROM mn_people/.test(sql)) return { rows: [] };
        return { rows: [{}] };
      });
      const result = await confirmMeetingParticipantBinding({ db: { query } } as any, 'meeting-1', 'part-1', person, 'ws-1', opts as any);
      return { calls, result, sqls: calls.map((c) => c.sql) };
    }

    it('绑定查询从人物子查询取出单位和职务', async () => {
      const { sqls } = await confirm('胡总');
      const fields = sqls[0].match(/JOIN LATERAL\s*\(\s*SELECT\s+([^()]+?)\s+FROM mn_people/i)?.[1];
      expect(fields?.split(/\s*,\s*/)).toEqual(expect.arrayContaining(['org', 'role']));
    });

    it('确认的是称呼 → 把称呼、单位、职务、会议写到人物档案', async () => {
      const { sqls, calls, result } = await confirm('胡总');
      expect(result.target.canonicalName).toBe('胡胜');
      const i = sqls.findIndex((sql) => /UPDATE mn_people p/.test(sql));
      expect(i).toBeGreaterThan(0);
      expect(sqls[i]).toContain("'callSigns'");
      expect(calls[i].params).toEqual([person, '胡总', '零售部', '副总', 'meeting-1']);
    });

    it('显式给出的单位优先于档案上的单位', async () => {
      const { calls, sqls } = await confirm('胡总', { unit: '南京分行' });
      const i = sqls.findIndex((sql) => /UPDATE mn_people p/.test(sql));
      expect(calls[i].params.slice(1, 3)).toEqual(['胡总', '南京分行']);
    });

    it.each(['说话人2', '胡胜', '胡胜总', '采购流程'])('确认的不是称呼（%s）→ 不写人物档案', async (label) => {
      const { sqls } = await confirm(label);
      expect(sqls.some((sql) => /UPDATE mn_people p/.test(sql))).toBe(false);
    });
  });
});

it('确认原稿里未进名单的编号后同步名单，保留已有成员', async () => {
  const label = '803-说话人03';
  const query = vi.fn(async (sql: string, params?: any[]) => {
    if (sql.includes('FOR UPDATE OF a, mp')) return { rows: [{
      raw_label: label, normalized_label: label, status: 'pending', source_observation: true,
      content: label + '(00:00:01): 进度我来汇报。', meeting_workspace: 'w',
      person_id: 'p', canonical_name: '林明', workspace_id: 'w', person_kind: 'person',
    }] };
    if (sql.includes('SET confirmed_person_id')) return { rows: [{ id: 'part' }] };
    if (sql.includes('SELECT metadata FROM assets')) return { rows: [{ metadata: { participants: ['小李'] } }] };
    return { rows: [] };
  });
  await confirmMeetingParticipantBinding({ db: { query } }, 'meeting', 'part', 'p', 'w');
  const args = query.mock.calls.find(([sql]) => sql.includes('UPDATE assets'))?.[1];
  expect(JSON.parse(args![3])).toEqual(['小李', {rawLabel: label, id: 'p', name: '林明', confirmedPersonId: 'p'}]);
});
