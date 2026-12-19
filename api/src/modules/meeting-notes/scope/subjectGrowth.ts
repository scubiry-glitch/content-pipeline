import { resolvedRegistry, subjectKey as norm } from '../../../kernel/registry/identity.js';
import { visibleExtractionNames, visibleFields } from './visibility.js';
import { storylineEvidence } from './storylineEvidence.js';
import { createHash } from 'node:crypto';
import type { SuggestDb } from './suggestRepository.js';

type Name = { kind: 'project' | 'client'; name: string };
export type MeetingClue = {
  ingestedAt?: string;
  id: string;
  date: string | null;
  title: string;
  text: string;
  names: Name[];
};
type Registered = { id: string; name: string; aliases: string[]; state: string };
const valid = (v: string) =>
  v.length >= 2 &&
  v.length <= 80 &&
  !/^(客户|合作方|相关方|项目|公司|集团|银行|政府|对方|甲方|乙方|本公司)$/.test(v);
const unique = (items: string[]) => [...new Set(items.filter(valid))].sort();
const negative = /仅提及|举例|比如|例如|备选|不涉及|并非|不参与|不属于|无关/;
const clauses = (s: string) =>
  s
    .normalize('NFKC')
    .split(/[。！？；;\n]/)
    .filter((c) => !negative.test(c));

// 文件名只去除可辨识的日期和扩展名。保留业务数字与标题分隔符。
export function meetingHeading(title: string) {
  const raw = title
    .normalize('NFKC')
    .split(/[。！？；;\n]/, 1)[0]
    .trim()
    .replace(/\.(?:md|txt|docx?|pdf)$/i, '');
  if (negative.test(raw)) return '';
  return raw.replace(
    /^(?:19|20)\d{2}[-/]?(?:0[1-9]|1[0-2])[-/]?(?:0[1-9]|[12]\d|3[01])(?:[\s_\-]+|(?=【|\[))/u,
    '',
  );
}

export function meetingNames(m: MeetingClue, knownProjects: readonly string[] = []) {
  const text = clauses(m.title + '\n' + visibleFields(m.text)).join('\n');
  const projects: string[] = [],
    clients: string[] = [];
  for (const n of m.names)
    if (text.includes(n.name.normalize('NFKC'))) (n.kind === 'project' ? projects : clients).push(n.name);
  for (const hit of text.matchAll(
    /(?:^|[\s,、])(?:合作方|相关方|合作机构|客户|参与机构)[^\S\n]*:[^\S\n]*([\p{L}\d·、]{2,80})/gu,
  ))
    clients.push(...hit[1].split('、'));
  for (const hit of text.matchAll(
    /(?:^|[\s,、])项目(?:名称)?[^\S\n]*:[^\S\n]*([\p{L}\d·]{2,60})/gu,
  ))
    projects.push(hit[1]);
  const title = meetingHeading(m.title);
  const project = /^([\p{L}\d·]{2,25}项目)(?=$|[\s_:·\-]|周会|例会|评审|沟通会|会议纪要)/u.exec(title);
  if (project) projects.push(project[1]);
  // 已有项目允许不带“项目”后缀的独立标题字段。不同项目并列时拒绝自动选择。
  const header = /^(?:【([^】]+)】|\[([^\]]+)\])/.exec(title);
  const field = header?.[1] ?? header?.[2] ?? title.split(/[\s_:·\-]/, 1)[0];
  const fields = new Set(title.split(/[\s_:·\-、【】\[\]]/).map(norm));
  const heading = norm(field),
    full = norm(title);
  const matched = knownProjects.filter((name) => {
    const key = norm(name);
    return (
      valid(name) &&
      (heading === key ||
        full === key ||
        (full.startsWith(key) && /^(?:周会|例会|评审会|沟通会|会议纪要)$/.test(full.slice(key.length))))
    );
  });
  if (matched.length || project) {
    for (const name of knownProjects)
      if (valid(name) && (matched.includes(name) || fields.has(norm(name)))) projects.push(name);
  }
  for (const hit of text.matchAll(/(?:^|[\s,、]|由|与)([\p{L}\d·]{2,40})\(简称[:\s]*[\p{L}\d·]{2,20}\)/gu))
    clients.push(hit[1]);
  return { projects: unique(projects), clients: unique(clients), text };
}

