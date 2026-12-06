import { describe, it, expect, vi } from 'vitest';
import { ensurePersonByName } from '../../../src/modules/meeting-notes/parse/participantExtractor.js';

function makeDeps(members: any[]) {
  const calls: string[] = [];
  const db = {
    query: vi.fn(async (sql: string) => {
      calls.push(sql);
      if (/FROM mn_people p\b/i.test(sql)) return { rows: members };
      if (/INSERT INTO mn_people/i.test(sql)) return { rows: [{ id: 'new-1' }] };
      if (/FROM content_entities/i.test(sql)) return { rows: [] };
      if (/INSERT INTO content_entities/i.test(sql)) return { rows: [{ id: 'ce-x' }] };
      return { rows: [] };
    }),
  };
  const embedding = { embed: vi.fn(async () => new Array(8).fill(0)), embedBatch: vi.fn() };
  return { deps: { db, embedding } as any, calls };
}

describe('ensurePersonByName · 分层匹配兜底', () => {
  it('「田一总」复用已有「田一」，不新建', async () => {
    const { deps, calls } = makeDeps([{ id: 'p-ty', canonical_name: '田一', aliases: [], person_kind: 'person', workspace_id: 'ws' }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await ensurePersonByName(deps, '田一总', undefined, undefined, 'm1')).toBe('p-ty');
    warn.mockRestore();
    expect(calls.some((s) => /INSERT INTO mn_people/i.test(s))).toBe(false);
  });

  it('歧义（王总，多个王）照旧新建，并在同 run 内可复用', async () => {
    const { deps } = makeDeps([
      { id: 'a', canonical_name: '王林', aliases: [], person_kind: 'person', workspace_id: 'ws' },
      { id: 'b', canonical_name: '王黎', aliases: [], person_kind: 'person', workspace_id: 'ws' },
    ]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await ensurePersonByName(deps, '王总', undefined, undefined, 'm1')).toBe('new-1');
    expect(await ensurePersonByName(deps, '王总', undefined, undefined, 'm1')).toBe('new-1');
    warn.mockRestore();
  });
});
