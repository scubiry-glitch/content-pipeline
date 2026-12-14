import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MEETING_NOTES_MIGRATION_FILES } from '../../../src/db/ensureMeetingNotesSchema.js';

const sql = readFileSync(fileURLToPath(new URL(
  '../../../src/modules/meeting-notes/migrations/057-people-unique-per-workspace.sql', import.meta.url)), 'utf8');

describe('057-people-unique-per-workspace migration', () => {
  it('已登记进 FILES 列表', () => {
    expect(MEETING_NOTES_MIGRATION_FILES).toContain('057-people-unique-per-workspace.sql');
  });
  it('删除全局的 (canonical_name, org) 唯一约束', () => {
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS mn_people_canonical_name_org_key/);
  });
  it('新增按工作区的 (workspace_id, canonical_name, org) 唯一约束', () => {
    expect(sql).toMatch(/mn_people_workspace_name_org_key[\s\S]*UNIQUE \(workspace_id, canonical_name, org\)/);
  });
  it('幂等：新增前判断约束是否已存在', () => {
    const guard = sql.match(/IF NOT EXISTS \([\s\S]*?mn_people_workspace_name_org_key[\s\S]*?\)\s*THEN/);
    expect(guard).not.toBeNull();
    expect(sql.match(/ADD CONSTRAINT/g)).toHaveLength(1);
  });
});
