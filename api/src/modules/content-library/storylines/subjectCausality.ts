import { createHash } from 'node:crypto';
import type { LLMAdapter } from '../types.js';
import { readContentModelJobOutput, runContentModelJob, type ModelJobInput } from '../model/jobs.js';
import { evidenceHash, loadCausalEvidence, type CausalEvidence } from './causalEvidence.js';
import type { StorylineQueryClient } from './repository.js';

const relationTypes = new Set(['驱动', '赋能', '阻碍', '前提', '反馈']);
interface SubjectEdge { from: string; to: string; type: string; mechanism: string }
type Reference = Pick<CausalEvidence, 'kind'|'sourceId'|'lineId'>;

export function sharedMembers(members: Reference[]) {
  const sources = new Map<string, Set<string>>();
  for (const m of members) {
    const key = JSON.stringify([m.kind, m.sourceId]);
    const lines = sources.get(key) ?? new Set<string>();
    lines.add(m.lineId);
    sources.set(key, lines);
  }
  const edges = new Map<string, { a: string; b: string; nodes: {kind: string; id: string}[] }>();
  for (const key of [...sources.keys()].sort()) {
    const lines = [...sources.get(key)!].sort();
    const [kind, id] = JSON.parse(key) as [string,string];
    for (let i=0; i<lines.length; i++) {
      for (const b of lines.slice(i+1)) {
        const a = lines[i];
        const pair = JSON.stringify([a,b]);
        const edge = edges.get(pair) ?? { a, b, nodes: [] };
        edge.nodes.push({kind,id});
        edges.set(pair,edge);
      }
    }
  }
  return [...edges.values()].sort((a,b) => a.a.localeCompare(b.a) || a.b.localeCompare(b.b))
    .map(edge => ({ ...edge, shared: edge.nodes.length }));
}

export async function domainSharedMembers(db: StorylineQueryClient, ws: string, scope: string|null) {
  const result = await db.query(`SELECT DISTINCT s.id AS "lineId",m.source_kind AS kind,m.source_id AS "sourceId"
    FROM content_storylines s JOIN content_storyline_members m ON m.storyline_id=s.id AND m.workspace_id=s.workspace_id
    WHERE s.workspace_id=$1 AND s.scope_id IS NOT DISTINCT FROM $2::uuid AND s.merged_into IS NULL`,[ws,scope]);
  return sharedMembers(result.rows as Reference[]);
}

function parseEdges(text: string, ids: Set<string>): SubjectEdge[] {
  const parsed = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
  if (!Array.isArray(parsed?.edges)) throw Error('线间因果输出缺少 edges 数组');
  const chosen = new Map<string, SubjectEdge>();
  for (const item of parsed.edges) {
    if (!item || !ids.has(item.from) || !ids.has(item.to) || item.from === item.to || !relationTypes.has(item.type)) continue;
    if (typeof item.mechanism !== 'string' || !item.mechanism.trim()) continue;
    const key = JSON.stringify([item.from,item.to,item.type]);
    if (!chosen.has(key)) chosen.set(key, { from:item.from, to:item.to, type:item.type, mechanism:item.mechanism.trim().slice(0,200) });
  }
  return [...chosen.values()];
}

