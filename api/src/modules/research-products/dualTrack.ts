import { benchmarks, publicLeads } from './benchmark.js';
import { decisionCheck } from './decisionCheck.js';
import { cutoffInstant, gateNames, hash, type Evidence, type Topic } from './contracts.js';
import type { Run } from './store.js';
import type { Concern, Signal } from './concerns.js';

function localEvidence(s: Signal): Evidence {
  const origin = (s.kind === 'document' ? 'document:' : 'meeting:') + s.meeting;
  const digest = hash(JSON.stringify([s.workspace,origin,s.id,s.text,s.sides]));
  const id = [digest.slice(0,8), digest.slice(8,12), '5'+digest.slice(13,16), '8'+digest.slice(17,20), digest.slice(20,32)].join('-');
  return { id, digest, origin, sourceId:null, observedAt:s.occurred, title:s.title || '工作区材料',
    quote:[s.text,...(s.sides ?? [])].join('\n'), locator:s.kind+' / '+s.id, verification:'single',
    channel:'工作区议题', confidentiality:'internal', figure:'', basis:'' };
}

function overlaps(t: Topic, c: Concern) {
  const content = [t.key,t.title,t.mechanism].join(' ');
  const profile = benchmarks.find(b=>b.subject===c.subject);
  if (profile) return profile.publicCues.every(p=>p.test(content));
  if (!content.includes(c.subject)) return false;
  const text = c.sources.map(s => s.text).join(' ').replaceAll(c.subject,'');
  // 同一业务下的不同决策不能因业务名相同而合并。
  return Array.from(text.matchAll(/(?=([\u4e00-\u9fff]{2}))/g), m => m[1])
    .some(term => !['如何','是否','需要','进行','业务','工作','目前'].includes(term) && content.replaceAll(c.subject,'').includes(term));
}

function localTopic(c: Concern, citations: Evidence[]): Topic {
  const lead = c.sources[0];
  const issue = c.kind === '内部矛盾' ? (lead.sides ?? []).slice(0,2).join(' / ') : lead.text;
  const subject = c.subject.slice(0,24);
  const reasons = [
    c.kind, '先核对客群、渠道和观察期是否一致', '待补可比外部原始证据',
    '待确认决策口径', '若对标条件不同，保留原方案', subject,
    '来源为工作区记录，尚待原文复核', '最近记录 '+lead.occurred.slice(0,10),
  ];
  return {
    key:c.key, title:subject+' · '+lead.text.split(' · ')[0].slice(0,60), tier:c.kind,
    mechanism:issue.slice(0,520), responsible:'议题负责人', action:c.reference,
    evidenceIds:citations.map(e=>e.id), incremental:'本期关联 '+citations.length+' 份独立材料',
    gates:Object.fromEntries(gateNames.map((name,i)=>[name,{ status:'conditional' as const, reason:reasons[i] }])),
    density:{N:citations.length,S:0,L:0,R:0},
  };
}

/** 本地合并仅在外部评审结束后执行。原文不作为外部检索词或模型输入。 */
export function mergeConcerns(r: Run, out: Record<string,any>) {
  const external: Topic[] = [...out.topics];
  const seen = new Set<string>();
  const evidence = new Map((r.input.evidence ?? []).map(e=>[e.id,e]));
  let seats = 0;
  let merged = 0;
  const priorIds = new Set(r.input.priorConcernIds);
  const actions = r.input.concernActions ?? {};
  const order = (c:Concern)=>c.priority+(actions[c.key]?.action==='watch'?3:0);
  for (const c of [...(r.input.concerns ?? [])].sort((a,b)=>order(b)-order(a))) {
    if (!c.sources.length || c.sources.some(s => s.workspace !== r.workspace_id)) continue;
    const skip = (reason:string) => out.rejected.push({ title:'内部观察 · '+c.kind+' · '+c.subject,reason, internal:true });
    // 分类词表变化会改变题目键，已引用的同一批材料仍不能当作增量。
    const refs = c.sources.map(localEvidence);
    if (refs.every(ref => priorIds.has(ref.id))) {
      skip('此前报期已引用全部出处，未见新增材料');
      continue;
    }
    const lastAction = actions[c.key];
    if (lastAction && !c.sources.some(s=>Date.parse(s.occurred)>Date.parse(lastAction.at))) {
      skip('处置后未出现新材料');
      continue;
    }
    const previous = r.input.history?.filter(h=>h.key===c.key).map(h=>h.date).sort().at(-1);
    if (previous && !c.sources.some(s => Date.parse(s.occurred) >
        Date.parse(cutoffInstant(previous,r.input.config.cutoff,r.input.config.timezone)))) {
      skip('历史内部议题没有新材料');
      continue;
    }
    const match = external.find(t => !t.concern && overlaps(t,c));
    if (seen.has(c.subject) || (!match && seats >= 2)) {
      skip(seen.has(c.subject) ? '同一议题已有更高优先级线索' : '内部席位已满，保留观察');
      continue;
    }
    seen.add(c.subject);
    for (const e of refs) evidence.set(e.id,e);
    const t = match ?? localTopic(c,refs);
    const ids = refs.map(e=>e.id);
    t.concern = { ...decisionCheck(c, r.input.config.timezone), key:c.key, kind:c.kind, reference:c.reference, question:c.sources[0].text,
      leads:publicLeads(c.subject, r.input.evidence ?? [], r.input.cutoff, t.evidenceIds),
      sides:c.kind==='内部矛盾' ? c.sources[0].sides?.slice(0,2) : undefined,
      evidenceIds:ids, resonance:!!match };
    if (match) {
      merged++;
      t.evidenceIds = [...new Set([...t.evidenceIds,...ids])];
    } else {
      seats++;
      out.topics.push(t);
    }
    const counts = out.byTopic[t.key] ??= { independentOriginals:[], internalIds:[], unverifiedIds:[] };
    counts.internalIds = [...new Set([...counts.internalIds,...ids])];
    if (t.density) t.density.N = counts.internalIds.length;
  }
  r.input.evidence = [...evidence.values()];
  const selected: Topic[] = out.topics;
  Object.assign(out.funnel,{ selected:selected.length,rejectedCount:out.rejected.length,
    candidates:selected.length+out.rejected.length,merged,internalSelected:seats,
    zeroInternalHits:selected.filter(t=>!t.density?.N).length });
  if (seats<2) out.candidateGaps.push('内部关切入选 '+seats+' 题，其余缺少可独立立项的新材料');
  return out;
}

/** Keep internal quotes in the parent. A confirmed benchmark study starts with a fresh public search. */
export function studyInput(parent: Run['input'], topic: Topic): Run['input'] {
  const { concerns, priorConcernIds, ...copy } = parent;
  if (!topic.concern) return { ...copy, topic,
    evidence:copy.evidence?.filter(e => e.channel !== '工作区议题') };
  const reference = topic.concern.reference;
  return {
    cutoff:parent.cutoff, configRevision:parent.configRevision, publicBenchmark:true,
    config:{ ...parent.config, scope:'公开同业案例',rules:'仅使用有来源的公开证据，说明适用范围和反例。',
      channels:[reference], delivery:{ mode:'shadow',account:null,chat:null } },
    topic:{ key:hash(reference), title:reference, tier:'前瞻', mechanism:reference, responsible:'研究',
      action:reference, incremental:'', evidenceIds:[], gates:{} },
  };
}
