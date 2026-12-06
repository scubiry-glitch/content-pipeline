import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MEETING_NOTES_MIGRATION_FILES } from '../../../src/db/ensureMeetingNotesSchema.js';

const sql = readFileSync(fileURLToPath(new URL(
  '../../../src/modules/meeting-notes/migrations/036-roster-learning.sql', import.meta.url)), 'utf8');

describe('036-roster-learning migration', () => {
  it('已登记', () => {
    expect(MEETING_NOTES_MIGRATION_FILES).toContain('036-roster-learning.sql');
  });
  it('复核闭环 / 忽略 / 不是同一人 / 候选 / 合并日志', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS resolved_person_id/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS mn_name_ignore/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS mn_people_not_same/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS mn_people_merge_candidates/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS mn_merge_log/);
  });
  it('mn_merge_people 覆盖全部引用 mn_people 的表', () => {
    for (const t of [
      'mn_role_trajectory_points', 'mn_speech_quality', 'mn_silence_signals', 'mn_commitments', 'mn_decisions',
      'mn_assumptions', 'mn_open_questions', 'mn_judgments', 'mn_mental_model_invocations', 'mn_cognitive_biases',
      'mn_counterfactuals', 'mn_belief_drift_series', 'mn_focus_map', 'mn_tension_moments', 'mn_meeting_participants',
    ]) expect(sql, t).toMatch(new RegExp(`UPDATE ${t} SET`));
    expect(sql).toMatch(/participantOverrides/);
  });
});
