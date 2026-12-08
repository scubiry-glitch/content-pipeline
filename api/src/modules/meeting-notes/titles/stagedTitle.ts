import type { DatabaseAdapter } from '../types.js';
import type { Stage0Result } from '../runs/staged/stage0.js';
import { normalizeQuoteText, quoteMatches } from '../runs/staged/stage4.js';
import { composeTitle, needsTopicTitle, pickTitleDate, titleProtected, titleVariant } from './summaryTitle.js';

export type TitlePhrase = { turn: number; text: string };
export type TitleStatus = 'specific' | 'updated' | 'needs_evidence' | 'protected' | 'superseded';
export function titleNames(source: Stage0Result) {
  return {
    people: [...source.speakers.map(s => s.label), ...source.people.flatMap(p => [p.name, ...(p.aliases ?? [])])],
    entities: source.entities.filter(e => /^(?:brand|company|org|organization|institution|bank|agency)$/i.test(e.type || ''))
      .flatMap(e => [e.name, ...(e.aliases ?? [])]),
  };
}

export function groundedTitle(phrases: TitlePhrase[], source: Stage0Result, allowedTurns: Set<number>): { topic: string; turns: number[] } | null {
  const names = titleNames(source);
  const parts: TitlePhrase[] = [];
  for (const p of phrases) {
    if (!p || typeof p.text !== 'string' || !Number.isInteger(p.turn) || !allowedTurns.has(p.turn)) continue;
    const text = p.text.trim();
    const key = normalizeQuoteText(text);
    if (key.length < 3 || [...text].length > 24 || /[。！？\n]/u.test(text) || needsTopicTitle(text, names) ||
        /^(?:合作|会议|工作|项目|下一步|核心|业务|相关|有关|具体|总体|主要|重要|关键|本次|对接|后续|问题|数据|主题|议题|讨论|内容|方案|方向|计划|安排|推进|情况|进展)+$/u.test(text)) continue;
    const turn = source.turns.find(t => t.n === p.turn);
    if (!turn || !quoteMatches(text, [turn.text]) || parts.some(other => normalizeQuoteText(other.text).includes(key) || key.includes(normalizeQuoteText(other.text)))) continue;
    if (/(?:已经|已获|已通过|已签|已完成|已上线|已决定|确定实施|正式落地)/u.test(text)) {
      // A phrase taken from a question or proposal must not become an asserted outcome.
      const clauses = turn.text.match(/[^。！？!?；;\n]+[。！？!?；;]?/gu) ?? [];
      if (!clauses.some(c => quoteMatches(text, [c]) && !/(?:是否|能否|尚未|并非|还没|假设|如果|待确认|拟议|[?？]|[吗么][。！]?\s*$)/u.test(c))) continue;
    }
    if ([...([...parts.map(x => x.text), text].join('与'))].length > 24) continue;
    parts.push({ turn: turn.n, text });
    if (parts.length === 2) break;
  }
  const topic = parts.map(p => p.text).join('与');
  return [...topic].length >= 6 && !needsTopicTitle(topic, names) ? { topic, turns: parts.map(p => p.turn) } : null;
}

export async function saveStagedTitle(db: DatabaseAdapter, args: {
  meetingId: string; runId: string; oldTitle: string; meta: any; sourceHash: string;
  topic: string; turns: number[];
}): Promise<TitleStatus> {
  if (titleProtected(args.meta)) return 'protected';
  const date = pickTitleDate({ title: args.oldTitle, filename: args.meta?.filename, occurredAt: args.meta?.occurred_at });
  const next = composeTitle(date, args.topic) + titleVariant(args.oldTitle);
  const { rows } = await db.query(
    `UPDATE assets SET title = $4, metadata = COALESCE(metadata,'{}'::jsonb) || jsonb_build_object(
        'originalTitle', COALESCE(metadata->>'originalTitle', title), 'titleTopic', $5::text, 'titleSource', 'summary',
        'titleEvidence', jsonb_build_object('runId',$2::text,'turns',$7::jsonb,'sourceHash',$6::text))
      WHERE id = $1 AND title IS NOT DISTINCT FROM $3 AND metadata #>> '{analysis,_generated,runId}' = $2::text
        AND encode(sha256(convert_to(content,'UTF8')), 'hex') = $6
        AND lower(coalesce(metadata->>'titleSource','')) <> ALL(ARRAY['user','manual','human','edited','人工'])
        AND coalesce(metadata->>'titleLocked','false') <> 'true' AND coalesce(metadata->>'manualTitle','false') <> 'true'
        AND coalesce(metadata#>>'{analysis,manualOverride}', 'false') <> 'true'
      RETURNING id`,
    [args.meetingId, args.runId, args.oldTitle, next, args.topic, args.sourceHash, JSON.stringify(args.turns)]);
  return rows.length === 1 ? 'updated' : 'superseded';
}
