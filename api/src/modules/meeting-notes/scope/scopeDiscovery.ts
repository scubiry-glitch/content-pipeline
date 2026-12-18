import { visibleExtractionNames, visibleFields } from './visibility.js';
import { createHash } from 'node:crypto';
import type { TypedMeetingSubject } from '../../content-library/index.js';
import type { BusinessMeeting, BusinessScope } from './businessScope.js';
import type { SuggestDb } from './suggestRepository.js';

export type SubjectClaim = {
  workspaceId: string;
  meetingId: string;
  kind: BusinessScope['kind'];
  name: string;
  entityId?: string;
  sourceId: string;
};
type ProposedGroup = {
  meeting: string;
  name: string;
  id: string;
  kind: BusinessScope['kind'];
  sourceId: string;
  evidence: string[];
  nodes: string[];
};
const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
const compact = (v: string) => norm(v).replace(/\s+/g, '');
const invalid =
  /^(项目|机构|个人|平台|业务|客户|合作方|相关方|公司|集团|银行|政府|对方|我方|本公司|甲方|乙方|我们|团队|组织|用户|总部|部门|供应商|企业|行业|市场|产品|管理|方案|工作|其他|负责人)$/;
const veto = /仅提及|只举例|举例|比如|例如|备选|不参与|不属于|不涉及|无关|不归属|排除在外/;
const occurs = (s: string, n: string) =>
  s.includes(n) && (!/^[a-z0-9]+$/.test(n) || s.split(/[^a-z0-9]+/).includes(n));

export function eligibleSubject(name: string, text: string, quote = '') {
  const n = norm(name);
  return (
    n.length >= 2 && n.length <= 80 && !invalid.test(n) && /\p{L}/u.test(n) &&
    occurs(text, n) && !veto.test(quote)
  );
}

// A single vote for all renditions of the same meeting, including cycles and exact-copy chains.
export function meetingFamilies(docs: { id: string; text: string }[], same: ReadonlyMap<string, string>) {
  const parents = new Map<string, string>();
  const root = (id: string): string => {
    let top = id;
    while (parents.has(top)) top = parents.get(top)!;
    if (top !== id) parents.set(id, top);
    return top;
  };
  function union(a: string, b: string) {
    const x = root(a),
      y = root(b);
    if (x !== y) parents.set(x < y ? y : x, x < y ? x : y);
  }
  const prints = new Map<string, string>();
  for (const m of docs) {
    const body = compact(visibleFields(m.text));
    if (!body) continue;
    if (prints.has(body)) union(m.id, prints.get(body)!);
    else prints.set(body, m.id);
  }
  for (const [id, canonical] of same) union(id, canonical);
  return new Map(docs.map((m) => [m.id, root(m.id)]));
}

// Count witnesses, not copies. Keep all supported versions once the group qualifies.
export function hasIndependentMeetings(ids: Iterable<string>, families: ReadonlyMap<string, string>) {
  let first: string | undefined;
  for (const id of ids) {
    const family = families.get(id);
    if (!family) continue;
    if (first && first !== family) return true;
    first = family;
  }
  return false;
}

