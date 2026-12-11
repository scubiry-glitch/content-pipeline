/**
 * G-T6：节奏面板的数据口径（D-T3、D-M3、D-X7）。
 * 三处口径错误：① 团队热力图用资料入库时间冒充会议发生时间，还混入 CEO 分析任务；
 * ② 节奏对比的「计划线」写死 20 小时，用户从没设过这个预算；
 * ③ 个人节奏把共享工作区的 ceo_time_roi 并入，归属不清。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getPersonalRhythm, getTeamHeatmap } from '../../../src/modules/ceo/rooms/tower/heatmap-service.js';
import { getRhythmPulse } from '../../../src/modules/ceo/rooms/tower/service.js';

const WS = '11111111-1111-1111-1111-111111111111';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** 记录 SQL 文本的假 db：不关心结果，只看查询口径 */
const recorder = () => {
  const sqls: string[] = [];
  const deps = {
    db: {
      query: async (sql: string) => {
        sqls.push(sql);
        return { rows: [] };
      },
    },
  } as any;
  return { sqls, deps };
};

describe('团队热力图的会议时间来源', () => {
  it('用 v_mn_meeting.meeting_date（会议发生时间），不用 assets.created_at（入库时间）', async () => {
    const { sqls, deps } = recorder();
    await getTeamHeatmap(deps, WS, {});
    expect(sqls.some((s) => /FROM\s+assets/.test(s))).toBe(false);
    expect(sqls.some((s) => /FROM\s+v_mn_meeting/.test(s) && /meeting_date/.test(s))).toBe(true);
  });

  it('不再把 CEO 分析任务（mn_runs）算进会议节奏', async () => {
    const { sqls, deps } = recorder();
    await getTeamHeatmap(deps, WS, {});
    expect(sqls.some((s) => /FROM\s+mn_runs/.test(s))).toBe(false);
  });
});

describe('个人节奏的工作区归属', () => {
  it('ceo_time_roi 查询不再并入共享工作区', async () => {
    const { sqls, deps } = recorder();
    await getPersonalRhythm(deps, { userId: 'u1', workspaceId: WS });
    const roi = sqls.filter((s) => /ceo_time_roi/.test(s));
    expect(roi.length).toBeGreaterThan(0);
    for (const s of roi) expect(s).not.toContain('is_shared');
  });
});

describe('节奏对比的计划线', () => {
  it('服务端不再返回写死的 20 小时', async () => {
    const { deps } = recorder();
    const res = await getRhythmPulse(deps, WS, {});
    expect(res.planLine).toBeNull();
  });

  it('前端不再用 20 小时兜底，也不画不存在的计划线', () => {
    const src = readFileSync(join(REPO, 'webapp/src/apps/ceo/rooms/Compass/RhythmPulse.tsx'), 'utf8');
    expect(src).toContain('planLine: number | null');
    expect(src).not.toContain('planLine ?? 20');
    // 计划线图例不能无条件渲染
    expect(src).toMatch(/\{view\.planLabel &&|planLabel !== null|planLine !== null/);
  });
});