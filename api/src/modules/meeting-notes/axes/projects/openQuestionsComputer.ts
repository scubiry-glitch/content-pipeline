// axes/projects/openQuestionsComputer.ts — 开放问题 (open_questions)
//
// 抽取本会议提出但未决议的问题；若 scope 下已有相似 question 则把本会议并入 raised_meeting_ids，
// times_raised = 不同会议数（ADR-005 G0.2，重跑幂等）
// 简易相似判定：PR3 用纯文本完全匹配 + lower-trim；PR5+ 可升级 embedding 去重
// 精确匹配挡不住 LLM 换措辞，所以全库重算跳过已抽过的会议（见下方 scopeKind === 'library'）

import { loadMeetingBundle } from '../../parse/claimExtractor.js';
import { ensurePersonByName } from '../../parse/participantExtractor.js';
import { extractListOverChunks, emptyResult, normalizeScopeIdForPersist, pushErrorSample, type ComputeArgs, type ComputeResult } from '../_shared.js';
import { FEW_SHOT_HEADER, EX_OPEN_QUESTIONS } from '../_examples.js';
import type { MeetingNotesDeps } from '../../types.js';
import { addMeetingToSet } from '../_counters.js';

interface ExtractedQuestion {
  text: string;
  category?: 'strategic' | 'analytical' | 'governance' | 'operational';
  owner?: string;
}

const SYSTEM = `你是开放问题抽取器。从正文里找出"被提出但未在本会议解决"的问题。返回 JSON 数组：
[{"text":"问题（≤80字）", "category":"strategic|analytical|governance|operational", "owner":"可选-负责人姓名"}]
- 只抽取明确提出的问题，不包括主持人的修辞性提问
- text 必须保留原文中的具体范围/数字（如"6000 万-8000 万单笔上限"），不要泛化
- owner 仅在会上明确指派时填写，否则留空

${FEW_SHOT_HEADER}
${EX_OPEN_QUESTIONS}`;

function normalizeText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function computeOpenQuestions(
  deps: MeetingNotesDeps,
  args: ComputeArgs,
): Promise<ComputeResult> {
  const out = emptyResult('open_questions');
  if (!args.meetingId) return out;
  // 全库定时重算（每月 1 日 scope=library）不重抽已抽过的会议：问题按全文精确去重，
  // LLM 每次措辞不同，重抽只会把同一批问题换个说法再插一遍（2026-09～12 每月约 400–480 条）。
  // 单场 / 项目范围的手动重跑不受影响，仍会重抽。
  if (args.scopeKind === 'library') {
    const done = await deps.db.query(
      `SELECT 1 AS hit FROM mn_open_questions
        WHERE node_status = 'active' AND source = 'llm_extracted'
          AND (first_raised_meeting_id::text = $1::text OR metadata->'raised_meeting_ids' ? $1::text)
        LIMIT 1`,
      [args.meetingId],
    );
    if (done.rows.length > 0) {
      out.skipped += 1;
      return out;
    }
  }
  const bundle = await loadMeetingBundle(deps, args.meetingId);
  if (!bundle) return out;

  const items = await extractListOverChunks<ExtractedQuestion>(
    deps, bundle.meetingKind, SYSTEM,
    (chunk, idx, total) => `标题：${bundle.title}\n\n正文（第 ${idx + 1}/${total} 段）：\n${chunk}`,
    bundle.content,
    { dedupeKey: (x) => normalizeText(x.text ?? '').slice(0, 60), statsSink: out, contextHint: args.personRoster?.promptHint?.() },
  );

  const persistScopeId = normalizeScopeIdForPersist(args);
  for (const item of items) {
    const text = String(item.text ?? '').trim();
    if (!text) continue;
    try {
      const ownerId = item.owner ? (args.personRoster ? await args.personRoster.resolveAsync(item.owner) : await ensurePersonByName(deps, item.owner, undefined, undefined, args.meetingId)) : null;
      const normalized = normalizeText(text);
      // 同 scope 下相似问题累加；P0 数据源契约：只跟 LLM 自己产出的合并，不动 manual_import
      const existing = await deps.db.query(
        `SELECT id, times_raised, metadata, first_raised_meeting_id, last_raised_meeting_id FROM mn_open_questions
          WHERE COALESCE(scope_id::text,'') = COALESCE($1::text,'')
            AND lower(btrim(regexp_replace(text, '\\s+', ' ', 'g'))) = $2
            AND source = 'llm_extracted'
            AND node_status = 'active'
            AND workspace_id IS NOT DISTINCT FROM (SELECT workspace_id FROM assets WHERE id = $3::text)
          LIMIT 1`,
        [persistScopeId, normalized, bundle.meetingId],
      );
      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        const { metadata, count: nextCount } = addMeetingToSet(row.metadata, 'raised_meeting_ids', bundle.meetingId, {
          legacyCount: row.times_raised,
          seed: [row.first_raised_meeting_id, row.last_raised_meeting_id],
        });
        const nextStatus = nextCount >= 3 && !ownerId ? 'chronic' : 'open';
        await deps.db.query(
          `UPDATE mn_open_questions
              SET times_raised = $2,
                  last_raised_meeting_id = $3,
                  status = $4,
                  metadata = $5::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [row.id, nextCount, bundle.meetingId, nextStatus, JSON.stringify(metadata)],
        );
        out.updated += 1;
      } else {
        // mn_open_questions 没有 meeting_id 列(只有 first/last_raised_meeting_id), trigger 037
        // 只看 scope_id; meeting 形态下 persistScopeId=null → workspace_id NOT NULL 违规.
        // 显式从 assets.workspace_id 注入, 与 persistClaudeAxes 同样思路.
        await deps.db.query(
          `INSERT INTO mn_open_questions
             (scope_id, text, category, status, times_raised,
              first_raised_meeting_id, last_raised_meeting_id, owner_person_id, metadata, workspace_id)
           VALUES ($1, $2, $3, $4, 1, $5::uuid, $5::uuid, $6, $7::jsonb,
                   (SELECT workspace_id FROM assets WHERE id = $5::text))`,
          [
            persistScopeId,
            text,
            item.category ?? 'operational',
            ownerId ? 'assigned' : 'open',
            bundle.meetingId,
            ownerId,
            JSON.stringify({ raised_meeting_ids: [bundle.meetingId] }),
          ],
        );
        out.created += 1;
      }
    } catch (e) {
      out.errors += 1;
      pushErrorSample(out, 'db', (e as Error).message,
        `text=${text.slice(0, 50)}`);
    }
  }
  return out;
}