export async function readScopeDiscovery(
  db: SuggestDb,
  ws: string,
  docs: BusinessMeeting[],
  facts: TypedMeetingSubject[],
) {
  const visible = new Map(docs.map((m) => [m.id, m]));
  const claims: SubjectClaim[] = [];
  const { rows } = await db.query(
    `SELECT a.id,${visibleExtractionNames} AS names FROM mn_scope_extractions x
   JOIN assets a ON a.workspace_id=$1 AND a.id=x.meeting_id::text
   JOIN v_mn_meeting v ON v.workspace_id=$1 AND v.id=a.id
   WHERE x.workspace_id=$1 AND a.id=ANY($2::text[]) AND x.fingerprint=md5(concat_ws(chr(10),v.title,left(a.content,1600)))
   AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
   AND a.metadata->>'archived' IS DISTINCT FROM 'true'`,
    [ws, [...visible.keys()]],
  );
  for (const row of rows) {
    if (!visible.has(row.id) || !Array.isArray(row.names)) continue;
    for (const n of row.names)
      if (typeof n?.name === 'string' && ['project', 'client'].includes(n.kind))
        claims.push({
          workspaceId: ws,
          meetingId: row.id,
          kind: n.kind,
          name: n.name,
          sourceId: 'extraction:' + row.id,
        });
  }
  for (const f of facts) {
    const m = visible.get(f.meetingId);
    if (
      !m ||
      f.workspaceId !== ws ||
      !f.subjectEntityId ||
      !f.subject?.trim() ||
      !f.object?.trim() ||
      !f.predicate?.trim() ||
      !f.quote ||
      !Number.isFinite(f.confidence) ||
      f.confidence < 0.65
    )
      continue;
    const quote = compact(f.quote);
    if (
      quote.length < 6 ||
      veto.test(quote) ||
      !compact(m.text).includes(quote) ||
      ![f.subject, f.object].map(compact).some((s) => s.length >= 2 && quote.includes(s))
    )
      continue;
    claims.push({
      workspaceId: ws,
      meetingId: m.id,
      kind: f.entityType === 'project' ? 'project' : 'client',
      name: f.subject,
      entityId: f.subjectEntityId,
      sourceId: f.id,
    });
  }
  const reserved = await db.query(
    `SELECT name,state='confirmed' AS catalog FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='scope' AND state IN ('confirmed','merged','rejected')
   UNION SELECT a.alias AS name,e.state='confirmed' AS catalog FROM kernel_registry_aliases a JOIN kernel_registry_entries e ON e.id=a.entry_id AND e.workspace_id=$1
   WHERE a.workspace_id=$1 AND e.kind='scope' AND e.state IN ('confirmed','merged','rejected')
   UNION SELECT canonical_name AS name,false AS catalog FROM mn_people WHERE workspace_id=$1 AND metadata->>'person_kind'='person'
   UNION SELECT unnest(aliases) AS name,false AS catalog FROM mn_people WHERE workspace_id=$1 AND metadata->>'person_kind'='person'`,
    [ws],
  );
  const names = (hide: boolean) =>
    reserved.rows.flatMap((t) => (t.name && (!hide || !t.catalog) ? [t.name as string] : []));
  return { claims, reserved: names(false), protectedNames: names(true) };
}

