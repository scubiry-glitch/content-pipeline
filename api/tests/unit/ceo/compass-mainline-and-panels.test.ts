/**
 * Compass 主线维护 + 四段时间饼 + 近期漂移过滤 + CEO 身份设置单元测试
 */
import { describe, it, expect } from 'vitest';
import { classifyMeetingAgainstLines } from '../../../src/modules/ceo/aggregators/attention-alloc.js';
import {
  getTimePie,
  getDriftRadar,
  promoteToMainline,
  archiveStrategicLine,
} from '../../../src/modules/ceo/rooms/compass/service.js';
import { getCeoIdentity, saveCeoIdentity } from '../../../src/modules/ceo/shared/identity.js';

describe('classifyMeetingAgainstLines', () => {
  const lines = [
    { id: 'l1', scope_id: 'scope-gy', name: '贵阳旅居', kind: 'main' },
    { id: 'l2', scope_id: null, name: '贝壳×江苏银行存量资产盘活合作', kind: 'main' },
    { id: 'l3', scope_id: null, name: '候鸟项目结算分账', kind: 'branch' },
  ];

  it('按 scope_id / 名称关键词准确区分 main / branch / firefighting / unmapped', () => {
    expect(classifyMeetingAgainstLines({ title: '一期上线讨论', scopeIds: ['scope-gy'] }, lines)).toBe('main');
    expect(classifyMeetingAgainstLines({ title: '江苏银行资产盘活方案评审' }, lines)).toBe('main');
    expect(classifyMeetingAgainstLines({ title: '候鸟项目结算对接' }, lines)).toBe('branch');
    expect(classifyMeetingAgainstLines({ title: '贵阳旅居线上故障紧急排查' }, lines)).toBe('firefighting');
    expect(classifyMeetingAgainstLines({ title: '行政年会场地讨论' }, lines)).toBe('unmapped');
  });
});

describe('getTimePie', () => {
  it('本周无会议时回退近 7 天，并单列「未归入主线」一段', async () => {
    let meetingQueryCalls = 0;
    const deps: any = {
      db: {
        query: async (sql: string) => {
          if (/FROM ceo_strategic_lines/.test(sql)) {
            return { rows: [{ id: 'l1', scope_id: 's-gy', name: '贵阳旅居', kind: 'main' }] };
          }
          if (/FROM v_mn_meeting/.test(sql)) {
            meetingQueryCalls++;
            if (meetingQueryCalls === 1) return { rows: [] }; // 本周空
            return {
              rows: [
                { id: 'm1', title: '贵阳旅居例会', duration_min: 60, scope_ids: ['s-gy'], scope_names: ['贵阳旅居'] },
                { id: 'm2', title: '内部杂项沟通', duration_min: 120, scope_ids: [], scope_names: [] },
              ],
            };
          }
          return { rows: [] };
        },
      },
    };
    const pie = await getTimePie(deps, 'ws-1', undefined, { nowIso: '2026-12-07T02:00:00.000Z' });
    expect(pie.windowLabel).toBe('近 7 天');
    expect(pie.totalHours).toBe(3);
    expect(pie.segments.map((s) => s.kind)).toEqual(['main', 'branch', 'firefighting', 'unmapped']);
    expect(pie.segments.find((s) => s.kind === 'main')?.hours).toBe(1);
    expect(pie.segments.find((s) => s.kind === 'unmapped')?.hours).toBe(2);
    expect(pie.verdict).toContain('未归入主线');
  });
});

describe('getDriftRadar', () => {
  it('主列表仅返回近 4 周更新过的漂移，旧条目归入 historicalItems', async () => {
    const deps: any = {
      db: {
        query: async (sql: string) => {
          if (/FROM ceo_strategic_lines/.test(sql)) {
            return {
              rows: [
                {
                  id: 'd-new', name: '数据商业化合规路径分裂', alignment_score: 0.4, description: '近期出现分裂',
                  established_at: '2026-12-07T00:00:00Z', updated_at: '2026-12-07T00:00:00Z',
                  last_active_at: '2026-12-07T00:00:00Z', weeks: 0,
                },
                {
                  id: 'd-old', name: '集团分析·外部节奏', alignment_score: 0.22, description: '半年前旧记录',
                  established_at: '2026-04-30T00:00:00Z', updated_at: '2026-04-30T00:00:00Z',
                  last_active_at: '2026-04-30T00:00:00Z', weeks: 31,
                },
              ],
            };
          }
          return { rows: [] };
        },
      },
    };
    const res = await getDriftRadar(deps, 'ws-1', undefined, { nowIso: '2026-12-08T00:00:00Z' });
    expect(res.items.map((x) => x.name)).toEqual(['数据商业化合规路径分裂']);
    expect(res.historicalItems.map((x) => x.name)).toEqual(['集团分析·外部节奏']);
    expect(res.historicalItems[0].updatedAt).toBe('2026-04-30');
  });
});