const participation =
  /^(?:\(简称[^)]*\))?\s*(作为|成为|担任|为|转为)\s*(意向方|执行方|出资方|主办方|承办方|甲方|乙方|供应商|负责人|合作方)/;

// Scan within one clause. Ambiguous and rejected labels still shield shorter
// names, but cannot themselves contribute a role or a history entry.
function mentions(text: string, owners: Map<string, Set<string>>) {
  const rows = clauses(text).map(norm).filter(Boolean);
  const body = rows.join('\n');
  const keys = [...owners.keys()].filter((key) => body.includes(key));
  const found = new Map<string, Set<string>>();
  for (const row of rows) {
    const hits: { at: number; key: string }[] = [];
    for (const key of keys) {
      for (let at = row.indexOf(key); at >= 0; at = row.indexOf(key, at + key.length))
        hits.push({ at, key });
    }
    hits.sort((a, b) => a.at - b.at || b.key.length - a.key.length);
    let end = 0;
    for (const { at, key } of hits) {
      if (at < end) continue;
      end = at + key.length;
      if (owners.get(key)!.size !== 1) continue;
      if (!found.has(key)) found.set(key, new Set());
      if (/如果|假设|可能|是否|不再|[?]/.test(row)) continue;
      const evidence = participation.exec(row.slice(end));
      if (!evidence) continue;
      // “为甲方提供服务” identifies a beneficiary, not the role of the subject.
      if (evidence[1] === '为' && /^\s*[\p{L}\d]/u.test(row.slice(end + evidence[0].length))) continue;
      found.get(key)!.add(evidence[2]);
    }
  }
  return found;
}

// 只由独立会议及注册表推导，不以旧建议、历史自动标签或模型生成的摘要作第二份证据。
export function developSubjects(ws: string, meetings: MeetingClue[], registered: Registered[]) {
  const sources = [...new Map(meetings.map((m) => [m.id, m])).values()]
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id.localeCompare(b.id))
    .map((m) => ({ ...m, ...meetingNames(m) }));
  const owners = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  const aliases = new Map<string, Set<string>>();
  const add = (name: string, alias: string) => {
    if (!valid(norm(name)) || !valid(norm(alias))) return;
    const id = norm(name),
      key = norm(alias);
    if (!names.has(id)) names.set(id, name);
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key)!.add(id);
    if (!aliases.has(id)) aliases.set(id, new Set());
    aliases.get(id)!.add(alias);
  };
  for (const r of registered) for (const a of [r.name, ...r.aliases]) add(r.name, a);
  for (const m of sources)
    for (const c of m.clients) {
      if (!owners.has(norm(c))) add(c, c);
      const suffix = m.text.split(c.normalize('NFKC')).slice(1);
      for (const part of suffix) {
        const a = /^\(简称[:\s]*([\p{L}\d·]{2,20})\)/u.exec(part);
        if (a) add(c, a[1]);
      }
    }
  const evidence = new Map(sources.map((m) => [m.id, mentions(m.text, owners)]));
  const profiles = [];
  for (const [key, name] of names) {
    const matches = registered.filter((r) => norm(r.name) === key);
    if (new Set(matches.map(r => r.id)).size > 1) continue;
    const existing = matches[0];
    if (existing && existing.state !== 'confirmed') continue;
    const labels = [...aliases.get(key)!].filter((a) => owners.get(norm(a))?.size === 1);
    const history = sources.flatMap((m) => {
      const seen = evidence.get(m.id)!;
      const present = labels.filter((label) => seen.has(norm(label)));
      if (!present.length) return [];
      // A title or introductory mention must not hide an explicit alias later.
      const roles = new Map<string, string>();
      for (const label of present) {
        for (const role of seen.get(norm(label))!) if (!roles.has(role)) roles.set(role, label);
      }
      const role = roles.size === 1 ? [...roles.keys()][0] : null;
      const matched = role ? roles.get(role)! : present[0];
      return [{ meetingId: m.id, date: m.date, projects: m.projects, role, matched }];
    });
    if (history.length < (existing ? 1 : 2)) continue;
    profiles.push({
      id:
        existing?.id ??
        'subject:' +
          createHash('sha256')
            .update(JSON.stringify([ws, key]))
            .digest('hex'),
      name,
      aliases: labels.filter((a) => norm(a) !== key).sort(),
      history,
      origin: existing ? 'registry' : 'inferred',
    });
  }
  return profiles.sort((a, b) => a.id.localeCompare(b.id));
}

