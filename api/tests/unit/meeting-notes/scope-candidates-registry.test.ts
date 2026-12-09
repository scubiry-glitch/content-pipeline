/**
 * PR #30 的 mn 分组候选把 `kind='scope'` 身份存进内核注册表，但绕过 kernel/registry 公开接口直写该表，
 * 触发 ADR-006 P0.8 规则 2。此文件守住两侧：
 *   1. candidates.ts 不得再出现对 kernel_registry_entries 的写 SQL（读不受限）。
 *   2. 人工裁决 theme 路径必须经 ensureEntry → findEntryByName → settleEntry，且写路径恒带 workspace_id。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { decideCandidate } from '../../../src/modules/meeting-notes/scope/candidates.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const SRC = readFileSync(
  join(REPO, 'api/src/modules/meeting-notes/scope/candidates.ts'),
  'utf8',
);
const WRITE_RE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:ONLY\s+)?(?:public\.)?kernel_registry_entries\b/i;

describe('分组候选与内核注册表契约', () => {
  it('不再直接写内核注册表（写操作一律经公开接口）', () => {
    expect(SRC).not.toMatch(WRITE_RE);
  });

  it('读写内核注册表都经 kernel/registry 公开接口', () => {
    for (const fn of ['ensureEntry', 'setExternalKey', 'findEntryByName', 'settleEntry', 'addAlias']) {
      expect(SRC, `缺少 ${fn}`).toContain(fn);
    }
  });

  it('theme 裁决：新建/复用 topic 后把候选置为 merged 并指向该 topic', async () => {
    const calls: { sql: string; params?: any[] }[] = [];
    const db = {
      query: vi.fn(async (sql: string, params?: any[]) => {
        calls.push({ sql, params });
        if (/FOR UPDATE OF c,e/.test(sql))
          return { rows: [{ entry_id: 'eid', kind: 'client', name: 'Acme', evidence: [] }], rowCount: 1 };
        if (/name_key=kernel_registry_key/.test(sql)) return { rows: [{ id: 'topic-1' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
    const tx = (async (_ws: string, fn: (d: unknown) => unknown) => fn(db)) as never;

    await expect(
      decideCandidate('ws', 'eid', { action: 'theme' }, {} as never, tx),
    ).resolves.toBe(true);

    const settle = calls.find((c) => /SET state=\$3,merged_into=\$4/.test(c.sql));
    expect(settle, '未走 settleEntry').toBeDefined();
    expect(settle!.sql).toContain("state IN ('candidate','confirmed')");
    expect(settle!.params).toEqual(['ws', 'eid', 'merged', 'topic-1']);

    const review = calls.find((c) => /UPDATE mn_scope_candidate_reviews/.test(c.sql));
    expect(review!.params).toEqual(['ws', 'eid', 'theme']);

    // 所有写到内核注册表的语句，workspace_id 都是第一个参数
    for (const c of calls) {
      if (WRITE_RE.test(c.sql) && !/kernel_registry_aliases/.test(c.sql)) {
        expect(c.params?.[0]).toBe('ws');
      }
    }
  });

  it('theme 裁决：找不到可复用 topic 时拒绝并保持候选不变', async () => {
    const db = {
      query: vi.fn(async (sql: string) => {
        if (/FOR UPDATE OF c,e/.test(sql))
          return { rows: [{ entry_id: 'eid', kind: 'client', name: 'Nope', evidence: [] }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
    const tx = (async (_ws: string, fn: (d: unknown) => unknown) => fn(db)) as never;

    await expect(
      decideCandidate('ws', 'eid', { action: 'theme' }, {} as never, tx),
    ).resolves.toBe(false);
  });
});