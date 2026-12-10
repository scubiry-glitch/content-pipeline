import { sourceKey } from '../storylines/aggregation.js';
import type { StorylineQueryClient } from '../storylines/repository.js';

/**
 * 成员的责任人：会议问题取问题责任人，会议承诺取承诺人。
 * 文档、决议、假设等没有「责任人」这个含义的字段（决议只有提议人），不配责任人，前端按「未标注责任人」计数。
 */
export interface MemberOwnerRef {
  /** 去掉说话人占位之后的显示名；没有具名责任人时成员上不出现这个字段 */
  ownerName: string;
}

export interface MemberOwnerInput {
  kind: string;
  id: string;
  signalType?: string | null;
}

export interface MemberOwnerRows {
  /** v_question_ledger：id + owner_name（人物规范名，缺失时是问题的原始责任人名） */
  questions?: ReadonlyArray<{ id: unknown; owner_name: unknown }> | null;
  /** mn_commitments：id + 承诺人名 */
  commitments?: ReadonlyArray<{ id: unknown; owner_name: unknown }> | null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 裸占位：说话人4 / 说话人 2 / 说话人B / 未具名。不同会议的「说话人2」不是同一个人，不能当作责任人。 */
const PLACEHOLDER_ONLY = /^(?:说话人|发言人|参会者|未具名|未知|不明|待定|无)\s*(?:\d+|[A-Za-z])?$/;
/** 占位 + 角色说明：说话人1 → GR/美租/金融战略负责人。占位本身没有身份，只保留后半段 */
const PLACEHOLDER_WITH_ROLE = /^(?:说话人|发言人|参会者)\s*(?:\d+|[A-Za-z])\s*(?:→|->|—|–|-)\s*(.+)$/;
/** 抽取时误当成人名的非人名：会议室、纪要的章节标题（第十二部分 / 第2部分） */
const NOT_A_PERSON = [/会议室/, /^第[\d一二三四五六七八九十百零〇两]+(?:部分|章|节)$/];

/** 把人物名整理成可以当泳道名的责任人显示名；返回空串表示没有具名责任人 */
export function ownerDisplayName(raw: string): string {
  const name = raw.trim();
  if (!name || PLACEHOLDER_ONLY.test(name) || NOT_A_PERSON.some((re) => re.test(name))) return '';
  const withRole = PLACEHOLDER_WITH_ROLE.exec(name);
  return (withRole ? withRole[1] : name).trim();
}

/**
 * 成员 → 责任人索引（key = sourceKey，即 JSON.stringify([kind, id])）。
 * - 会议问题只认问题账本里的责任人，会议承诺只认承诺人；同一 id 不会跨类型误配。
 * - 裸说话人占位、空名一律丢弃，成员因此没有责任人时前端落「未标注责任人」。
 * - 行里的 id 不在成员清单里（已不在线上）的直接跳过。
 */
export function memberOwnerIndex(
  members: ReadonlyArray<MemberOwnerInput>,
  rows: MemberOwnerRows,
): Map<string, MemberOwnerRef> {
  const questionKeys = new Set(members.filter((m) => m.kind === 'meeting_question').map((m) => sourceKey(m)));
  const commitmentKeys = new Set(
    members.filter((m) => m.kind === 'meeting_signal' && m.signalType === 'commitment').map((m) => sourceKey(m)),
  );
  const index = new Map<string, MemberOwnerRef>();
  const add = (kind: string, keys: Set<string>, id: unknown, raw: unknown) => {
    const key = sourceKey({ kind, id: text(id) });
    const ownerName = ownerDisplayName(text(raw));
    if (!ownerName || !keys.has(key) || index.has(key)) return;
    index.set(key, { ownerName });
  };
  for (const row of rows.questions ?? []) add('meeting_question', questionKeys, row.id, row.owner_name);
  for (const row of rows.commitments ?? []) add('meeting_signal', commitmentKeys, row.id, row.owner_name);
  return index;
}

/**
 * 成员 → 责任人（只读）。表未就绪时返回空索引，线详情照常返回。
 * 会议问题经问题账本视图限定到本工作区；会议承诺没有 workspace_id，经会议（v_mn_meeting）限定。
 * id 一律按文本比较，避免类型不一致时查询报错。
 */
export async function loadMemberOwners(
  db: StorylineQueryClient,
  ws: string,
  members: ReadonlyArray<MemberOwnerInput>,
): Promise<Map<string, MemberOwnerRef>> {
  const ready = (
    await db.query(
      "SELECT to_regclass('v_question_ledger') IS NOT NULL AS ledger, to_regclass('mn_commitments') IS NOT NULL AS commitments, to_regclass('v_mn_meeting') IS NOT NULL AS meetings",
    )
  ).rows[0];
  const rows: MemberOwnerRows = {};
  const questionIds = members.filter((m) => m.kind === 'meeting_question').map((m) => m.id);
  if (ready?.ledger && questionIds.length > 0) {
    rows.questions = (
      await db.query(
        `SELECT q.id::text AS id, q.owner_name FROM v_question_ledger q
          WHERE q.workspace_id=$1 AND q.id::text = ANY($2::text[])`,
        [ws, questionIds],
      )
    ).rows;
  }
  const commitmentIds = members
    .filter((m) => m.kind === 'meeting_signal' && m.signalType === 'commitment')
    .map((m) => m.id);
  if (ready?.commitments && ready?.meetings && commitmentIds.length > 0) {
    rows.commitments = (
      await db.query(
        `SELECT c.id::text AS id, p.canonical_name AS owner_name
           FROM mn_commitments c
           JOIN v_mn_meeting m ON m.workspace_id=$1 AND m.id::text = c.meeting_id::text
           LEFT JOIN mn_people p ON p.id = c.person_id
          WHERE c.id::text = ANY($2::text[])`,
        [ws, commitmentIds],
      )
    ).rows;
  }
  return memberOwnerIndex(members, rows);
}
