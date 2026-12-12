// runs/personRoster.ts — 每 run 一份 workspace 花名册：「只读解析、绝不造人」
//
// 匹配逻辑见 personMatcher.ts（精确 → 称谓 → 同音 → 近音候选）。本类负责 IO：
//   - 载入工作区成员、本场参会人（用于消歧）、本场标签绑定、忽略名单、人工驳回过的候选
//   - 同稿会议复用：另一工作区里内容完全相同的会议已确认的标签绑定，按标准名映射到本工作区成员
//   - 载入成员的称呼记录（人工确认过的「胡总 → 某人」及单位），并记下本场原文里出现过的单位
//   - 命不中的名字带候选停到 mn_unresolved_mentions，供复核页一键绑定 / 新建 / 忽略
//   - promptHint() 给抽取 prompt 注入「已知人物名单」，从源头减少别名与错字
import type { MeetingNotesDeps } from '../types.js';
import { normalizeName, matchKey, cleanAlias, parseNameExpression, isSpeakerPlaceholder } from '../parse/nameNormalize.js';
import {
  buildMatchIndex, idx_add, matchPerson,
  type CallSign, type MatchIndex, type MatchResult, type MatcherMember, type MatchCandidate, type MatchTier,
} from './personMatcher.js';

export interface UnresolvedEntry {
  normalized: string;
  raw: string;
  count: number;
  tier: MatchTier;
  candidates: MatchCandidate[];
}

/** 这些 tier 不进复核队列（占位由参会人绑定流程处理；忽略名单是人工决定） */
const SKIP_RECORD = new Set<MatchTier>(['placeholder', 'ignored']);

const ATTENDEE_SQL = `
  SELECT DISTINCT x::text AS attendee_id FROM (
          SELECT person_id AS x FROM mn_commitments            WHERE meeting_id::text = $1
    UNION SELECT person_id      FROM mn_speech_quality         WHERE meeting_id::text = $1
    UNION SELECT person_id      FROM mn_role_trajectory_points WHERE meeting_id::text = $1
    UNION SELECT person_id      FROM mn_silence_signals        WHERE meeting_id::text = $1
    UNION SELECT person_id      FROM mn_focus_map              WHERE meeting_id::text = $1
    UNION SELECT proposer_person_id FROM mn_decisions          WHERE meeting_id::text = $1
  ) t WHERE x IS NOT NULL`;

// 同一场会议的转写稿被导入两个工作区时（逐字稿相同），另一份上人工确认过的「说话人N → 某人」
// 对这一份同样成立。只取已确认的绑定；对方的人按 canonical_name 对到本工作区名册，对不上的不复制。
const TWIN_BINDING_SQL = `
  SELECT mp.normalized_label, mp.confirmed_person_id::text AS confirmed_person_id, p.canonical_name
    FROM mn_meeting_participants mp
    JOIN assets t ON t.id = mp.meeting_id
    JOIN assets s ON s.id::text = $1::text
    JOIN mn_people p ON p.id = mp.confirmed_person_id
   WHERE mp.status = 'confirmed'
     AND t.workspace_id <> s.workspace_id
     AND COALESCE(s.content, '') <> ''
     AND t.content = s.content`;

interface TwinBindingRow { normalized_label: string; confirmed_person_id: string; canonical_name?: string }

/** mn_people.metadata.callSigns：只收「有称呼文本」的条目，占位标签不算称呼 */
function readCallSigns(raw: unknown): CallSign[] {
  if (!Array.isArray(raw)) return [];
  const out: CallSign[] = [];
  for (const c of raw) {
    const label = (c as CallSign | null)?.label;
    if (typeof label === 'string' && label && !isSpeakerPlaceholder(label)) {
      const unit = (c as CallSign).unit;
      out.push({ label, unit: typeof unit === 'string' && unit ? unit : null });
    }
  }
  return out;
}

export class PersonRoster {
  private idx: MatchIndex;
  private unresolvedMap = new Map<string, UnresolvedEntry>();

  private constructor(
    private readonly deps: MeetingNotesDeps,
    members: MatcherMember[] = [],
    readonly workspaceId: string | null = null,
    private readonly attendeeIds: Set<string> = new Set(),
    private readonly meetingBindings: Map<string, string> = new Map(),
    private readonly ignored: Set<string> = new Set(),
    private readonly rejectedByName: Map<string, Set<string>> = new Map(),
    /** 本场原文里出现过的单位（取自各成员的称呼记录），用于区分同称呼的不同人 */
    private readonly unitsInDoc: Set<string> = new Set(),
  ) {
    this.idx = buildMatchIndex(members);
  }