export async function prepareSubjectCausality(db: StorylineQueryClient, ws: string, subjectId: string, scopeId: string|null) {
  const subject = await db.query(`SELECT name FROM kernel_registry_entries WHERE workspace_id=$1 AND id=$2
    AND kind='entity' AND role='subject' AND state='confirmed'`,[ws,subjectId]);
  if (!subject.rows.length) return undefined;
  const result = await db.query(`WITH RECURSIVE refs(origin,id,state,merged_into) AS (
      SELECT id,id,state,merged_into FROM kernel_registry_entries WHERE workspace_id=$1 AND kind IN ('entity','topic')
      UNION SELECT r.origin,e.id,e.state,e.merged_into FROM refs r JOIN kernel_registry_entries e ON e.id=r.merged_into
        AND e.workspace_id=$1 WHERE r.state='merged'
    ) SELECT s.id,s.label,array_remove(array_agg(DISTINCT (c.data->>'goal') ORDER BY (c.data->>'goal')),NULL) AS goals
      FROM content_storylines s JOIN refs t ON t.origin=s.topic_id AND t.state='confirmed'
      JOIN refs route ON route.id=t.id AND route.state='confirmed'
      JOIN content_dashboard_config c ON c.entry_id=route.origin AND c.workspace_id=s.workspace_id AND c.kind='route'
      JOIN refs owner ON owner.origin=c.subject_id AND owner.state='confirmed' AND owner.id=$2
      WHERE s.workspace_id=$1 AND s.scope_id IS NOT DISTINCT FROM $3::uuid AND s.merged_into IS NULL
      GROUP BY s.id,s.label ORDER BY s.id`,[ws,subjectId,scopeId]);
  const lines = result.rows as Array<{id:string;label:string;goals:string[]}>;
  const evidence = await loadCausalEvidence(db, ws, lines.map(l => l.id));
  const byLine = new Map<string,CausalEvidence[]>();
  for (const e of evidence) {
    const list = byLine.get(e.lineId) ?? [];
    list.push(e);
    byLine.set(e.lineId,list);
  }
  const basis = lines.map(l => [l.id,l.goals,evidenceHash(l.label,byLine.get(l.id) ?? [])]);
  const memberHash = createHash('sha256').update(JSON.stringify([subjectId,scopeId,basis])).digest('hex');
  const clip = Math.max(24,Math.floor(5500 / Math.max(1,lines.length)));
  const prompt = JSON.stringify({ subject: subject.rows[0].name, lines: lines.map(l => ({
    id:l.id, label:l.label, goals:l.goals.join('、').slice(0,clip),
    evidence:(byLine.get(l.id) ?? []).flatMap(e => e.title
      ? [[e.at?.slice(0,10), e.kind, e.title].filter(Boolean).join(' ')] : []).join('；').slice(0,clip),
  })) });
  const input: ModelJobInput = {
    workspaceId:ws, job:'causality', revision:'subject-causality-v1:'+memberHash, prompt,
    system:'根据输入的议题、目标和证据，找出同一主体各线之间有依据的驱动、赋能、阻碍、前提或反馈关系。只使用输入中的故事线 ID。只输出 JSON {"edges":[{"from":"线ID","to":"另一条线ID","type":"赋能","mechanism":"简要证据与机制"}]}。缺少证据时返回空数组。',
    options:{ temperature:0, maxTokens:3000, responseFormat:'json' },
  };
  return { input, evidenceByLine: byLine, base:{subjectId,scopeId,memberHash,lines:lines.map(l => ({id:l.id,label:l.label})),crossMembership:sharedMembers(evidence)} };
}

type Prepared = NonNullable<Awaited<ReturnType<typeof prepareSubjectCausality>>>;
export async function subjectCausality(prepared: Prepared, llm: LLMAdapter, readOnlyDb?: StorylineQueryClient) {
  const {base,input} = prepared;
  const empty = {...base,causal:[] as SubjectEdge[],llmCalls:0};
  if (base.lines.length < 3) return {...empty,status:'insufficient'};
  const ids = new Set(base.lines.map(l => l.id));
  if (readOnlyDb) {
    const raw = await readContentModelJobOutput(readOnlyDb,input,llm);
    return raw === undefined ? {...empty,status:'not_cached'} : {...empty,status:'cached',causal:parseEdges(raw,ids)};
  }
  const result = await runContentModelJob(input,{provider:llm,validate:raw => { parseEdges(raw,ids); }});
  return {...empty,status:result.status,llmCalls:result.calls,
    ...('output' in result ? {causal:parseEdges(result.output,ids)} : {}),
    ...(result.status==='failed' ? {error:result.error} : {})};
}
