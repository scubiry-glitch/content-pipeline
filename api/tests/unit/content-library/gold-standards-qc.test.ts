// A4.7 金标准范例与质检历史并入 QC 单元测试
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  evaluateGoldStandards,
  summarizeQcHistory,
  type GoldStandardRow,
} from '../../../src/modules/content-library/qc/goldStandards.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('A4.7 金标准范例漂移评估', () => {
  it('按容差评估实际评分与金标准期望值，计算通过率与漂移计数', () => {
    const standards: GoldStandardRow[] = [
      {
        id: 'g1',
        workspace_id: 'ws1',
        kind: 'storyline',
        target_id: 'l1',
        title: '标杆线一',
        expected_score: 4.5,
        expected_tier: 'high',
        rubric_notes: '证据充分',
        tags: [],
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'g2',
        workspace_id: 'ws1',
        kind: 'storyline',
        target_id: 'l2',
        title: '标杆线二',
        expected_score: 4.2,
        expected_tier: 'high',
        rubric_notes: '需关注漂移',
        tags: [],
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'g3',
        workspace_id: 'ws1',
        kind: 'document',
        target_id: 'd-missing',
        title: '缺失样本',
        expected_score: 3.5,
        expected_tier: 'mid',
        rubric_notes: null,
        tags: [],
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ];
    const actuals = new Map([
      ['storyline:l1', { score5: 4.2, tier: 'high' }], // delta -0.3 -> pass
      ['storyline:l2', { score5: 2.5, tier: 'mid' }], // delta -1.7 -> drift!
    ]);

    const res = evaluateGoldStandards(standards, actuals, 0.75);
    expect(res.total).toBe(3);
    expect(res.evaluated).toBe(2);
    expect(res.matched).toBe(1);
    expect(res.driftCount).toBe(1);
    expect(res.passRate).toBe(0.5);
    expect(res.items.find((i) => i.id === 'g1')?.passed).toBe(true);
    expect(res.items.find((i) => i.id === 'g2')?.passed).toBe(false);
    expect(res.items.find((i) => i.id === 'g3')?.actualScore).toBeNull();
  });
});

describe('A4.7 质检历史趋势汇总', () => {
  it('缺一项期望所需的观测或缺少第二个有效日期时不报通过或持平', () => {
    const standard = {
      id: 'g',
      kind: 'synthesis',
      target_id: 's',
      expected_score: 4,
      expected_tier: 'high',
    } as GoldStandardRow;
    const r = evaluateGoldStandards([standard], new Map([['synthesis:s', { score5: null, tier: 'high' }]]));
    expect(r.items[0].passed).toBeNull();
    expect(r.evaluated).toBe(0);
    expect(summarizeQcHistory([{ day: '2026-12-08', overall: 80, status: 'ok' }]).trend).toBe('na');
  });
  it('按日期升序汇总质检历史并计算改善 / 回退趋势', () => {
    const history = summarizeQcHistory([
      { day: '2026-12-08', overall: 86, status: 'ok' },
      { day: '2026-12-07', overall: 78, status: 'warn' },
      { day: '2026-12-06', overall: 62, status: 'fail' },
    ]);
    expect(history.latestOverall).toBe(86);
    expect(history.previousOverall).toBe(78);
    expect(history.deltaOverall).toBe(8);
    expect(history.trend).toBe('improving');
    expect(history.okDays).toBe(1);
    expect(history.warnDays).toBe(1);
    expect(history.failDays).toBe(1);
    expect(history.series.map((d) => d.delta)).toEqual([null, 16, 8]);
    expect(history.series.map((s) => s.day)).toEqual(['2026-12-06', '2026-12-07', '2026-12-08']);
  });

  it('029-gold-standards.sql 迁移幂等且强制 FORCE RLS', () => {
    const sqlPath = path.resolve(
      __dirname,
      '../../../src/modules/content-library/migrations/029-gold-standards.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS content_gold_standards/i);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/FORCE ROW LEVEL SECURITY/i);
  });
});
