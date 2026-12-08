// A3.4 故事线目标人工确认与重跑不覆盖保护单测（ADR-006 吸收计划）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  readStorylineGoal,
  upsertStorylineGoal,
  type StorylineGoalRecord,
} from '../../../src/modules/content-library/storylines/goalStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';

function createFakeGoalDb() {
  const store = new Map<string, StorylineGoalRecord>();
  const keyOf = (ws: string, lineKey: string) => `${ws}::${lineKey}`;

  const db: any = {
    async query(sql: string, params: any[] = []) {
      if (/^SELECT \* FROM content_storyline_goals/i.test(sql.trim())) {
        const rec = store.get(keyOf(params[0], params[1]));
        return { rows: rec ? [{ ...rec }] : [] };
      }
      if (/^INSERT INTO content_storyline_goals/i.test(sql.trim())) {
        const [ws, lineKey, goal, confirmed, source, updatedBy] = params;
        const k = keyOf(ws, lineKey);
        const existing = store.get(k);
        if (existing && existing.confirmed && source !== 'manual') {
          // 模拟 ON CONFLICT ... DO UPDATE WHERE NOT confirmed OR EXCLUDED.source = 'manual'
          return { rows: [] };
        }
        const next: StorylineGoalRecord = {
          workspace_id: ws,
          line_key: lineKey,
          goal,
          confirmed: Boolean(confirmed),
          source,
          updated_by: updatedBy ?? null,
          updated_at: new Date().toISOString(),
        };
        store.set(k, next);
        return { rows: [{ ...next }] };
      }
      throw new Error(`Unhandled SQL: ${sql}`);
    },
  };
  return { db, store };
}

describe('A3.4 故事线目标确认防覆盖契约', () => {
  it('自动生成可写入初始目标；人工确认后，自动重跑绝不覆盖已确认目标', async () => {
    const { db } = createFakeGoalDb();

    // 1. 自动初稿写入
    const auto1 = await upsertStorylineGoal(db, WS, 'line-1', {
      goal: '自动提炼目标 v1',
      source: 'auto',
      confirmed: false,
    });
    expect(auto1.updated).toBe(true);
    expect(auto1.record.goal).toBe('自动提炼目标 v1');
    expect(auto1.record.confirmed).toBe(false);

    // 2. 人工确认目标
    const manual = await upsertStorylineGoal(db, WS, 'line-1', {
      goal: '2026Q4 完成江苏银行支付通道全量签约',
      source: 'manual',
      confirmed: true,
      updatedBy: 'ceo',
    });
    expect(manual.updated).toBe(true);
    expect(manual.record.confirmed).toBe(true);
    expect(manual.record.goal).toBe('2026Q4 完成江苏银行支付通道全量签约');

    // 3. 自动重跑尝试覆盖 -> 必须保留人工确认结果
    const autoRerun = await upsertStorylineGoal(db, WS, 'line-1', {
      goal: '自动重跑覆盖文本',
      source: 'auto',
      confirmed: false,
    });
    expect(autoRerun.updated).toBe(false);
    expect(autoRerun.preserved).toBe(true);
    expect(autoRerun.record.goal).toBe('2026Q4 完成江苏银行支付通道全量签约');
    expect(autoRerun.record.confirmed).toBe(true);

    // 4. 读回验证一致
    const current = await readStorylineGoal(db, WS, 'line-1');
    expect(current?.goal).toBe('2026Q4 完成江苏银行支付通道全量签约');
    expect(current?.confirmed).toBe(true);

    // 5. 人工二次修订可以更新
    const manual2 = await upsertStorylineGoal(db, WS, 'line-1', {
      goal: '2026Q4 完成支付通道与存量迁移',
      source: 'manual',
      confirmed: true,
      updatedBy: 'ceo',
    });
    expect(manual2.updated).toBe(true);
    expect(manual2.record.goal).toBe('2026Q4 完成支付通道与存量迁移');
  });

  it('027-storyline-goals.sql 迁移幂等且强制开启 FORCE RLS', () => {
    const sqlPath = path.resolve(__dirname, '../../../src/modules/content-library/migrations/027-storyline-goals.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS content_storyline_goals/i);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/FORCE ROW LEVEL SECURITY/i);
  });
});
