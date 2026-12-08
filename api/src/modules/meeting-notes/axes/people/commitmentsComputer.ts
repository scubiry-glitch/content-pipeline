// axes/people/commitmentsComputer.ts — 承诺兑现 (commitments)
//
// 从一场 meeting 的 content 里抽取"谁承诺了什么、何时完成"，写入 mn_commitments。
// 重算（replaceExisting=true）会先删掉本 meeting 的旧 commitments。

import { loadMeetingBundle } from '../../parse/claimExtractor.js';
import { ensurePersonByName } from '../../parse/participantExtractor.js';
import { resolveCommitmentDueDate } from '../../parse/dueDateResolver.js';
import { extractListOverChunks, emptyResult, pushErrorSample, type ComputeArgs, type ComputeResult } from '../_shared.js';
import { FEW_SHOT_HEADER, EX_COMMITMENTS } from '../_examples.js';
import type { MeetingNotesDeps } from '../../types.js';

interface ExtractedCommitment {
  who: string;
  text: string;
  due_at?: string;
  state?: 'on_track' | 'at_risk' | 'done' | 'slipped';
  progress?: number;
}

const SYSTEM = `你是会议纪要承诺抽取器。从给定的会议正文里找出所有承诺/行动项。
返回 JSON 数组，每项格式：
{"who":"发言者姓名", "text":"承诺内容", "due_at":"YYYY-MM-DD 或 null", "state":"on_track|at_risk|done|slipped", "progress":0-100}
- 只抽取明确具名的承诺，不要推断；避免抽取纯外部行业新闻/观察作为承诺
- 若正文提到相对时间（如"周五前"、"下周"、"两周内"、"月底"、"12月10日前"），必须结合给定的【会议日期】换算为准确的 YYYY-MM-DD 填到 due_at；无任何时间线索时填 null
- text 必须保留原文中的所有数字、公司名、日期（如"3 家 candidate"、"两周内"、"Q3 配额"）
- text 控制在 80 字内但不省略关键信息
- 若无承诺，返回 []

${FEW_SHOT_HEADER}
${EX_COMMITMENTS}`;

export async function computeCommitments(
  deps: MeetingNotesDeps,
  args: ComputeArgs,
): Promise<ComputeResult> {
  const out = emptyResult('commitments');
  if (!args.meetingId) return out;

  const bundle = await loadMeetingBundle(deps, args.meetingId);
  if (!bundle) return out;

  if (args.replaceExisting) {
    // P0 数据源契约：只删 LLM 自己产出的，保留 manual_import / human_edit / restored
    await deps.db.query(
      `DELETE FROM mn_commitments WHERE meeting_id = $1 AND source = 'llm_extracted'`,
      [bundle.meetingId],
    );
  }

  let meetingDateIso: string | null = null;
  try {
    const mr = await deps.db.query(
      `SELECT COALESCE(meeting_date, created_at) AS dt FROM v_mn_meeting WHERE id::text = $1 LIMIT 1`,
      [bundle.meetingId],
    );
    if (mr.rows[0]?.dt) meetingDateIso = new Date(mr.rows[0].dt).toISOString().slice(0, 10);
  } catch { /* ignore */ }

  const items = await extractListOverChunks<ExtractedCommitment>(
    deps,
    bundle.meetingKind,
    SYSTEM,
    (chunk, idx, total) =>
      `会议标题：${bundle.title}${meetingDateIso ? `\n会议日期：${meetingDateIso}` : ''}\n\n正文（第 ${idx + 1}/${total} 段）：\n${chunk}`,
    bundle.content,
    {
      dedupeKey: (x) => `${x.who?.trim() ?? ''}|${(x.text ?? '').slice(0, 40)}`,
      statsSink: out,
      contextHint: args.personRoster?.promptHint?.(),
    },
  );

  for (const item of items) {
    try {
      const personId = args.personRoster
        ? await args.personRoster.resolveAsync(item.who)
        : await ensurePersonByName(deps, item.who, undefined, undefined, args.meetingId);
      if (!personId) { out.skipped += 1; continue; }
      const resolvedDue = resolveCommitmentDueDate(item.due_at ?? null, item.text, meetingDateIso);
      const ins = await deps.db.query(
        `INSERT INTO mn_commitments
           (meeting_id, person_id, text, due_at, state, progress)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          bundle.meetingId,
          personId,
          item.text,
          resolvedDue,
          item.state ?? 'on_track',
          item.progress ?? 0,
        ],
      );
      out.created += 1;
      if (out.sampleIds && out.sampleIds.length < 5 && ins.rows[0]?.id) {
        out.sampleIds.push(ins.rows[0].id);
      }
    } catch (e) {
      out.errors += 1;
      pushErrorSample(out, 'db', (e as Error).message,
        `who=${item.who} text=${(item.text ?? '').slice(0, 40)}`);
    }
  }

  return out;
}
