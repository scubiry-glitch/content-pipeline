/**
 * ADR-006 §7.3「分组：只建议，人确认后生效」：
 * 会议与分组的绑定只能经 ScopeService 写入（人工操作、上传时选的分组、采纳建议都走它），
 * 不允许分析流程按关键词自动绑定（旧 runs/scopeMatcher.ts 2026-12-10 停用，跨工作区错挂 9 条即出自它）。
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '../../../src');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('会议分组绑定的写入口', () => {
  it('只有 ScopeService 写 mn_scope_members', () => {
    const writers = walk(SRC)
      .filter((f) => /INSERT\s+INTO\s+mn_scope_members/i.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f));
    expect(writers).toEqual(['modules/meeting-notes/scope/scopeService.ts']);
  });
});
