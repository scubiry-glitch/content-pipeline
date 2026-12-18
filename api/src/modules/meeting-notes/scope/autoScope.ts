import { hasIndependentMeetings, meetingFamilies } from './scopeDiscovery.js';
import { completeProjects, independentProjects, readProjectEvidence } from './projectProof.js';
import { classificationIdentity } from './classificationIdentity.js';
import type { semanticProject } from './projectSemantics.js';
import { deliveryGrowth, readDeliveryPolicy, type DeliveryPolicy, type GrowthTag } from './deliveryGrowth.js';
import { readOriginalClients } from './originalClient.js';
import { readOriginalProjects } from './originalProject.js';
import { readCaptured, readDeliveries, type DeliveryIndex } from './deliveryScopes.js';
import { scopeEvidence } from './scopeEvidence.js';
import { projectMemory } from './projectMemory.js';
import { agendaProject, tokenized, readProjectAgendas } from './projectAgenda.js';
import { projectFromHistory, readProjectHistory } from './projectHeading.js';
import { ScopeService } from './scopeService.js';
import { createHash } from 'node:crypto';
import { meetingHeading, meetingNames, readGrowthInputs, type MeetingClue } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';

type Kind = 'project' | 'client';
type Scope = {
  commissionKey?: string;
  deliveryOrigin?: boolean;
  classificationOrigin?: boolean;
  ownerEntity?: string;
  entityId?: string | null;
  parentId?: string | null;
  id: string;
  name: string;
  kind: Kind;
  status: string;
  description?: string | null;
};
type Profile = Awaited<ReturnType<typeof readGrowthInputs>>['profiles'][number];
const normalized = (s: string) => s.trim().normalize('NFKC').toLowerCase();

// 只取项目说明中完整列举的对象。标题单独命中只供回放复核。
export function descriptionProject(m: MeetingClue, scopes: Scope[]) {
  const heading = normalized(meetingHeading(m.title));
  const negative = /仅提及|举例|比如|例如|备选|不涉及|并非|不参与|不属于|无关|不归属|排除|不含|不包括/;
  if (!heading || negative.test(heading)) return;
  const words = tokenized(heading);
  const hits = new Map<string, { id: string; name: string; strong: boolean }>();
  for (const scope of scopes) {
    if (scope.kind !== 'project' || !scope.description || negative.test(scope.description)) continue;
    const list = normalized(scope.description);
    if (!/[、,;\/]/.test(list)) continue;
    for (const part of list.split(/[(),、;:\/。\n]/)) {
      const key = part.trim().replace(/等$/, '');
      if (
        !/^[\p{Script=Han}a-z0-9]{3,24}$/u.test(key) ||
        !/\p{Script=Han}/u.test(key) ||
        /^(项目管理|业务发展|日常工作|工作安排|数据分析|产品规划|基础设施|技术支持|对外合作|其他事项)$/.test(
          key,
        ) ||
        !words.has(key)
      )
        continue;
      if (
        scopes.some(
          (s) =>
            s.kind === 'project' &&
            s.id !== scope.id &&
            (normalized(s.name).includes(key) ||
              normalized(s.description ?? '').includes(key) ||
              heading.includes(normalized(s.name))),
        )
      )
        return 'ambiguous' as const;
      if (scope.status !== 'active') continue;
      const clauses = normalized(m.text)
        .split(/[。!?;\n]/)
        .map((t) => t.trim())
        .filter((t) => t.includes(key));
      const strong =
        !clauses.some((t) => negative.test(t)) &&
        clauses.some((t) => {
          if (heading !== key && t.includes(heading)) return false;
          const context = t.replaceAll(key, '').replace(/[\p{P}\p{S}\s\d]/gu, '');
          return (
            context.length >= 2 &&
            !/^(会议)?(标题|主题|议题|名称|纪要|周会|例会)$/.test(context) &&
            tokenized(t).has(key)
          );
        });
      hits.set(scope.id, { id: scope.id, name: scope.name, strong: strong || !!hits.get(scope.id)?.strong });
    }
  }
  return hits.size > 1 ? ('ambiguous' as const) : [...hits.values()][0];
}

