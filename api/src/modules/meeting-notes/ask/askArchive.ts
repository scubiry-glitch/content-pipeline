// 会议「问」的回答自动存档（mn_asks，迁移 058），供专家频道「研讨」引用。
import type { AskRespondent } from './askPrompt.js';

type Db = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

/** 从 Claude CLI stream-json 的一行里取出回答文本增量与出错标记 */
type StreamLine = {
  type?: string; subtype?: string; is_error?: boolean;
  event?: { type?: string; delta?: { type?: string; text?: unknown } };
};

export function readAnswerLine(line: string): { text: string; failed: boolean } {
  let o: StreamLine | null;
  try { o = JSON.parse(line) as StreamLine | null; } catch { return { text: '', failed: false }; }
  const d = o?.type === 'stream_event' && o.event?.type === 'content_block_delta' ? o.event.delta : undefined;
  return {
    text: d?.type === 'text_delta' && typeof d.text === 'string' ? d.text : '',
    failed: o?.type === 'result' && (o.subtype === 'error_during_execution' || o.is_error === true),
  };
}

export function respondentRef(r: AskRespondent): string | null {
  switch (r.kind) {
    case 'participant': return r.id;
    case 'person': return r.personId;
    case 'expert': return r.expertId;
    default: return null;
  }
}

export async function saveAsk(db: Db, row: {
  workspaceId: string; meetingId: string | null; userId: string | null; question: string; focusTitle: string | null;
  respondent: AskRespondent; name: string; simulated: boolean; answer: string;
  /** 研讨里的一轮回答；单独追问不传 */
  discussionId?: string; round?: number;
}): Promise<void> {
  const cols = ['workspace_id', 'meeting_id', 'user_id', 'question', 'focus_title', 'respondent_kind', 'respondent_ref', 'respondent_name', 'simulated', 'answer'];
  const vals: unknown[] = [row.workspaceId, row.meetingId, row.userId, row.question, row.focusTitle, row.respondent.kind, respondentRef(row.respondent), row.name, row.simulated, row.answer];
  if (row.discussionId) { cols.push('discussion_id', 'round'); vals.push(row.discussionId, row.round ?? 1); }
  await db.query(
    `INSERT INTO mn_asks (${cols.join(', ')}) VALUES (${vals.map((_, i) => '$' + (i + 1)).join(', ')})`,
    vals,
  );
}
