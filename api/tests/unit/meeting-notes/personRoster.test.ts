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

describe('PersonRoster · 同稿会议复用绑定', () => {
  function depsWithTwin(f: Fixture, twin: Array<{ normalized_label: string; confirmed_person_id: string; canonical_name: string }>) {
    const base = deps(f);
    const inner = base.db.query;
    base.db.query = vi.fn(async (sql: string, params: string[]) => {
      if (/t\.workspace_id <> s\.workspace_id/.test(sql)) {
        expect(params).toEqual(['meeting-1']);
        return { rows: twin };
      }
      return inner(sql, params);
    });
    return base;
  }

  it('另一工作区同稿会议已确认的「说话人2」按标准名对到本工作区成员', async () => {
    const d = depsWithTwin(
      { members: [{ id: 'w1', canonical_name: '王一帆', aliases: [] }, { id: 'o1', canonical_name: '袁军', aliases: [] }] },
      [{ normalized_label: '说话人2', confirmed_person_id: 'other-ws-person', canonical_name: '王一帆' }],
    );
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(roster.resolve('说话人2')).toBe('w1');
    expect(roster.match('说话人2').tier).toBe('meeting_binding');
    // 同稿会议里确认过的说话人也是这一场的参会人，用于称谓消歧
    expect(roster.attendees()).toContain('w1');
    expect(roster.resolve('说话人1')).toBeNull();
  });

  it('对方的人在本工作区名册里没有、或同名对应多人时不复制（不造人）', async () => {
    const d = depsWithTwin(
      { members: [{ id: 'a', canonical_name: '张伟', aliases: [] }, { id: 'b', canonical_name: '张伟', aliases: [] }] },
      [
        { normalized_label: '说话人1', confirmed_person_id: 'x1', canonical_name: '李强' },
        { normalized_label: '说话人2', confirmed_person_id: 'x2', canonical_name: '张伟' },
      ],
    );
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(roster.resolve('说话人1')).toBeNull();
    expect(roster.resolve('说话人2')).toBeNull();
    expect(roster.attendees()).toEqual([]);
  });

  it('本场自己的绑定优先于同稿会议的绑定', async () => {
    const d = depsWithTwin(
      {
        members: [{ id: 'a', canonical_name: '刘静', aliases: [] }, { id: 'b', canonical_name: '姜斌', aliases: [] }],
        participants: [{ normalized_label: '说话人1', confirmed_person_id: 'b' }],
      },
      [{ normalized_label: '说话人1', confirmed_person_id: 'x1', canonical_name: '刘静' }],
    );
    const roster = await PersonRoster.build(d, 'meeting-1');
    expect(roster.resolve('说话人1')).toBe('b');
  });

  it('同稿查询失败时照常建花名册', async () => {
    const base = deps({ members: [{ id: 'a', canonical_name: '刘静', aliases: [] }] });
    base.db.query = vi.fn(async (sql: string) => {
      if (/t\.workspace_id <> s\.workspace_id/.test(sql)) throw new Error('relation missing');
      return (deps({ members: [{ id: 'a', canonical_name: '刘静', aliases: [] }] }).db.query as any)(sql);
    });
    const roster = await PersonRoster.build(base, 'meeting-1');
    expect(roster.resolve('刘静')).toBe('a');
  });
});

describe('PersonRoster · 称呼记录与单位', () => {
  const members = [
    { id: 'hs', canonical_name: '胡胜', aliases: [], call_signs: [{ label: '胡总', unit: '零售部' }, { label: '说话人1', unit: 'x' }] },
    { id: 'hn', canonical_name: '胡宁', aliases: [], call_signs: [{ label: '胡总', unit: '南京分行' }] },
  ];
  function depsWithDoc(overrides: Record<string, string> | null, content: string | null) {
    const base = deps({ members, overrides });
    const inner = base.db.query;
    base.db.query = vi.fn(async (sql: string) => {
      if (/AS ws_id/.test(sql)) return { rows: [{ ws_id: 'ws-1', overrides, content }] };
      return inner(sql);
    });
    return base;
  }

  it('promptHint 列出参会人被确认过的称呼；占位标签不当称呼', async () => {
    const roster = await PersonRoster.build(depsWithDoc({ 说话人2: 'hs' }, null), 'meeting-1');
    const hint = roster.promptHint();
    expect(hint).toContain('胡胜（别名：胡总）');
    expect(hint).toContain('胡宁');
    expect(hint).not.toContain('说话人1');
  });

  it('参会人有两个同称呼记录时按原文单位绑定；单位都出现或原文为空时不绑', async () => {
    const overrides = { 说话人2: 'hs', 说话人3: 'hn' };
    expect((await PersonRoster.build(depsWithDoc(overrides, '零售部先汇报'), 'meeting-1')).match('胡总'))
      .toMatchObject({ personId: 'hs', tier: 'call_sign' });
    for (const content of ['零售部和南京分行都到会', null, '']) {
      expect((await PersonRoster.build(depsWithDoc(overrides, content), 'meeting-1')).match('胡总').personId).toBeNull();
    }
  });

  it('称呼对应的不是参会人时只给候选，不绑定', async () => {
    const roster = await PersonRoster.build(depsWithDoc(null, '零售部先汇报'), 'meeting-1');
    const r = roster.match('胡总');
    expect(r.personId).toBeNull();
    expect(r.candidates[0]).toMatchObject({ id: 'hs', tier: 'call_sign' });
  });
});