type Doc = ReturnType<typeof prepare>;
function prepare(m: BusinessMeeting) {
  const title = norm(m.title),
    text = norm(m.text),
    goals = m.goals.map(norm);
  const nodes = m.nodes
    .filter((t) => ['mn.decision', 'mn.commitment'].includes(t.kind))
    .map((t) => ({ ...t, text: norm(t.text) }));
  const negative = [title, ...goals, ...nodes.map((t) => t.text), ...text.split(/[。!?;\n]/)].filter((t) =>
    veto.test(t),
  );
  return { m, title, text, goals, nodes, negative, family: m.family ?? compact(text) };
}
function execution(d: Doc, n: string, longer: string[] = []) {
  const hit = (v: string) =>
    occurs(v, n) &&
    occurs(
      longer.reduce((body, label) => body.replaceAll(label, ' '), v),
      n,
    );
  if (!hit(d.text) || d.negative.some(hit)) return;
  const nodes = d.nodes.filter((t) => hit(t.text));
  if (!nodes.length) return;
  const objective = d.goals.some(hit) || hit(d.title);
  const tasks = nodes.filter((t) => t.kind === 'mn.commitment');
  const paired = nodes.some((t) => t.kind === 'mn.decision' && tasks.some((j) => j.text !== t.text));
  return { d, objective, paired, owned: tasks.some((t) => t.actor), nodes: nodes.map((t) => t.key) };
}
export function discoveredGroupId(ws: string, kind: BusinessScope['kind'], name: string) {
  return (
    'auto-' +
    createHash('sha256')
      .update(JSON.stringify([ws, kind, norm(name)]))
      .digest('hex')
  );
}
export function discoverScopes(
  ws: string,
  meetings: BusinessMeeting[],
  claims: SubjectClaim[],
  scopes: BusinessScope[],
  reserved: string[],
  allowed?: (meeting: string, name: string) => boolean,
) {
  const docs = meetings
    .filter((m) => m.when && m.text.trim())
    .map(prepare)
    .sort((a, b) => a.m.when.localeCompare(b.m.when) || a.m.id.localeCompare(b.m.id));
  const lookup = new Map(docs.map((d) => [d.m.id, d]));
  const existing = scopes
    .flatMap((s) => [s.name, ...(s.aliases ?? [])])
    .map(norm)
    .filter((n) => n.length >= 2);
  const blocked = new Set(reserved.map(norm));
  const entries = claims
    .flatMap((c) => {
      const d = lookup.get(c.meetingId),
        n = norm(c.name);
      if (
        !d ||
        !ws ||
        c.workspaceId !== ws ||
        !c.sourceId ||
        !eligibleSubject(n, d.text) ||
        d.negative.some((s) => occurs(s, n))
      )
        return [];
      return [{ ...c, n, d }];
    })
    .sort((a, b) => a.d.m.when.localeCompare(b.d.m.when) || a.sourceId.localeCompare(b.sourceId));
  const arrival: ProposedGroup[] = [],
    backfill: ProposedGroup[] = [];
  for (const n of [...new Set(entries.map((c) => c.n))].sort()) {
    if (blocked.has(n) || existing.some((k) => k.includes(n) || n.includes(k))) continue;
    const sources = entries.filter((c) => c.n === n);
    const nestedIn = entries.filter((c) => c.n !== n && c.n.includes(n));
    const rows = docs.flatMap((d) => execution(d, n) ?? []);
    if (new Set(rows.map((r) => r.d.family)).size < 2) continue;
    const choose = (target: (typeof rows)[number], first: boolean) => {
      const visible = (d: Doc) => !first || d === target.d || d.m.when < target.d.m.when;
      const known = sources.filter((c) => visible(c.d));
      if (!known.length || new Set(known.map((c) => c.kind)).size !== 1) return;
      const ids = new Set(known.flatMap((c) => (c.entityId ? [c.entityId] : [])));
      if (
        ids.size > 1 ||
        scopes.some((s) => s.entityId && ids.has(s.entityId)) ||
        entries.some((c) => visible(c.d) && c.entityId && ids.has(c.entityId) && c.n !== n)
      )
        return;
      const { kind, name, sourceId } = known[0];
      const longer = [...new Set(nestedIn.filter((c) => visible(c.d)).map((c) => c.n))].sort(
        (a, b) => b.length - a.length,
      );
      const independent = (r: typeof target) => (longer.length ? execution(r.d, n, longer) : r);
      const strong = (row: typeof target) => {
        if (kind === 'project') {
          if (
            !row.objective ||
            existingProjects.some(
              (k) =>
                occurs(row.d.title, k) ||
                row.d.goals.some((t) => occurs(t, k)) ||
                row.d.nodes.some((t) => occurs(t.text, k)),
            )
          )
            return false;
          return row.paired || row.owned || known.some((c) => c.d === row.d);
        }
        if (allowed && !allowed(row.d.m.id, n)) return false;
        return row.paired || row.objective || row.owned || known.some((c) => c.d === row.d);
      };
      const direct = independent(target);
      if (!direct || !strong(direct)) return;
      const other = rows
        .filter((r) => r.d.family !== target.d.family && visible(r.d))
        .flatMap((r) => independent(r) ?? [])
        .find(strong);
      if (!other) return;
      const id = discoveredGroupId(ws, kind, n);
      (first ? arrival : backfill).push({
        id,
        meeting: target.d.m.id,
        kind,
        name,
        sourceId,
        evidence: [target.d.m.id, other.d.m.id].sort(),
        nodes: [...direct.nodes, ...other.nodes],
      });
    };
    const existingProjects = scopes
      .filter((t) => t.kind === 'project')
      .flatMap((s) => [s.name, ...(s.aliases ?? [])].map(norm))
      .filter((n) => n.length >= 2);
    for (const row of rows) {
      choose(row, true);
      choose(row, false);
    }
  }
  function unique(rows: ProposedGroup[]) {
    return rows.filter(
      (r) =>
        r.kind !== 'project' ||
        !rows.some((t) => t.meeting === r.meeting && t.kind === 'project' && r.id !== t.id),
    );
  }
  return { arrival: unique(arrival), backfill: unique(backfill) };
}
