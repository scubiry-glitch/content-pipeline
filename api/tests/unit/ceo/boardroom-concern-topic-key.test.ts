/**
 * G-B4：关切计数的真实归并（P1-1）。
 *
 * `raised_count` 由模型写入，每次运行直接 INSERT 一行，同一件事被提三次就有
 * 三行 `raised_count = 1`。界面上「3 次」其实是查出来的行数，不是真次数；
 * hero 的「反复关切」证据也没有可信底座。
 *
 * 这里锁定：topic_key 归一化 → upsert 累加 → 部分唯一索引兜底。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { normalizeTopicKey, upsertConcern } from '../../../src/modules/ceo/rooms/boardroom/concerns.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const DIRECTOR = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

function makeDeps(rows: any[] = [{ id: 'c1' }]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return { rows };
  });
  return { deps: { db: { query } } as any, calls };
}

describe('G-B4 · topic_key 归一化', () => {
  it('大小写、标点、空白、全角标点都不影响归并', () => {
    const a = normalizeTopicKey('Q4 预算什么时候定？');
    const b = normalizeTopicKey('q4 预算什么时候定');
    const c = normalizeTopicKey('  Q4预算什么时候定!!! ');
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(a).toBe('q4预算什么时候定');
  });

  it('超过 30 字截断，避免长句因尾巴不同而分裂', () => {
    const long = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十后面还有很多内容不一样';
    const key = normalizeTopicKey(long)!;
    expect([...key].length).toBe(30);
  });

  it('空串与纯标点返回 null（不写 topic_key，退回单行插入）', () => {
    expect(normalizeTopicKey('')).toBeNull();
    expect(normalizeTopicKey('   ')).toBeNull();
    expect(normalizeTopicKey('？？？!!')).toBeNull();
  });
});

describe('G-B4 · 关切写入改为累加', () => {
  it('同一 (workspace, director, topic_key) 走 ON CONFLICT 累加而不是新插一行', async () => {
    const { deps, calls } = makeDeps();
    await upsertConcern(deps, {
      workspaceId: WS,
      directorId: DIRECTOR,
      topic: 'Q4 预算什么时候定？',
      raisedCount: 1,
      sourceMeetingId: null,
    });
    const sql = calls[0].sql;
    expect(sql).toMatch(/ON CONFLICT \(workspace_id, director_id, topic_key\)/);
    expect(sql).toMatch(/raised_count = ceo_director_concerns\.raised_count \+ EXCLUDED\.raised_count/);
    // 原文进 topic 列用于展示，归一化后的键单独进 topic_key 列
    expect(calls[0].params).toContain('q4预算什么时候定');
    expect(calls[0].params).toContain('Q4 预算什么时候定？');
    expect(calls[0].sql).toMatch(/topic_key, status/);
  });

  it('累加时保留更早的 raised_at、更新 last_raised_at 语义（GREATEST）', async () => {
    const { deps, calls } = makeDeps();
    await upsertConcern(deps, {
      workspaceId: WS,
      directorId: DIRECTOR,
      topic: '预算',
      raisedCount: 2,
    });
    expect(calls[0].sql).toMatch(/raised_at = LEAST\(ceo_director_concerns\.raised_at, EXCLUDED\.raised_at\)/);
  });

  it('topic 无法归一化时退回单行插入（不做假归并）', async () => {
    const { deps, calls } = makeDeps();
    await upsertConcern(deps, { workspaceId: WS, directorId: DIRECTOR, topic: '？？', raisedCount: 1 });
    expect(calls[0].sql).not.toMatch(/ON CONFLICT/);
  });
});

describe('G-B4 · schema 与调用点', () => {
  it('迁移文件幂等：加列 + 部分唯一索引', () => {
    const sql = read('api/src/modules/ceo/migrations/020-concern-topic-key.sql');
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS topic_key/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS/);
    expect(sql).toMatch(/WHERE topic_key IS NOT NULL/);
  });

  it('迁移登记进 ensureCeoSchema 的清单', () => {
    const src = read('api/src/db/ensureCeoSchema.ts');
    expect(src).toContain('020-concern-topic-key.sql');
  });

  it('promptHandlers 不再直插关切，改用 upsertConcern', () => {
    const src = read('api/src/modules/ceo/pipelines/promptHandlers.ts');
    expect(src).toContain('upsertConcern');
    expect(src).not.toMatch(/INSERT INTO ceo_director_concerns\s*\n\s*\(director_id, topic, status, raised_count/);
  });
});