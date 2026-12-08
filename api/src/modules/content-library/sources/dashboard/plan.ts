import { z } from 'zod';

const key = z.string().trim().min(1);
const keys = z.array(key);
const route = z.object({
  id: key, lineId: key, canonicalSubject: key, canonicalConcept: key, conceptGroup: key,
  dimension: key, goal: key, priority: z.number(), signal: key, subjectsAny: keys, matchAny: keys,
  excludeAny: keys.optional(), backboneMatchAny: keys.optional(), supportLineIds: keys.optional(),
  isBackbone: z.boolean().optional(), isReserved: z.boolean().optional(),
}).strict();
const objective = z.object({id:key, title:key, target:key,
  krs:z.array(z.object({id:key, title:key, target:key, routeIds:keys}).strict())}).strict();
const snapshot = z.object({
  routes:z.array(route), aliases:z.record(key), overrides:z.record(key),
  domains:z.array(z.object({id:key, name:key, subjects:keys, keywords:keys.optional(),
    businessValueRubric:z.string().optional(), scoreMode:key.optional(), isPrimary:z.boolean().optional()}).strict()),
  lenses:z.record(z.unknown()), pins:z.record(z.object({pinned:z.boolean(), reason:z.string().optional(), pinReason:z.string().optional()}).strict()),
  pinSources:z.record(z.object({subject:z.string(),domainId:z.string().optional()})),
  okr:z.object({groups:z.array(z.object({id:key,title:key,description:z.string(),objectives:z.array(objective)}).strict())}),
});

export const targets = {beike:'default', jiangsu:'99wiki'} as const;
export type Domain = keyof typeof targets;
export type SourceKind = 'domain'|'route'|'override'|'alias'|'pin'|'okr';
export interface SourceRow {
  kind:SourceKind; key:string; data:object;
  subject?:string; concept?:string; group?:string;
}
interface Held {kind:string; key:string; reason:string}
export interface DashboardPlan {rows: Record<Domain,SourceRow[]>; held: Held[]}
const approved = (d?:string): d is Domain => d === 'beike' || d === 'jiangsu';

function unique(values:string[], label:string) {
  if (new Set(values).size !== values.length) throw new Error('重复的 '+label);
}

/** Pure preview. Nothing outside a primary domain can grant a tenant access to another domain. */
export function planDashboard(input:unknown):DashboardPlan {
  const s = snapshot.parse(input);
  unique(s.routes.map(r=>r.id),'route ID');
  unique(s.routes.map(r=>r.lineId),'line ID');
  unique(s.domains.map(d=>d.id),'domain ID');
  const plan:DashboardPlan = {rows:{beike:[],jiangsu:[]},held:[]};
  const hold = (kind:string,key:string,reason:string) => {plan.held.push({kind,key,reason});};
  const declared = new Map<string,string>();
  for (const d of s.domains) for (const name of d.subjects) {
    if (declared.has(name) && declared.get(name)!==d.id && !s.overrides[name]) throw new Error('主体领域不唯一 '+name);
    declared.set(name,d.id);
  }
  const direct = (name:string) => s.overrides[name] ?? declared.get(name);
  function chain(name:string) {
    const path = [name];
    while (s.aliases[name] && s.aliases[name]!==name) {
      name=s.aliases[name];
      if (path.includes(name)) return [];
      path.push(name);
    }
    return path;
  }
  const owner = (name:string) => direct(name) ?? chain(name).map(direct).find(Boolean);
  for (const d of s.domains) {
    if (approved(d.id)) {
      plan.rows[d.id].push({kind:'domain',key:d.id,data:{...d,subjects:d.subjects.filter(name=>owner(name)===d.id)}});
    } else hold('domain',d.id,'其他领域');
  }
  for (const d of Object.keys(targets) as Domain[]) {
    if (!plan.rows[d].length) throw new Error('快照缺少目标域 '+d);
  }

  const lineOwners = new Map(s.routes.map(r=>[r.lineId,owner(r.canonicalSubject)]));
  const routeOwners = new Map(s.routes.map(r=>[r.id,owner(r.canonicalSubject)]));
  for (const r of s.routes) {
    const domain = owner(r.canonicalSubject);
    if (!approved(domain)) {hold('route',r.id,'其他或未知领域');continue;}
    const subjectsAny = r.subjectsAny.filter(name=>owner(name)===domain);
    for (const name of r.subjectsAny.filter(name=>!subjectsAny.includes(name))) hold('route.subjectsAny',r.id+'/'+name,'跨域或未知主体');
    const data = {...r,subjectsAny};
    // Empty subject filters could turn into wildcards downstream. Limit them to the owner.
    if (!subjectsAny.length) data.subjectsAny=[r.canonicalSubject];
    if (r.supportLineIds) {
      data.supportLineIds=r.supportLineIds.filter(id=>lineOwners.get(id)===domain);
      for (const id of r.supportLineIds.filter(id=>!data.supportLineIds!.includes(id))) hold('route.supportLineIds',r.id+'/'+id,'跨域或未知线');
    }
    plan.rows[domain].push({kind:'route',key:r.id,data,subject:r.canonicalSubject,concept:r.canonicalConcept,group:r.conceptGroup});
  }
  for (const [name,domain] of Object.entries(s.overrides)) {
    if (approved(domain)) plan.rows[domain].push({kind:'override',key:name,data:{domainId:domain}});
    else hold('override',name,'其他领域');
  }
  for (const alias of Object.keys(s.aliases)) {
    const path=chain(alias);
    const subject=path.at(-1);
    const domain=subject && owner(subject);
    if (!subject || !approved(domain) || path.some(name=>direct(name) && direct(name)!==domain)) {
      hold('alias',alias,'其他领域、跨域或无法解析的别名'); continue;
    }
    plan.rows[domain].push({kind:'alias',key:alias,subject,data:{target:subject,sourceTarget:s.aliases[alias]}});
  }
  for (const [id,pin] of Object.entries(s.pins)) {
    const src=s.pinSources[id];
    const domain=src && (src.domainId ?? owner(src.subject));
    if (!src || !approved(domain) || owner(src.subject)!==domain) {hold('pin',id,'缺少一致的来源领域');continue;}
    plan.rows[domain].push({kind:'pin',key:id,data:pin,subject:src.subject});
  }
  for (const g of s.okr.groups) {
    const domain = g.id==='jiangsu-bank' ? 'jiangsu' : g.id;
    for (const o of g.objectives) {
      const refs=o.krs.flatMap(kr=>kr.routeIds);
      if (!approved(domain) || !refs.length || refs.some(id=>routeOwners.get(id)!==domain)) {
        hold('okr',g.id+'/'+o.id,'其他领域或路由无法在本域完整解析');continue;
      }
      plan.rows[domain].push({kind:'okr',key:o.id,data:{...o,groupId:g.id,groupTitle:g.title,groupDescription:g.description}});
    }
  }
  for (const id of Object.keys(s.lenses)) hold('lens',id,'全局框架待定归属');
  for (const rows of Object.values(plan.rows)) unique(rows.map(r=>r.kind+'/'+r.key),'配置外部键');
  return plan;
}