export async function readGrowthInputs(
  db: SuggestDb,
  ws: string,
  scope: string | null,
  allowed?: ReadonlySet<string>,
) {
  const source = await db.query(
    `SELECT v.id::text AS id,v.title,v.meeting_date::text AS date,
   to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ingested_at,left(a.content,16384) AS text,
   ${visibleExtractionNames} AS names, ($2::uuid IS NULL OR EXISTS (
    SELECT 1 FROM mn_scope_members ms JOIN mn_scopes s ON s.id=ms.scope_id
    WHERE s.workspace_id=$1 AND s.id=$2 AND ms.meeting_id::text=v.id)) AS in_scope
   FROM v_mn_meeting v JOIN assets a ON a.id=v.id AND a.workspace_id=v.workspace_id
   LEFT JOIN mn_scope_extractions x ON x.workspace_id=v.workspace_id AND x.meeting_id::text=v.id
     AND x.fingerprint=md5(concat_ws(chr(10),v.title,left(a.content,1600)))
   WHERE v.workspace_id=$1 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
   AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
   ORDER BY v.meeting_date,v.id`,
    [ws, scope],
  );
  const meetings: MeetingClue[] = source.rows
    .filter((m) => !allowed || allowed.has(m.id))
    .map((m) => ({
      id: m.id,
      title: m.title ?? '',
      date: m.date,
      ingestedAt: m.ingested_at,
      text: m.text ?? '',
      names: Array.isArray(m.names)
        ? m.names.filter((n: Name) => typeof n?.name === 'string' && ['client', 'project'].includes(n.kind))
        : [],
    }));
  const registry = await db.query(
    resolvedRegistry + `
    SELECT e.id,e.name,e.state, ARRAY(
      SELECT old.name FROM resolved r JOIN kernel_registry_entries old ON old.workspace_id=$1 AND old.id=r.origin
        WHERE r.id=e.id AND old.id<>e.id
      UNION SELECT a.alias FROM resolved r JOIN kernel_registry_aliases a ON a.entry_id=r.origin
        WHERE r.id=e.id AND a.workspace_id=$1 ORDER BY 1
    ) AS aliases
    FROM kernel_registry_entries e WHERE e.workspace_id=$1 AND e.kind='entity' AND e.role='subject'
      AND e.state<>'merged' ORDER BY e.id`,
    [ws],
  );
  // 同一工作区的可见证据决定身份。范围只限制返回的历史，避免首次定义简称的会议在另一项目时改名。
  const profiles = developSubjects(ws, meetings, registry.rows);
  if (!scope) return { meetings, profiles };
  const visible = new Set(source.rows.filter((row) => row.in_scope).map((row) => row.id));
  return {
    meetings: meetings.filter((m) => visible.has(m.id)),
    profiles: profiles.flatMap((p) => {
      const history = p.history.filter((h) => visible.has(h.meetingId));
      return history.length ? [{ ...p, history }] : [];
    }),
  };
}

// 只向知识库返回可用来源及其项目线索，不透传会议全文。
export async function readStorylineContext(
  db: SuggestDb,
  ws: string,
  scope: string | null,
  allowed?: ReadonlySet<string>,
) {
  const { meetings, profiles } = await readGrowthInputs(db, ws, scope, allowed);
  const projects = new Map(meetings.map((m) => [m.id, meetingNames(m).projects]));
  const evidence = await storylineEvidence(db, ws, [...projects.keys()]);
  return { profiles, projects, evidence, arrivals: new Map(meetings.map((m) => [m.id, m.ingestedAt])) };
}