describe('主线维护（升为主线 / 归档）自动触发重分类', () => {
  it('promoteToMainline 创建主线并入队 compass-say-do 重分类', async () => {
    const sqls: string[] = [];
    const deps: any = {
      db: {
        query: async (sql: string) => {
          sqls.push(sql);
          if (/SELECT id::text AS id FROM mn_scopes/.test(sql)) return { rows: [{ id: 'scope-gy' }] };
          if (/SELECT id::text AS id FROM ceo_strategic_lines/.test(sql)) return { rows: [] };
          if (/INSERT INTO ceo_strategic_lines/.test(sql)) return { rows: [{ id: 'line-gy' }] };
          if (/INSERT INTO mn_runs/.test(sql)) return { rows: [{ id: 'run-saydo-1' }] };
          return { rows: [] };
        },
      },
    };
    const res = await promoteToMainline(deps, '61307c1b-f493-45d2-803d-1250ad26c14c', { name: '贵阳旅居' });
    expect(res.ok).toBe(true);
    expect(res.id).toBe('line-gy');
    expect(res.created).toBe(true);
    expect(sqls.some((s) => /INSERT INTO ceo_strategic_lines/.test(s))).toBe(true);
    expect(sqls.some((s) => /INSERT INTO mn_runs/.test(s))).toBe(true);
  });

  it('archiveStrategicLine 将主线置为 retired 并入队重分类', async () => {
    const sqls: string[] = [];
    const deps: any = {
      db: {
        query: async (sql: string) => {
          sqls.push(sql);
          if (/UPDATE ceo_strategic_lines/.test(sql)) return { rows: [{ id: 'line-old', ws_id: 'ws-1' }] };
          if (/INSERT INTO mn_runs/.test(sql)) return { rows: [{ id: 'run-saydo-2' }] };
          return { rows: [] };
        },
      },
    };
    const res = await archiveStrategicLine(deps, '61307c1b-f493-45d2-803d-1250ad26c14c', '11111111-1111-4111-8111-111111111111');
    expect(res.ok).toBe(true);
    expect(sqls.some((s) => /SET status = 'retired'/.test(s))).toBe(true);
  });
});

describe('CEO 身份设置（我是谁）', () => {
  it('优先读取 workspaces.settings->ceoIdentity，不靠高频发言猜测', async () => {
    const db = {
      query: async (sql: string) => {
        if (/FROM workspaces/.test(sql)) {
          return { rows: [{ identity: { selfPersonId: '46a8d5b8-864c-4b3b-bd54-70717b7ffb1f', selfPersonName: '赵一濛' } }] };
        }
        if (/FROM mn_people/.test(sql)) {
          return { rows: [{ id: '46a8d5b8-864c-4b3b-bd54-70717b7ffb1f', name: '赵一濛' }] };
        }
        return { rows: [] };
      },
    };
    const id = await getCeoIdentity(db, '61307c1b-f493-45d2-803d-1250ad26c14c');
    expect(id).toEqual({
      selfPersonId: '46a8d5b8-864c-4b3b-bd54-70717b7ffb1f',
      selfPersonName: '赵一濛',
      source: 'configured',
    });
  });

  it('saveCeoIdentity 校验人物存在后写入 workspaces.settings', async () => {
    const calls: string[] = [];
    const db = {
      query: async (sql: string) => {
        calls.push(sql);
        if (/FROM mn_people/.test(sql)) {
          return { rows: [{ id: '46a8d5b8-864c-4b3b-bd54-70717b7ffb1f', name: '赵一濛' }] };
        }
        if (/FROM workspaces/.test(sql)) {
          return { rows: [{ identity: { selfPersonId: '46a8d5b8-864c-4b3b-bd54-70717b7ffb1f', selfPersonName: '赵一濛' } }] };
        }
        return { rows: [] };
      },
    };
    const res = await saveCeoIdentity(db, '61307c1b-f493-45d2-803d-1250ad26c14c', '46a8d5b8-864c-4b3b-bd54-70717b7ffb1f');
    expect(res.ok).toBe(true);
    expect(res.identity?.selfPersonName).toBe('赵一濛');
    expect(calls.some((s) => /UPDATE workspaces/.test(s))).toBe(true);
  });
});
