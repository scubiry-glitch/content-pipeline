/**
 * CEO 调度器：默认 runner 的工作区遍历覆盖率
 *
 * 背景：非共享工作区数量超过 20 后，`LIMIT 20`（无 ORDER BY）会把排在堆序末尾的
 * 工作区静默截断——绑定该工作区的群从此收不到每日一笺。本文件回归这一行为。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CeoScheduler } from '../../../src/modules/ceo/pipelines/scheduler.js';

const ENV_KEYS = [
  'CEO_DAILY_PUSH_AUTO',
  'CEO_DAILY_PUSH_BINDINGS',
  'MOMENTS_DAILY_PUSH_WORKSPACE_APPS',
  'CEO_FEISHU_DAILY_CHAT_ID',
  'KB_FEISHU_DAILY_CHAT_ID',
  'MOMENT_DAILY_PUSH_TZ',
  'MOMENT_DAILY_PUSH_AUTO',
  'MOMENTS_CARD_ART_ENABLED',
] as const;

const saved: Record<string, string | undefined> = {};

/** 模拟 PostgreSQL 语义：SQL 里带 LIMIT n 就真的只返回前 n 行 */
function makeDb(workspaces: Array<{ id: string; name: string }>) {
  const captured: { sql: string; rows: number }[] = [];
  let candidateQueries = 0;
  const db = {
    query: async (sql: string) => {
      captured.push({ sql, rows: 0 });
      if (sql.includes('FROM workspaces WHERE is_shared IS NOT TRUE')) {
        const m = /LIMIT\s+(\d+)/i.exec(sql);
        const rows = m ? workspaces.slice(0, Number(m[1])) : workspaces;
        captured[captured.length - 1].rows = rows.length;
        return { rows };
      }
      // 选笺候选查询（每工作区一次，证明该工作区被完整遍历）
      if (sql.includes('FROM cl_moments c')) {
        candidateQueries++;
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  return { db, captured, get candidateQueries() { return candidateQueries; } };
}

function workspaceBindings(workspaces: Array<{ id: string }>): string {
  const out: Record<string, Record<string, { chatId: string }>> = {};
  for (const ws of workspaces) out[ws.id] = { 'd-daily': { chatId: `oc-${ws.id}` } };
  return JSON.stringify(out);
}

describe('CeoScheduler 默认 runner 工作区覆盖率', () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.CEO_DAILY_PUSH_AUTO = '1';
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('每日一笺默认 runner 遍历全部非共享工作区（>20 不截断，每个都走到选笺）', async () => {
    const workspaces = Array.from({ length: 25 }, (_, i) => ({ id: `ws-${i}`, name: `ws ${i}` }));
    process.env.CEO_DAILY_PUSH_BINDINGS = workspaceBindings(workspaces);
    const mock = makeDb(workspaces);

    const s = new CeoScheduler({ db: mock.db } as any, {});
    // UTC 00:35 = 北京 08:35，落在每日一笺推送窗口内
    await s.maybeMomentDailyPushTick(new Date('2026-12-17T00:35:00Z'));

    expect(mock.candidateQueries).toBe(25);
  });

  it('晨间焦点卡 runner 的工作区查询不带 LIMIT 截断', async () => {
    const workspaces = Array.from({ length: 25 }, (_, i) => ({ id: `ws-${i}`, name: `ws ${i}` }));
    // 不绑定目的地：每个工作区都会安全跳过，只留下要断言的 SQL
    const { db, captured } = makeDb(workspaces);

    const s = new CeoScheduler({ db } as any, {});
    // 本地时间周四 08:35（焦点卡档）
    await s.maybeWorkdayPushTick(new Date(2026, 11, 17, 8, 35));

    const wsQuery = captured.find((q) => q.sql.includes('FROM workspaces WHERE is_shared IS NOT TRUE'));
    expect(wsQuery).toBeTruthy();
    expect(wsQuery!.rows).toBe(25);
    expect(wsQuery!.sql).not.toMatch(/LIMIT\s+\d+/i);
  });

  it('知识看板日报 runner 的工作区查询不带 LIMIT 截断', async () => {
    const workspaces = Array.from({ length: 25 }, (_, i) => ({ id: `ws-${i}`, name: `ws ${i}` }));
    const { db, captured } = makeDb(workspaces);

    const s = new CeoScheduler({ db } as any, {});
    // 本地时间周四 13:05（知识日报档）
    await s.maybeKbDigestTick(new Date(2026, 11, 17, 13, 5));

    const wsQuery = captured.find((q) => q.sql.includes('FROM workspaces WHERE is_shared IS NOT TRUE'));
    expect(wsQuery).toBeTruthy();
    expect(wsQuery!.rows).toBe(25);
    expect(wsQuery!.sql).not.toMatch(/LIMIT\s+\d+/i);
  });
});
