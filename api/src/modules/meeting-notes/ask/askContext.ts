// api/src/modules/meeting-notes/ask/askContext.ts
// P6.18「问」：读库组装会议上下文、回答者列表与回答者设定（零 LLM）。

import type { DatabaseAdapter } from '../types.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import { getPersonDossier, listPeopleV1, type PersonDossierResult } from '../l3/personDossierService.js';
import type { AskMeetingBase, AskPersona, AskRespondent } from './askPrompt.js';

export interface AskParticipant {
  id: string;
  name: string;
  role: string | null;
  rawLabel: string | null;
  confirmedPersonId: string | null;
  turnCount: number;
}

export interface AskMeetingContext {
  base: AskMeetingBase;
  participants: AskParticipant[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGEST_CAP = 8_000;
const BRIEF_CAP = 5_000;

function clip(s: unknown, n: number): string {
  const t = typeof s === 'string' ? s : s == null ? '' : String(s);
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function analysisDigest(an: any, nameOf: (id: string) => string): string {
  if (!an || typeof an !== 'object') return '';
  const out: string[] = [];
  const scqa = an.summary?.scqa;
  if (scqa) {
    for (const [k, label] of [['situation', '背景'], ['complication', '冲突'], ['question', '问题'], ['answer', '结论']] as const) {
      if (scqa[k]) out.push(`${label}：${clip(scqa[k], 600)}`);
    }
  }
  const decisions = an.summary?.decisions ?? an.summary?.decision;
  if (Array.isArray(decisions) && decisions.length) {
    out.push('决策：\n' + decisions.slice(0, 10).map((d: any) => `- ${clip(typeof d === 'string' ? d : d?.text ?? d?.title, 200)}`).join('\n'));
  }
  if (Array.isArray(an.tension) && an.tension.length) {
    out.push('张力：\n' + an.tension.slice(0, 10).map((t: any) =>
      `- ${t.id ?? ''} ${clip(t.topic, 120)}（${(t.between ?? []).map((b: string) => nameOf(b)).join(' ↔ ')}）：${clip(t.summary, 200)}`).join('\n'));
  }
  if (Array.isArray(an.consensus) && an.consensus.length) {
    out.push('共识 / 分歧：\n' + an.consensus.slice(0, 12).map((c: any) =>
      `- ${c.id ?? ''} [${c.kind === 'divergence' ? '分歧' : '共识'}] ${clip(c.text, 200)}`).join('\n'));
  }
  return clip(out.join('\n\n'), DIGEST_CAP);
}

/** 会议原文 + 分析摘要 + 参会人；不在本工作区返回 null */
export async function loadAskMeeting(db: DatabaseAdapter, wsId: string, meetingId: string): Promise<AskMeetingContext | null> {
  const res = await db.query(
    `SELECT m.title, m.meeting_date, a.content, a.metadata->'analysis' AS analysis
       FROM v_mn_meeting m
       JOIN assets a ON a.id = m.id AND a.workspace_id = m.workspace_id
      WHERE m.id::text = $1 AND a.workspace_id = $2::uuid
      LIMIT 1`,
    [meetingId, wsId],
  );
  const row = res.rows?.[0] as { title?: string; meeting_date?: unknown; content?: string | null; analysis?: any } | undefined;
  if (!row) return null;
  const stage0 = row.content ? buildStage0({ content: row.content }) : { turns: [], speakers: [] as Array<{ key: string; label: string }> };
  const labels = new Map(stage0.speakers.map((s) => [s.key, s.label]));
  const turns = stage0.turns.map((t) => ({ n: t.n, speaker: t.speaker ? labels.get(t.speaker) ?? t.speaker : null, text: t.text }));
  const turnCount = new Map<string, number>();
  for (const t of turns) if (t.speaker) turnCount.set(t.speaker, (turnCount.get(t.speaker) ?? 0) + 1);

  const an = row.analysis && typeof row.analysis === 'object' ? row.analysis : null;
  const participants: AskParticipant[] = (Array.isArray(an?.participants) ? an.participants : [])
    .filter((p: any) => p && typeof p.id === 'string')
    .map((p: any) => ({
      id: String(p.id),
      name: String(p.name ?? p.rawLabel ?? p.id),
      role: typeof p.role === 'string' ? p.role : null,
      rawLabel: typeof p.rawLabel === 'string' ? p.rawLabel : null,
      confirmedPersonId: typeof p.confirmedPersonId === 'string' ? p.confirmedPersonId : null,
      turnCount: typeof p.rawLabel === 'string' ? turnCount.get(p.rawLabel) ?? 0 : 0,
    }));
  // 分析没给参会人名单（或漏了人）时，用原文说话人补齐，保证每个发言人都能被选中
  const covered = new Set(participants.map((p) => p.rawLabel).filter(Boolean) as string[]);
  for (const [label, n] of turnCount) {
    if (covered.has(label)) continue;
    participants.push({ id: label, name: label, role: null, rawLabel: label, confirmedPersonId: null, turnCount: n });
  }
  const byId = new Map(participants.map((p) => [p.id, p]));
  const speakerNames: Record<string, string> = {};
  for (const p of participants) if (p.rawLabel && p.name !== p.rawLabel) speakerNames[p.rawLabel] = p.name;
  const date = row.meeting_date ? String(row.meeting_date instanceof Date ? row.meeting_date.toISOString() : row.meeting_date).slice(0, 10) : null;
  return {
    base: {
      id: meetingId,
      title: String(row.title ?? '未命名会议'),
      date,
      turns,
      speakerNames,
      analysisDigest: analysisDigest(an, (id) => byId.get(id)?.name ?? id),
    },
    participants,
  };
}

export interface AskExpertItem { id: string; name: string; title: string | null; domains: string[]; recommended: boolean }

async function listExperts(db: DatabaseAdapter, wsId: string, base: AskMeetingBase): Promise<AskExpertItem[]> {
  const res = await db.query(
    `SELECT expert_id, name, domain, display_metadata->'profile'->>'title' AS title
       FROM expert_profiles
      WHERE is_active IS NOT FALSE
        AND (workspace_id IS NULL OR workspace_id = $1::uuid OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
      ORDER BY authority_score DESC NULLS LAST, name ASC
      LIMIT 400`,
    [wsId],
  ).catch(() => ({ rows: [] as Array<Record<string, any>> }));
  const hay = `${base.title}\n${base.analysisDigest}`;
  const scored = (res.rows ?? []).map((r: any) => {
    const domains: string[] = Array.isArray(r.domain) ? r.domain.map(String) : [];
    const score = domains.reduce((s, d) => s + (d.length >= 2 && hay.includes(d) ? 1 : 0), 0);
    return { id: String(r.expert_id), name: String(r.name), title: r.title ?? null, domains, score };
  });
  const top = new Set(scored.filter((e) => e.score > 0).sort((a, b) => b.score - a.score).slice(0, 6).map((e) => e.id));
  return scored.map(({ score: _s, ...e }) => ({ ...e, recommended: top.has(e.id) }));
}

/** 抽屉「向谁问」的候选：本场参会人、花名册其他人、专家库 */
export async function listAskRespondents(db: DatabaseAdapter, wsId: string, ctx: AskMeetingContext) {
  const confirmed = new Set(ctx.participants.map((p) => p.confirmedPersonId).filter(Boolean) as string[]);
  const [people, experts] = await Promise.all([
    listPeopleV1(db, wsId, { limit: 200 }).catch(() => ({ items: [] as Array<{ id: string; name: string; role: string | null; org: string | null }> })),
    listExperts(db, wsId, ctx.base),
  ]);
  return {
    participants: ctx.participants,
    roster: people.items.filter((p) => !confirmed.has(p.id)),
    experts,
  };
}

export function dossierBrief(d: PersonDossierResult, llmProfile?: string | null): string {
  const lines: string[] = [];
  const p = d.person;
  lines.push(`姓名：${p.name}${p.role ? `；角色：${p.role}` : ''}${p.org ? `；机构：${p.org}` : ''}`);
  if (d.topics.length) lines.push('关切议题：' + d.topics.slice(0, 8).map((t) => `${t.topic}${t.latestStance ? `（最近立场：${clip(t.latestStance, 60)}）` : ''}`).join('；'));
  for (const s of d.stanceEvolution.slice(0, 5)) {
    const pts = s.points.slice(-3).map((pt) => `${pt.date ?? ''} ${clip(pt.value, 80)}`).join(' → ');
    if (pts) lines.push(`立场演变「${s.topic}」：${pts}`);
  }
  if (d.commitments.items.length) lines.push('承诺：\n' + d.commitments.items.slice(0, 8).map((c) => `- ${clip(c.text, 120)}（${c.state}${c.meetingTitle ? ` · ${clip(c.meetingTitle, 30)}` : ''}）`).join('\n'));
  if (d.decisions.length) lines.push('参与的决策：\n' + d.decisions.slice(0, 6).map((x) => `- ${clip(x.title, 120)}`).join('\n'));
  if (d.judgments.length) lines.push('说过的判断：\n' + d.judgments.slice(0, 6).map((j) => `- ${clip(j.text, 160)}`).join('\n'));
  if (d.questions.length) lines.push('反复提的问题：\n' + d.questions.slice(0, 5).map((q) => `- ${clip(q.text, 120)}`).join('\n'));
  if (llmProfile) lines.push(`已保存的画像摘录：\n${clip(llmProfile.replace(/```json[\s\S]*?```/g, ''), 1_500)}`);
  return clip(lines.join('\n'), BRIEF_CAP);
}

async function personBrief(db: DatabaseAdapter, wsId: string, personId: string): Promise<{ name: string; brief: string } | null> {
  const d = await getPersonDossier(db, wsId, personId, {}).catch(() => null);
  if (!d) return null;
  const prof = await db.query(`SELECT metadata->'llm_profile'->>'content' AS c FROM mn_people WHERE id::text = $1`, [personId])
    .catch(() => ({ rows: [] as Array<Record<string, any>> }));
  return { name: d.person.name, brief: dossierBrief(d, prof.rows?.[0]?.c ?? null) };
}

function expertBrief(r: any): string {
  const persona = r.persona ?? {};
  const prof = r.display_metadata?.profile ?? {};
  const lines = [
    prof.title ? `头衔：${prof.title}` : '',
    prof.background ? `背景：${clip(prof.background, 400)}` : '',
    persona.style ? `风格：${clip(persona.style, 200)}` : '',
    persona.tone ? `语气：${clip(persona.tone, 200)}` : '',
    Array.isArray(persona.bias) && persona.bias.length ? `偏好：${persona.bias.slice(0, 6).join('、')}` : '',
    r.method?.reasoning ? `推理方式：${clip(r.method.reasoning, 400)}` : '',
    Array.isArray(r.method?.frameworks) && r.method.frameworks.length ? `常用框架：${r.method.frameworks.slice(0, 6).join('；')}` : '',
    Array.isArray(r.anti_patterns) && r.anti_patterns.length ? `不会做：${r.anti_patterns.slice(0, 4).join('；')}` : '',
    Array.isArray(r.signature_phrases) && r.signature_phrases.length ? `口头禅：${r.signature_phrases.slice(0, 4).join('；')}` : '',
  ];
  return clip(lines.filter(Boolean).join('\n'), BRIEF_CAP);
}

/**
 * 入口只给了 id 或名字、又不在参会人名单里（如纪要待办的负责人写的是「一帆」）：
 * 人物 id → 人物档案；名字 → 花名册同名或别名 → 人物档案；都没有 → 只按本场原文里对他的提及模拟。
 */
async function resolveLooseRef(db: DatabaseAdapter, wsId: string, ctx: AskMeetingContext, ref: string): Promise<AskPersona | null> {
  if (UUID_RE.test(ref)) return resolveAskPersona(db, wsId, ctx, { kind: 'person', personId: ref });
  const name = ref.trim();
  if (!name || name.length > 60) return null;
  const hit = await db.query(
    `SELECT id::text AS id FROM mn_people
      WHERE workspace_id = $1::uuid AND (canonical_name = $2 OR $2 = ANY(COALESCE(aliases, '{}'::text[])))
      LIMIT 2`,
    [wsId, name],
  ).catch(() => ({ rows: [] as Array<Record<string, any>> }));
  // 同名多人时不猜，退回只按本场提及
  if (hit.rows?.length === 1) {
    const persona = await resolveAskPersona(db, wsId, ctx, { kind: 'person', personId: String(hit.rows[0].id) });
    if (persona) return persona;
  }
  const mentions = ctx.base.turns.filter((t) => t.text.includes(name)).length;
  return {
    kind: 'participant', name, rawLabel: null,
    brief: `此人没有作为发言人被识别，也没有对应的人物档案；本场原文里约有 ${mentions} 段提到「${name}」。只能依据这些提及和他被分配的事项推断其立场。`,
  };
}

/** 回答者设定；找不到返回 null（路由回 404） */
export async function resolveAskPersona(
  db: DatabaseAdapter, wsId: string, ctx: AskMeetingContext, r: AskRespondent,
): Promise<AskPersona | null> {
  switch (r.kind) {
    case 'meeting':
      return { kind: 'meeting', name: '本会', brief: '' };
    case 'participant': {
      // 入口给的可能是参会人 id、原稿标签或已确认的人物 id（张力双方两种都有）
      const p = ctx.participants.find((x) => x.id === r.id || x.rawLabel === r.id || x.confirmedPersonId === r.id || x.name === r.id);
      if (!p) return resolveLooseRef(db, wsId, ctx, r.id);
      const extra = p.confirmedPersonId ? await personBrief(db, wsId, p.confirmedPersonId) : null;
      const brief = [
        p.role ? `本场角色：${p.role}` : '',
        `本场发言 ${p.turnCount} 段`,
        extra ? `跨会议资料：\n${extra.brief}` : '身份未实名，只有本场记录。',
      ].filter(Boolean).join('\n');
      return { kind: 'participant', name: p.name, brief, rawLabel: p.rawLabel };
    }
    case 'person': {
      const inMeeting = ctx.participants.find((x) => x.confirmedPersonId === r.personId);
      const pb = await personBrief(db, wsId, r.personId);
      if (!pb) return null;
      return { kind: 'person', name: pb.name, brief: pb.brief, rawLabel: inMeeting?.rawLabel ?? null };
    }
    case 'expert': {
      const res = await db.query(
        `SELECT expert_id, name, persona, method, anti_patterns, signature_phrases, display_metadata
           FROM expert_profiles
          WHERE expert_id = $1 AND is_active IS NOT FALSE
            AND (workspace_id IS NULL OR workspace_id = $2::uuid OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
          LIMIT 1`,
        [r.expertId, wsId],
      ).catch(() => ({ rows: [] as Array<Record<string, any>> }));
      const row = res.rows?.[0];
      if (!row) return null;
      return { kind: 'expert', name: String(row.name), brief: expertBrief(row) };
    }
  }
}
