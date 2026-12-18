import { describe, expect, it, vi } from 'vitest';
import {
  bootstrapStorylines,
  diagnoseStartup,
} from '../../../src/modules/content-library/storylines/bootstrap.js';

function workspace(settings: unknown) {
  const query = vi.fn(async (sql: string, args: unknown[] = []) => {
    expect(args[0]).toBe('ws');
    if (sql.startsWith('SELECT settings')) return { rows: [{ settings }] };
    if (!sql.startsWith('UPDATE workspaces') || !sql.includes('WHERE id=$1')) throw Error(sql);
    settings = JSON.parse(String(args[1]));
    return { rows: [], rowCount: 1 };
  });
  return { query, read: () => settings };
}
describe('S1.1 工作区冷启动', () => {
  it('预演不写，应用能建父对象，重跑不产生第二次写入', async () => {
    const db = workspace(null);
    const preview = await bootstrapStorylines(db, 'ws', false);
    expect(preview?.changes).toContain('storylineSignals');
    expect(db.read()).toBeNull();
    expect((await bootstrapStorylines(db, 'ws', true))?.applied).toBe(true);
    expect(db.read()).toMatchObject({
      contentLibraryQuality: { storylineSignals: true },
      storylineAutomation: { growth: true, subjects: true, scopes: true },
    });
    expect((await bootstrapStorylines(db, 'ws', true))?.changes).toEqual([]);
    expect(db.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE'))).toHaveLength(1);
    expect(db.query.mock.calls[1][0]).toContain('FOR UPDATE');
  });
  it.each([false, { decision: true, commitment: false }])('保留显式策略和其它设置 %j', async (signals) => {
    const original = {
      other: 'private',
      contentLibraryQuality: { storylineSignals: signals, dropLowSignal: true },
      storylineAutomation: { growth: false },
    };
    const db = workspace(original);
    const result = await bootstrapStorylines(db, 'ws', true);
    expect(db.read()).toMatchObject(original);
    expect(result?.changes).not.toContain('storylineSignals');
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it('配置格式异常时拒绝覆盖，工作区不存在时不写入', async () => {
    const db = workspace({ contentLibraryQuality: 'legacy' });
    expect((await bootstrapStorylines(db, 'ws', true))?.invalid).toContain('contentLibraryQuality');
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(await bootstrapStorylines({ query: async () => ({ rows: [] }) }, 'ws', true)).toBeUndefined();
  });
  it('区分无候选、策略关闭、缺主体和缺议题，列出待审原因', () => {
    const empty = diagnoseStartup({
      candidates: 0,
      subjects: 0,
      issues: 0,
      rules: 0,
      signals: [],
      review: [],
    });
    expect(empty.blockers).toEqual(['no-candidates', 'signals-off', 'no-subjects', 'no-issues']);
    const active = diagnoseStartup({
      candidates: 3,
      subjects: 1,
      issues: 2,
      rules: 0,
      signals: ['decision'],
      review: [{ reason: 'topic' }, { reason: 'subject' }],
    });
    expect(active.blockers).toEqual([]);
    expect(active.pending).toMatchObject({ subject: 1, topic: 1 });
  });
});

it('工作区暂停和恢复只动暂停标志，保留原有显式禁用', async () => {
  const { pauseAutomation } = await import('../../../src/modules/content-library/storylines/bootstrap.js');
  const db = workspace({ storylineAutomation: { growth: true, scopes: false }, unrelated: 1 });
  for (const paused of [true, false]) {
    await pauseAutomation(db, 'ws', paused);
    expect(db.read()).toEqual({ storylineAutomation: { growth: true, scopes: false, paused }, unrelated: 1 });
  }
});

it('项目试点预演不写，应用保留项目限制，不能静默改为另一项目', async () => {
  const db = workspace({});
  const project = 'ce4dba21-5e96-4139-8b72-4ab294d6ab91';
  const scoped = {
    query: async (sql: string, args: unknown[] = []) =>
      sql.includes('FROM mn_scopes') ? { rows: [{ id: project }] } : db.query(sql, args),
  };
  await bootstrapStorylines(scoped, 'ws', false, project);
  expect(db.read()).toEqual({});
  await bootstrapStorylines(scoped, 'ws', true, project);
  await bootstrapStorylines(scoped, 'ws', true);
  expect(db.read()).toMatchObject({ storylineAutomation: { pilotScopeId: project } });
  await expect(
    bootstrapStorylines(scoped, 'ws', true, '00000000-0000-4000-a000-000000000000'),
  ).rejects.toThrow();
});

describe('G1 独立生长', () => {
  it('预演后仅初始化生长所需项，不激活分类或改变建议策略', async () => {
    const db = workspace({ storylineAutomation: { suggestions: false, intake: true } });
    const boot = (apply: boolean) => bootstrapStorylines(db, 'ws', apply, undefined, 'growth-only');
    expect((await boot(false))?.changes).toEqual(['storylineSignals', 'growth', 'subjects']);
    expect(db.read()).toEqual({ storylineAutomation: { suggestions: false, intake: true } });
    expect((await boot(true))?.applied).toBe(true);
    expect(db.read()).toEqual({
      contentLibraryQuality: { storylineSignals: true },
      storylineAutomation: {
        suggestions: false,
        intake: true,
        initializedSignals: true,
        growth: true,
        subjects: true,
      },
    });
    expect((await boot(true))?.changes).toEqual([]);
  });
  it.each([{ pilotScopeId: 'other' }, { scopes: true, backfill: true }, { scopes: true, intake: true }])(
    '拒绝静默扩围或声称自动分类已关闭 %j',
    async (policy) => {
      const db = workspace({ storylineAutomation: policy });
      await expect(bootstrapStorylines(db, 'ws', true, undefined, 'growth-only')).rejects.toMatchObject({
        statusCode: 409,
      });
      expect(db.read()).toEqual({ storylineAutomation: policy });
    },
  );
  it('尊重暂停和显式禁用', async () => {
    const db = workspace({ storylineAutomation: { paused: true, subjects: false, scopes: false } });
    await bootstrapStorylines(db, 'ws', true, undefined, 'growth-only');
    expect(db.read()).toMatchObject({
      storylineAutomation: { paused: true, subjects: false, scopes: false },
    });
  });
});

it('G8 未初始化的工作区可暂停并恢复默认生长，不开启自动打标或覆盖会议信号白名单', async () => {
  const { pauseAutomation } = await import('../../../src/modules/content-library/storylines/bootstrap.js');
  const initial = { contentLibraryQuality: { storylineSignals: { decision: true } } };
  const db = workspace(initial);
  await pauseAutomation(db, 'ws', true);
  expect(db.read()).toEqual({ ...initial, storylineAutomation: { paused: true, resumeDefaults: true } });
  await pauseAutomation(db, 'ws', false);
  expect(db.read()).toEqual(initial);
});

it('G8 已存在空策略时，暂停恢复不得变为隐式开启', async () => {
  const { pauseAutomation } = await import('../../../src/modules/content-library/storylines/bootstrap.js');
  const db = workspace({ storylineAutomation: {} });
  await pauseAutomation(db, 'ws', true);
  await pauseAutomation(db, 'ws', false);
  expect(db.read()).toEqual({ storylineAutomation: { paused: false } });
});
