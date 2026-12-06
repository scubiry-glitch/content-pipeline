import { describe, it, expect, vi } from 'vitest';
import { PersonRoster } from '../../../src/modules/meeting-notes/runs/personRoster.js';

interface Fixture {
  members: any[];
  attendees?: string[];
  overrides?: Record<string, string>;
  participants?: Array<{ normalized_label: string; confirmed_person_id: string | null }>;
  ignored?: string[];
  rejected?: Array<{ normalized_name: string; ids: string[] }>;
}

function deps(f: Fixture) {
  const db = {
    query: vi.fn(async (sql: string) => {
      if (/FROM mn_people p/i.test(sql)) return { rows: f.members.map((m) => ({ workspace_id: 'ws-1', person_kind: 'person', ...m })) };
      if (/AS ws_id/i.test(sql)) return { rows: [{ ws_id: 'ws-1', overrides: f.overrides ?? null }] };
      if (/FROM mn_meeting_participants/i.test(sql)) return { rows: f.participants ?? [] };
      if (/AS attendee_id/i.test(sql)) return { rows: (f.attendees ?? []).map((id) => ({ attendee_id: id })) };
      if (/FROM mn_name_ignore/i.test(sql)) return { rows: (f.ignored ?? []).map((n) => ({ normalized_name: n })) };
      if (/rejected_ids/i.test(sql)) return { rows: f.rejected ?? [] };
      return { rows: [] };
    }),
  };
  const embedding = { embed: vi.fn(), embedBatch: vi.fn() };
  return { db, embedding } as any;
}

describe('PersonRoster', () => {
  it('build 载入成员并按 canonical / 别名精确解析', async () => {
    const d = deps({ members: [{ id: 'mp-1', canonical_name: '张伟', aliases: ['张总监'] }] });
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(roster.size).toBe(1);
    expect(roster.resolve('张伟')).toBe('mp-1');
    expect(roster.resolve('张总监')).toBe('mp-1');
  });

  it('不再对人名做 embedding（向量对 2–3 字中文名无区分度）', async () => {
    const d = deps({ members: [{ id: 'mp-1', canonical_name: '王芳', aliases: [] }] });
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(await roster.resolveAsync('李明')).toBeNull();
    expect(d.embedding.embed).not.toHaveBeenCalled();
  });

  it('称谓：本场参会人里唯一的王 → 王总 绑定', async () => {
    const d = deps({
      members: [{ id: 'a', canonical_name: '王林', aliases: [] }, { id: 'b', canonical_name: '王黎', aliases: [] }],
      attendees: ['a'],
    });
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(await roster.resolveAsync('王总')).toBe('a');
  });

  it('本场绑定（participantOverrides / 已确认参会人）优先', async () => {
    const d = deps({
      members: [{ id: 'a', canonical_name: '赵一萌', aliases: [] }, { id: 'b', canonical_name: '孙鹏', aliases: [] }],
      overrides: { '说话人2': 'a' },
      participants: [{ normalized_label: '说话人5', confirmed_person_id: 'b' }],
    });
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(roster.resolve('说话人2')).toBe('a');
    expect(roster.resolve('说话人 5')).toBe('b');
  });

  it('命不中：不返回 id、带候选记入 unresolved、绝不 INSERT mn_people', async () => {
    const d = deps({ members: [{ id: 'mp-1', canonical_name: '王黎', aliases: [] }] });
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(roster.resolve('王丽')).toBeNull();
    expect(roster.resolve('陌生人')).toBeNull();
    const u = roster.unresolved;
    expect(u.map((x) => x.normalized)).toEqual(['王丽', '陌生人']);
    expect(u[0].candidates[0]).toMatchObject({ id: 'mp-1', tier: 'pinyin' });
    const inserted = (d.db.query as any).mock.calls.some((c: any[]) => /INSERT INTO mn_people/i.test(c[0]));
    expect(inserted).toBe(false);
  });

  it('占位 / 忽略名单 / 空名不进 unresolved', async () => {
    const d = deps({ members: [], ignored: ['主持人'] });
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(roster.resolve('（列席）')).toBeNull();
    expect(roster.resolve('说话人7')).toBeNull();
    expect(roster.resolve('主持人')).toBeNull();
    expect(roster.unresolved).toEqual([]);
  });

  it('被人工驳回的候选不再推荐', async () => {
    const d = deps({
      members: [{ id: 'mp-1', canonical_name: '王黎', aliases: [] }],
      rejected: [{ normalized_name: '王丽', ids: ['mp-1'] }],
    });
    const roster = await PersonRoster.build(d, 'meeting-1');
    roster.resolve('王丽');
    expect(roster.unresolved[0].candidates).toEqual([]);
  });

  it('flushUnresolved upsert 名字 + 候选 + 工作区', async () => {
    const d = deps({ members: [{ id: 'mp-1', canonical_name: '张伟', aliases: [] }] });
    const roster = await PersonRoster.build(d, 'meeting-1');
    roster.resolve('陌生甲');
    roster.resolve('陌生甲');
    roster.resolve('陌生乙');
    expect(await roster.flushUnresolved(d, 'meeting-1')).toBe(2);
    const upserts = (d.db.query as any).mock.calls.filter((c: any[]) => /INSERT INTO mn_unresolved_mentions/i.test(c[0]));
    expect(upserts.length).toBe(2);
    expect(upserts[0][0]).toMatch(/ON CONFLICT \(meeting_id, normalized_name\)/i);
    expect(upserts[0][1]).toEqual(['meeting-1', '陌生甲', '陌生甲', 2, 'ws-1', '[]', 'none']);
  });

  it('promptHint 列出参会人在前的标准名 + 别名', async () => {
    const d = deps({
      members: [{ id: 'a', canonical_name: '王林', aliases: ['王总'] }, { id: 'b', canonical_name: '张伟', aliases: [] }],
      attendees: ['b'],
    });
    const roster = await PersonRoster.build(d, 'meeting-1');
    const hint = roster.promptHint();
    expect(hint).toMatch(/张伟[\s\S]*王林（别名：王总）/);
  });

  it('addMember 让新建的人在本 run 内立即可解析', async () => {
    const d = deps({ members: [] });
    const roster = await PersonRoster.build(d, 'meeting-1');
    roster.addMember({ id: 'n1', canonicalName: '刘潇', aliases: [], personKind: null });
    expect(roster.resolve('刘潇')).toBe('n1');
  });
});
