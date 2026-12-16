import { agendaProject, readProjectAgendas } from './projectAgenda.js';
import { projectFromHistory, readProjectHistory } from './projectHeading.js';
import { ScopeService } from './scopeService.js';
import { createHash } from 'node:crypto';
import { meetingNames, readGrowthInputs, type MeetingClue } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';

type Kind = 'project' | 'client';
type Scope = { id: string; name: string; kind: Kind; status: string };
type Profile = Awaited<ReturnType<typeof readGrowthInputs>>['profiles'][number];
const normalized = (s: string) => s.trim().normalize('NFKC').toLowerCase();

export function planTags(
  meetings: MeetingClue[],
  profiles: Profile[],
  scopes: Scope[],
  history: Parameters<typeof projectFromHistory>[1] = [],
  agendas = new Map<string, string[]>(),
) {
  const lookup = projectFromHistory(meetings, history);
  const groups = new Map<string, { name: string; kind: Kind; ids: Set<string> }>();
  function add(kind: Kind, name: string, id: string) {
    const key = kind + ':' + normalized(name);
    if (!groups.has(key)) groups.set(key, { kind, name, ids: new Set() });
    groups.get(key)!.ids.add(id);
  }
  const names = scopes.filter((s) => s.kind === 'project').map((s) => s.name);
  for (const m of meetings) {
    const { projects, clients } = meetingNames(m, names);
    const agenda = agendaProject(m, agendas.get(m.id) ?? [], names);
    if (agenda !== 'ambiguous') {
      if (projects.length === 1 && (!agenda?.strong || normalized(agenda.name) === normalized(projects[0])))
        add('project', projects[0], m.id);
      if (!projects.length) {
        const suggestion = lookup(m);
        if (agenda?.strong && (!suggestion || normalized(agenda.name) === suggestion.name))
          add('project', agenda.name, m.id);
        if (
          !agenda?.strong &&
          suggestion &&
          scopes.some(
            (s) => s.kind === 'project' && s.id === suggestion.scopeId && normalized(s.name) === suggestion.name,
          )
        )
          add('project', suggestion.name, m.id);
      }
    }
    for (const p of profiles) {
      const history = p.history.find((h) => h.meetingId === m.id);
      if (!history) continue;
      // Require explicit participation. Mere mentions remain suggestions.
      if (history.role || clients.some((c) => [p.name, ...p.aliases].includes(c))) add('client', p.name, m.id);
    }
    for (const c of clients)
      if (
        scopes.some((s) => s.kind === 'client' && normalized(s.name) === normalized(c)) &&
        !profiles.some((p) => p.aliases.includes(c))
      )
        add('client', c, m.id);
  }
  return [...groups.values()].flatMap(({ name, kind, ids }) => {
    const matches = scopes.filter((s) => s.kind === kind && normalized(s.name) === normalized(name));
    if (matches.length > 1 || (matches.length ? matches[0].status !== 'active' : ids.size < 2)) return [];
    return [{ kind, name, id: matches[0]?.id as string | undefined, meetings: [...ids].sort() }];
  });
}

// 调用方持有工作区事务。只写分类关系，不触碰 workspace_members、ACL 或原文。
export async function reconcileTags(db: SuggestDb, ws: string, pilotScopeId?: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
  let allowed: string[] | null = null;
  if (pilotScopeId !== undefined) {
    // 在事务内锁定成员集合，防止手工移动与撤回交叉执行。
    await db.query('LOCK TABLE mn_scope_members IN SHARE ROW EXCLUSIVE MODE');
    allowed = await pilotMeetings(db, ws, pilotScopeId);
    if (!allowed.length) return { added: 0, changes: 0 };
  }
  const { meetings, profiles } = await readGrowthInputs(db, ws, pilotScopeId ?? null);
  const scopes = (
    await db.query(
      "SELECT id,kind,name,status FROM mn_scopes WHERE workspace_id=$1 AND kind IN ('project','client')",
      [ws],
    )
  ).rows;
  const rejected = (
    await db.query(
      "SELECT name,role FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='scope' AND state IN ('rejected','merged')",
      [ws],
    )
  ).rows;
  const tags = planTags(
    meetings.filter((m) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(m.id)),
    profiles,
    scopes,
    allowed ? [] : await readProjectHistory(db, ws),
    allowed ? new Map() : await readProjectAgendas(db, ws, meetings),
  );
  const desired: { meeting: string; scope: string; kind: Kind }[] = [];
  for (const tag of tags) {
    if (allowed && tag.kind !== 'client') continue;
    if (rejected.some((r) => r.role === tag.kind && normalized(r.name) === normalized(tag.name))) continue;
    let id = tag.id;
    if (!id) {
      const slug =
        'auto-' +
        createHash('sha256')
          .update(JSON.stringify([ws, tag.kind, normalized(tag.name)]))
          .digest('hex');
      const result = await db.query(
        `INSERT INTO mn_scopes(workspace_id,kind,name,slug,metadata)
       VALUES($1,$2,$3,$4,'{"origin":"adr008"}'::jsonb) ON CONFLICT DO NOTHING RETURNING id`,
        [ws, tag.kind, tag.name, slug],
      );
      id = result.rows[0]?.id;
    }
    if (id) for (const meeting of tag.meetings) desired.push({ meeting, scope: id, kind: tag.kind });
  }
  return ScopeService.applyClassification(db, ws, desired, allowed);
}

export async function pilotMeetings(db: SuggestDb, ws: string, project: unknown) {
  if (typeof project !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(project)) return [];
  const r = await db.query(
    `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id
    WHERE m.workspace_id=$1 AND s.workspace_id=$1 AND s.id=$2 AND s.kind='project' AND s.status='active'
    FOR SHARE OF m,s`,
    [ws, project],
  );
  return r.rows.map((m) => String(m.meeting_id));
}