export function planTags(
  meetings: MeetingClue[],
  profiles: Profile[],
  scopes: Scope[],
  history: Parameters<typeof projectFromHistory>[1] = [],
  agendas = new Map<string, string[]>(),
  semantic?: ReadonlyMap<string, ReturnType<typeof semanticProject>>,
  deliveries?: DeliveryIndex,
  policy?: DeliveryPolicy,
): GrowthTag[] {
  // Direct names and the proofs that supplied them belong to the same run.
  // A late run must not seed a project or veto an earlier discovery.
  const cutoff = policy?.cutoff;
  if (cutoff && deliveries) {
    deliveries = new Map([...deliveries].map(([id, row]) => [
      id, row.proofs?.some(p => !p.at || p.at > cutoff)
        ? { ...row, proofs: [], projects: [], clients: [] }
        : row,
    ]));
  }
  const memory = projectMemory(meetings, history, scopes);
  const lookup = projectFromHistory(meetings, history);
  const groups = new Map<string, { name: string; kind: Kind; ids: Set<string> }>();
  const resolve = classificationIdentity(scopes, policy);
  function add(kind: Kind, label: string, id: string, explicit = false) {
    const identity = resolve(kind, label, id, explicit);
    if (!identity) return;
    const { name } = identity;
    const key = kind + ':' + normalized(name);
    if (!groups.has(key)) groups.set(key, { kind, name, ids: new Set() });
    groups.get(key)!.ids.add(id);
  }
  const names = scopes.filter((s) => s.kind === 'project').map((s) => s.name);
  for (const m of meetings) {
    const { projects, clients } = meetingNames(m, names);
    const fields = m.names.length ? meetingNames({ ...m, names: [] }, names) : { projects, clients };
    const agenda = agendaProject(m, agendas.get(m.id) ?? [], names);
    const evidence = scopeEvidence(m, agendas.get(m.id) ?? [], scopes);
    for (const c of evidence.clients)
      if (!profiles.some((p) => p.aliases.includes(c))) add('client', c, m.id);
    if (semantic) {
      // Semantic replay keeps client classification, but never falls back to a title-based project.
      const decision = semantic.get(m.id);
      const project = scopes.find(
        (s) => s.kind === 'project' && s.status === 'active' && s.id === decision?.scopeId,
      );
      if (project && decision?.action === 'bind') {
        const key = normalized(project.name);
        const contradiction =
          projects.some((p) => normalized(p) !== key) ||
          agenda === 'ambiguous' ||
          (agenda?.strong && normalized(agenda.name) !== key) ||
          normalized(m.title + '\n' + m.text)
            .split(/[。!?;\n]/)
            .some((t) => t.includes(key) && /不涉及|不属于|不归属|无关|仅提及|排除/.test(t));
        if (!contradiction) add('project', project.name, m.id);
      }
    } else {
      const explicit = fields.projects;
      const candidate = evidence.projects.length === 1 ? evidence.projects[0] : undefined;
      // 抽取出的产品名可为项目下属对象。明确的项目字段、已有项目名称和竞争议程优先。
      const compatible =
        candidate &&
        (!projects.length ||
          (candidate.settlement &&
            projects.length === 1 &&
            !normalized(m.title).includes(normalized(projects[0])) &&
            !normalized(m.text)
              .split(/[。!?;,\n]/)
              .some(
                (part) => part.includes(normalized(projects[0])) && /归属|隶属|项目名称|所属项目/.test(part),
              ) &&
            (!projects[0].endsWith('项目') || m.text.split(projects[0]).length === 2)) ||
          (candidate.anchored && !projects.some((p) => p.endsWith('项目'))) ||
          (projects.some(
            (p) =>
              normalized(p).includes(normalized(candidate.name)) &&
              normalized(m.title).includes(normalized(p)),
          ) &&
            !projects.some((p) => p.endsWith('项目'))) ||
          projects.every((p) => normalized(p).includes(normalized(candidate.name))) ||
          (candidate.technical && projects.length === 1 && !projects[0].endsWith('项目')) ||
          (!projects.some((p) => p.endsWith('项目')) &&
            [...normalized(candidate.description ?? '').matchAll(/(?=([\p{Script=Han}]{4}))/gu)].some((hit) =>
              normalized(m.title).includes(hit[1]),
            )));
      if (
        candidate &&
        compatible &&
        (!agenda || (agenda !== 'ambiguous' && agenda.name === candidate.name)) &&
        !explicit.length &&
        !projects.some((p) => names.includes(p)) &&
        !lookup(m) &&
        candidate.status === 'active'
      ) {
        add('project', candidate.name, m.id);
      } else if (agenda !== 'ambiguous') {
        if (projects.length === 1 && (!agenda?.strong || normalized(agenda.name) === normalized(projects[0])))
          add('project', projects[0], m.id, explicit.includes(projects[0]));
        if (!projects.length) {
          const suggestion = lookup(m);
          if (!agenda && !suggestion) {
            const clue = descriptionProject(m, scopes);
            if (clue && clue !== 'ambiguous' && clue.strong) add('project', clue.name, m.id);
            else if (clue !== 'ambiguous') {
              const learned = memory(m);
              if (learned && learned !== 'ambiguous' && learned.strong && (!clue || clue.id === learned.id))
                add('project', scopes.find((s) => s.id === learned.id)!.name, m.id);
            }
          }
          if (agenda?.strong && (!suggestion || normalized(agenda.name) === suggestion.name))
            add('project', agenda.name, m.id);
          if (
            !agenda?.strong &&
            suggestion &&
            scopes.some(
              (s) =>
                s.kind === 'project' && s.id === suggestion.scopeId && normalized(s.name) === suggestion.name,
            )
          )
            add('project', suggestion.name, m.id);
        }
      }
    }
    const delivery = deliveries?.get(m.id);
    if (delivery && !semantic) {
      // A role on an anchored action may resolve an existing scope. It cannot
      // start a group alone or settle competing project statements.
      const existing = (kind: Kind, name: string) => {
        const choices = scopes.filter((s) => s.kind === kind && normalized(s.name) === normalized(name));
        if (choices.length === 1 && choices[0].status === 'active') add(kind, choices[0].name, m.id);
      };
      for (const name of delivery.clients) existing('client', name);
      if (delivery.projects.length) {
        const prior = [...groups.values()].filter((t) => t.kind === 'project' && t.ids.has(m.id));
        const options = new Set(
          [...projects, ...delivery.projects, ...prior.map((t) => t.name)].map(normalized),
        );
        if (options.size > 1 || agenda === 'ambiguous' || (agenda && !options.has(normalized(agenda.name)))) {
          for (const t of prior) t.ids.delete(m.id);
        } else existing('project', delivery.projects[0]);
      }
    }
    for (const p of profiles) {
      const history = p.history.find((h) => h.meetingId === m.id);
      if (!history) continue;
      // Require explicit participation. Mere mentions remain suggestions.
      if (!history.role && !clients.some((c) => [p.name, ...p.aliases].includes(c))) continue;
      const explicit = fields.clients.includes(p.name) || (!!history.role && history.matched === p.name);
      if (policy && history.matched !== p.name) {
        const source = resolve(
          'client',
          history.matched,
          m.id,
          !!history.role || fields.clients.includes(history.matched),
        );
        if (!source || (source.id && source.id !== resolve('client', p.name, m.id, explicit)?.id)) continue;
      }
      add('client', p.name, m.id, explicit);
    }
    for (const c of clients)
      if (
        resolve('client', c, m.id, fields.clients.includes(c))?.id &&
        !profiles.some((p) => p.aliases.includes(c))
      )
        add('client', c, m.id, fields.clients.includes(c));
  }
  const families = meetingFamilies(meetings, policy?.families ?? new Map());
  const base = [...groups.values()].flatMap(({ name, kind, ids }) => {
    if (!ids.size) return [];
    const matches = scopes.filter((s) => s.kind === kind && normalized(s.name) === normalized(name));
    const target = matches[0];
    if (matches.length > 1 || target?.deliveryOrigin || (target && target.status !== 'active')) return [];
    // An automatically created directory entry cannot replace a withdrawn witness.
    if ((!target || target.classificationOrigin) && !hasIndependentMeetings(ids, families)) return [];
    return [{ kind, name, id: matches[0]?.id as string | undefined, meetings: [...ids].sort() }];
  });
  if (!semantic && policy && deliveries)
    return deliveryGrowth(meetings, scopes, deliveries, policy, base, agendas, families);
  return base;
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
      `SELECT id,kind,name,status,description,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",parent_scope_id::text AS "parentId",entity_id::text AS "entityId",metadata->>'commissionKey' AS "commissionKey",metadata->>'ownerEntity' AS "ownerEntity",metadata->>'origin'='adr008' AS "classificationOrigin",metadata->>'origin'='adr008-delivery' AS "deliveryOrigin"
       FROM mn_scopes WHERE workspace_id=$1 AND kind IN ('project','client')`,
      [ws],
    )
  ).rows;
  const rejected = (
    await db.query(
      "SELECT name,role FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='scope' AND state IN ('rejected','merged')",
      [ws],
    )
  ).rows;
  const captured = allowed ? [] : await readCaptured(db, ws, meetings.map(m => m.id));
  const deliveries = allowed ? undefined : await readDeliveries(db, ws, meetings, false, captured);
  const visible = meetings.filter((m) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(m.id));
  const history = allowed ? [] : await readProjectHistory(db, ws);
  const agendas = allowed ? new Map() : await readProjectAgendas(db, ws, meetings);
  const policy = await readDeliveryPolicy(db, ws);
  let tags = planTags(visible, profiles, scopes, history, agendas, undefined, deliveries, policy);
  if (!allowed) {
    const skip = new Set([...policy.manualProjects.keys(), ...tags.flatMap((t) => t.meetings)]);
    const x = await readProjectEvidence(db, ws, visible, scopes, history, policy, skip);
    const { back } = await readOriginalProjects(db, ws, visible.filter(m => !skip.has(m.id)), scopes, captured);
    if (x) for (const [id, project] of independentProjects(x, false, skip)) back.set(id, project);
    tags = completeProjects(tags, visible, scopes, agendas, deliveries, policy, back);
    tags = await readOriginalClients(db, tags, visible, scopes, captured, policy);
  }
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
       VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT DO NOTHING RETURNING id`,
        [
          ws,
          tag.kind,
          tag.name,
          slug,
          JSON.stringify({
            origin: tag.deliveryOrigin ? 'adr008-delivery' : 'adr008',
            ownerEntity: tag.ownerEntity,
            commissionKey: tag.commissionKey,
          }),
        ],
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
