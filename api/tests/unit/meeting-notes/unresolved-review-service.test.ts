import { describe, it, expect, vi } from 'vitest';
import {
  listUnresolvedMentions, resolveUnresolvedMention,
} from '../../../src/modules/meeting-notes/review/unresolvedReviewService.js';

describe('listUnresolvedMentions', () => {
  it('NaN limit 回退到默认值 100（有限数）', async () => {
    const calls: { sql: string; params: any[] }[] = [];
    const db = { query: vi.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      return { rows: [] };
    }) };
    await listUnresolvedMentions(db as any, { limit: Number('abc') });
    expect(Number.isFinite(calls[0].params[1])).toBe(true);
    expect(calls[0].params[1]).toBe(100);
  });

  it('按 status 过滤、按 occurrences 排序、映射行', async () => {
    const calls: { sql: string; params: any[] }[] = [];
    const db = { query: vi.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      return { rows: [{
        id: 'u1', meeting_id: 'm1', raw_name: '张总', normalized_name: '张总',
        occurrences: 3, status: 'pending', created_at: '2026-07-11',
      }] };
    }) };
    const rows = await listUnresolvedMentions(db as any, { status: 'pending', limit: 50 });
    expect(calls[0].sql).toMatch(/FROM mn_unresolved_mentions/i);
    expect(calls[0].sql).toMatch(/ORDER BY occurrences DESC/i);
    expect(calls[0].params).toEqual(['pending', 50]);
    expect(rows[0]).toMatchObject({ id: 'u1', meetingId: 'm1', rawName: '张总', occurrences: 3, status: 'pending' });
  });
});

describe('resolveUnresolvedMention', () => {
  it('置 resolved；命中 true / 未命中 false', async () => {
    const hit = { query: vi.fn(async () => ({ rows: [{ id: 'u1' }] })) };
    expect(await resolveUnresolvedMention(hit as any, 'u1')).toBe(true);
    const miss = { query: vi.fn(async () => ({ rows: [] })) };
    expect(await resolveUnresolvedMention(miss as any, 'x')).toBe(false);
  });
});

// ---------- 学习闭环 ----------
import {
  bindUnresolvedMention, ignoreUnresolvedMention, rejectMentionCandidate,
} from '../../../src/modules/meeting-notes/review/unresolvedReviewService.js';

function fakeDb(state: { mention: any; person?: any; others?: any[] }) {
  const calls: { sql: string; params: any[] }[] = [];
  const db = {
    calls,
    query: vi.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (/FROM mn_unresolved_mentions m\b/i.test(sql) && /WHERE m.id/i.test(sql)) return { rows: state.mention ? [state.mention] : [] };
      if (/SELECT id::text, canonical_name, aliases, workspace_id::text/i.test(sql)) return { rows: state.person ? [state.person] : [] };
      if (/alias_owner/i.test(sql)) return { rows: state.others ?? [] };
      if (/UPDATE mn_unresolved_mentions/i.test(sql)) return { rows: [{ id: 'x' }, { id: 'y' }].slice(0, /normalized_name/.test(sql) ? 2 : 1) };
      return { rows: [] };
    }),
  };
  return db;
}

const mention = { id: 'u1', meeting_id: 'm1', raw_name: '王 丽', normalized_name: '王丽', workspace_id: 'ws-1' };