  static async build(deps: MeetingNotesDeps, meetingId: string): Promise<PersonRoster> {
    const db = deps.db;
    const [memRes, wsRes, partRes, attRes, twinRes] = await Promise.all([
      db.query(
        `SELECT p.id, p.canonical_name, p.aliases, p.metadata->'callSigns' AS call_signs, p.metadata->>'person_kind' AS person_kind, p.workspace_id
           FROM mn_people p
          WHERE p.workspace_id = (SELECT workspace_id FROM assets WHERE id::text = $1::text LIMIT 1)
            AND (p.metadata->>'is_person') IS DISTINCT FROM 'false'`,
        [meetingId],
      ),
      db.query(`SELECT workspace_id::text AS ws_id, metadata->'participantOverrides' AS overrides, content FROM assets WHERE id::text = $1::text LIMIT 1`, [meetingId]),
      db.query(
        `SELECT normalized_label, confirmed_person_id::text AS confirmed_person_id, label_kind, status
           FROM mn_meeting_participants WHERE meeting_id = $1::text`,
        [meetingId],
      ).catch(() => ({ rows: [] as any[] })),
      db.query(ATTENDEE_SQL, [meetingId]).catch(() => ({ rows: [] as any[] })),
      db.query(TWIN_BINDING_SQL, [meetingId]).catch(() => ({ rows: [] as TwinBindingRow[] })),
    ]);
    const members: MatcherMember[] = (memRes.rows ?? []).map((r: any) => ({
      id: String(r.id),
      canonicalName: r.canonical_name,
      aliases: Array.isArray(r.aliases) ? r.aliases : [],
      personKind: r.person_kind ?? null,
      callSigns: readCallSigns(r.call_signs),
    }));
    const wsId: string | null = wsRes.rows?.[0]?.ws_id ?? memRes.rows?.[0]?.workspace_id ?? null;
    const memberIds = new Set(members.map((m) => m.id));

    const bindings = new Map<string, string>();
    // 标准名 → 本工作区成员；同名对应多个成员时记为 null，不用于映射
    const localByName = new Map<string, string | null>();
    for (const m of members) {
      const k = matchKey(m.canonicalName);
      localByName.set(k, localByName.has(k) ? null : m.id);
    }
    for (const r of (twinRes.rows ?? []) as TwinBindingRow[]) {
      const local = r.canonical_name ? localByName.get(matchKey(r.canonical_name)) : undefined;
      if (local && r.confirmed_person_id) bindings.set(matchKey(r.normalized_label), local);
    }
    const overrides = wsRes.rows?.[0]?.overrides;
    if (overrides && typeof overrides === 'object') {
      for (const [label, pid] of Object.entries(overrides as Record<string, string>)) {
        if (pid && memberIds.has(String(pid))) bindings.set(matchKey(label), String(pid));
      }
    }
    const attendees = new Set<string>((attRes.rows ?? []).map((r: any) => String(r.attendee_id)).filter((id: string) => memberIds.has(id)));
    for (const r of partRes.rows ?? []) {
      if (r.confirmed_person_id && memberIds.has(r.confirmed_person_id)) {
        bindings.set(matchKey(r.normalized_label), r.confirmed_person_id);
        attendees.add(r.confirmed_person_id);
      }
    }
    for (const pid of bindings.values()) attendees.add(pid);

    const ignored = new Set<string>();
    const rejected = new Map<string, Set<string>>();
    if (wsId) {
      const [ig, rj] = await Promise.all([
        db.query(`SELECT normalized_name FROM mn_name_ignore WHERE workspace_id = $1::uuid`, [wsId]).catch(() => ({ rows: [] as any[] })),
        db.query(
          `SELECT m.normalized_name, array_agg(DISTINCT r.v) AS ids
             FROM mn_unresolved_mentions m, jsonb_array_elements_text(COALESCE(m.metadata->'rejected_ids', '[]'::jsonb)) AS r(v)
            WHERE m.workspace_id = $1::uuid GROUP BY m.normalized_name`,
          [wsId],
        ).catch(() => ({ rows: [] as any[] })),
      ]);
      for (const r of ig.rows ?? []) ignored.add(matchKey(r.normalized_name));
      for (const r of rj.rows ?? []) rejected.set(matchKey(r.normalized_name), new Set((r.ids ?? []).map(String)));
    }

    // 只保留本场原文里确实出现过的单位；原文为空时不提供单位信息（匹配时不按单位区分）
    const content: string = wsRes.rows?.[0]?.content ?? '';
    const unitsInDoc = new Set<string>();
    if (content) {
      for (const m of members) for (const c of m.callSigns ?? []) if (c.unit && content.includes(c.unit)) unitsInDoc.add(c.unit);
    }

    const roster = new PersonRoster(deps, members, wsId, attendees, bindings, ignored, rejected, unitsInDoc);
    // 本场「具名」参会人标签（王林 / 张总监）精确命中的人也算参会人，用于后续称谓/同音消歧
    for (const r of partRes.rows ?? []) {
      if (r.label_kind === 'generic_asr') continue;
      const m = matchPerson(roster.idx, r.normalized_label, { meetingBindings: bindings, ignored });
      if (m.personId && (m.tier === 'exact' || m.tier === 'meeting_binding')) attendees.add(m.personId);
    }
    return roster;
  }

  get size(): number { return this.idx.members.size; }

  /** 花名册全部成员（staged Stage 0 用来生成 P:xx 注册表） */
  listMembers(): MatcherMember[] { return Array.from(this.idx.members.values()); }

  /** 本场参会人 id */
  attendees(): string[] { return Array.from(this.attendeeIds); }

  /** 本 run 内新建的人立即可解析 */
  addMember(m: MatcherMember): void { idx_add(this.idx, m); }

  /** 完整匹配结果（不记 unresolved） */
  match(rawName: string): MatchResult {
    const key = matchKey(rawName ?? '');
    return matchPerson(this.idx, rawName ?? '', {
      attendeeIds: this.attendeeIds,
      meetingBindings: this.meetingBindings,
      ignored: this.ignored,
      rejected: this.rejectedByName.get(key),
      unitsInDoc: this.unitsInDoc,
    });
  }

  private record(r: MatchResult, raw: string): void {
    if (!r.normalized || SKIP_RECORD.has(r.tier)) return;
    const cur = this.unresolvedMap.get(r.normalized);
    if (cur) cur.count += 1;
    else this.unresolvedMap.set(r.normalized, { normalized: r.normalized, raw, count: 1, tier: r.tier, candidates: r.candidates });
  }

  /** 命中返回 mn_people.id；否则带候选记入 unresolved 并返回 null。永不造人。 */
  resolve(rawName: string): string | null {
    const r = this.match(rawName);
    if (r.personId) return r.personId;
    this.record(r, rawName);
    return null;
  }

  /** 兼容旧调用点（历史上走 embedding；人名 embedding 无区分度，已移除） */
  async resolveAsync(rawName: string): Promise<string | null> {
    return this.resolve(rawName);
  }

  get unresolved(): UnresolvedEntry[] {
    return [...this.unresolvedMap.values()];
  }

  /** 抽取 prompt 用的「已知人物名单」：本场参会人在前，其后工作区真人，至多 limit 条 */
  promptHint(limit = 80): string {
    const all = [...this.idx.members.values()].filter((m) => {
      if (parseNameExpression(m.canonicalName).kind !== 'single') return false;
      if (m.personKind === 'person') return true;
      // 未分类 / unclear 只在本场出现过时才列入
      return (m.personKind == null || m.personKind === 'unclear') && this.attendeeIds.has(m.id);
    });
    all.sort((a, b) => Number(this.attendeeIds.has(b.id)) - Number(this.attendeeIds.has(a.id)) || a.canonicalName.localeCompare(b.canonicalName, 'zh'));
    const lines = all.slice(0, limit).map((m) => {
      const aliases = [...new Set((m.aliases ?? []).map(cleanAlias).filter((a): a is string => !!a && a !== normalizeName(m.canonicalName)))].slice(0, 4);
      // 参会人被人工确认过的称呼也列出来，让抽取直接输出标准名
      if (this.attendeeIds.has(m.id)) {
        for (const c of m.callSigns ?? []) {
          const a = cleanAlias(c.label);
          if (a && !aliases.includes(a) && a !== normalizeName(m.canonicalName)) aliases.push(a);
        }
      }
      return `- ${normalizeName(m.canonicalName)}${aliases.length ? `（别名：${aliases.join('、')}）` : ''}`;
    });
    if (lines.length === 0) return '';
    return `已知人物名单（输出人名时优先使用下列标准名；称谓/昵称/同音错字请还原成标准名；不在名单中的保留原文，不要臆造）：\n${lines.join('\n')}`;
  }

  async flushUnresolved(deps: MeetingNotesDeps, meetingId: string): Promise<number> {
    const items = this.unresolved;
    for (const it of items) {
      await deps.db.query(
        `INSERT INTO mn_unresolved_mentions (meeting_id, raw_name, normalized_name, occurrences, workspace_id, candidates, match_tier)
         VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6::jsonb, $7)
         ON CONFLICT (meeting_id, normalized_name)
         DO UPDATE SET occurrences = GREATEST(mn_unresolved_mentions.occurrences, EXCLUDED.occurrences),
                       candidates  = EXCLUDED.candidates,
                       match_tier  = EXCLUDED.match_tier,
                       workspace_id = COALESCE(mn_unresolved_mentions.workspace_id, EXCLUDED.workspace_id)`,
        [meetingId, it.raw, it.normalized, it.count, this.workspaceId, JSON.stringify(it.candidates), it.tier],
      );
    }
    return items.length;
  }
}