describe('bindUnresolvedMention', () => {
  it('绑定 → 名字写回别名（带来源），本条与同工作区同名待处理一起结案', async () => {
    const db = fakeDb({ mention, person: { id: 'p1', canonical_name: '王黎', aliases: [], workspace_id: 'ws-1' } });
    const r = await bindUnresolvedMention(db as any, 'u1', 'p1');
    expect(r).toMatchObject({ ok: true, aliasAdded: '王丽', scope: 'workspace' });
    const upd = db.calls.find((c) => /UPDATE mn_people/i.test(c.sql))!;
    expect(upd.sql).toMatch(/array_append/);
    expect(upd.sql).toMatch(/alias_sources/);
    expect(upd.params).toContain('王丽');
    expect(db.calls.some((c) => /UPDATE mn_unresolved_mentions[\s\S]*resolution = 'bound'/i.test(c.sql))).toBe(true);
  });

  it('仅姓称谓（王总）不进全局别名，只写本场绑定', async () => {
    const db = fakeDb({ mention: { ...mention, raw_name: '王总', normalized_name: '王总' }, person: { id: 'p1', canonical_name: '王黎', aliases: [], workspace_id: 'ws-1' } });
    const r = await bindUnresolvedMention(db as any, 'u1', 'p1');
    expect(r).toMatchObject({ ok: true, aliasAdded: null, scope: 'meeting' });
    expect(db.calls.some((c) => /UPDATE mn_people/i.test(c.sql))).toBe(false);
    expect(db.calls.some((c) => /participantOverrides/.test(c.sql))).toBe(true);
  });

  it('别名已属于工作区另一人 → 不加全局别名（避免歧义），改写本场绑定', async () => {
    const db = fakeDb({ mention, person: { id: 'p1', canonical_name: '王黎', aliases: [], workspace_id: 'ws-1' }, others: [{ alias_owner: 'p2' }] });
    const r = await bindUnresolvedMention(db as any, 'u1', 'p1');
    expect(r).toMatchObject({ aliasAdded: null, scope: 'meeting', conflictWith: ['p2'] });
  });

  it('跨工作区绑定拒绝', async () => {
    const db = fakeDb({ mention, person: { id: 'p1', canonical_name: '王黎', aliases: [], workspace_id: 'ws-2' } });
    await expect(bindUnresolvedMention(db as any, 'u1', 'p1')).rejects.toMatchObject({ code: 'WS_MISMATCH' });
  });
});

describe('ignore / reject', () => {
  it('忽略 → 写工作区忽略名单 + 同名一起结案', async () => {
    const db = fakeDb({ mention: { ...mention, raw_name: '主持人', normalized_name: '主持人' } });
    const r = await ignoreUnresolvedMention(db as any, 'u1', '角色称呼');
    expect(r.ok).toBe(true);
    const ins = db.calls.find((c) => /INSERT INTO mn_name_ignore/i.test(c.sql))!;
    expect(ins.params).toEqual(['ws-1', '主持人', '角色称呼']);
  });

  it('驳回候选 → 记入 rejected_ids 并从 candidates 移除', async () => {
    const db = fakeDb({ mention });
    await rejectMentionCandidate(db as any, 'u1', 'p9');
    const upd = db.calls.find((c) => /UPDATE mn_unresolved_mentions/i.test(c.sql))!;
    expect(upd.sql).toMatch(/rejected_ids/);
    expect(upd.params).toEqual(['u1', 'p9']);
  });
});

describe('工作区人名认领', () => {
  it('按工作区和会议过滤后取前 N 条，返回盘点原因和独立场数', async () => {
    const query=vi.fn(async (sql:string, params?:unknown[]) => ({rows:[{
      id:'id', raw_name:'王晓晴',normalized_name:'王晓晴',status:'pending',
      roster_review:{meetings:1,reason:'insufficient'},workspace_id:'here',
    }]}));
    const result=await listUnresolvedMentions({query},{workspaceId:'here',meetingId:'meeting'});
    expect(query.mock.calls[0][0]).toMatch(/m\.workspace_id\s*=\s*\$3/);
    expect(query.mock.calls[0][1]).toEqual(['pending',100,'here','meeting']);
    expect(result[0].rosterReview).toEqual({meetings:1,reason:'insufficient'});
  });
  it('不允许通过其他工作区的 mention id 对其绑定、忽略或驳回', async()=>{
    const query=vi.fn(async (sql:string, params?:unknown[]) => {
      expect(sql).toContain('workspace_id');
      expect(params).toContain('here');
      return {rows:[]};
    });
    await expect(bindUnresolvedMention({query},'id','p',{workspaceId:'here'})).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(ignoreUnresolvedMention({query},'id',undefined,'here')).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(await resolveUnresolvedMention({query},'id','here')).toBe(false);
    expect(await rejectMentionCandidate({query},'id','p','here')).toBe(false);
  });
});
