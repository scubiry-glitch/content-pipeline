import { createHash } from 'node:crypto';
import { normalizedPhrase } from './continuation.js';
import type { SignalType } from './signals.js';

export interface LineFact {
  id: string;
  agendaId?: string;
  blockedLink?: boolean;
  meetingId?: string | null;
  kind: SignalType | 'question' | 'risk' | 'document' | 'discussion';
  text: string;
  at: string | null;
  updated?: string | null;
  owner?: string | null;
  due?: string | null;
  state?: string | null;
  severity?: string | null;
  anchors?: number[];
  implements?: string;
  related?: string;
  supersedes?: string;
  project?: string;
}
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const canonical = (text: string) =>
  text
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[。.]$/u, '');
export function factIdentity(f: LineFact) {
  // 仅合并展示。独立账本项、不同金额、否定词、不同适用条件必须保留。
  return digest([
    f.kind,
    f.kind === 'question' && /^(议题|主题):[^。！？?!,;]+$/.test(canonical(f.text))
      ? normalizedPhrase(canonical(f.text))
      : canonical(f.text),
    f.owner,
    f.due,
    f.state,
    f.severity,
    f.project,
    f.implements,
    f.related,
    f.supersedes,
    ['commitment', 'document', 'discussion', 'risk', 'tension'].includes(f.kind) ? f.id : null,
  ]);
}
const compare = (a: LineFact, b: LineFact) =>
  (a.at ?? '').localeCompare(b.at ?? '') || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id);
function subjectOf(f: LineFact) {
  const text = canonical(f.text);
  const explicit = /^(?:议题|主题):([^。！？?!,;]+)/.exec(text);
  if (explicit) return normalizedPhrase(explicit[1]);
  const label = text.split(/[：:]/)[0];
  // 期限比较必须保留两侧条件，不能从加号后截出单个数字作为议题。
  if (/\bT\s*\+\s*\d+/i.test(label)) return label;
  const value = normalizedPhrase(label).replace(
    /^(?:建议|同意|反对|是否|暂缓|批准|确认|验收后|新的|原定|继续)+/,
    '',
  );
  const object = value.match(
    /[\p{L}\d]{2,16}(?:周期|时点|流程|日期|方案|价格|排期|期限|安排|路径|机制|核对|时间|分账|结算|验收|标准|部署|试点)/u,
  );
  return object?.[0] ?? value;
}

export function assembleIssues(input: LineFact[], boundary?: (f: LineFact) => string | undefined) {
  const projectOf = (f: LineFact) => boundary?.(f) ?? f.project;
  // 被取代的决策已退出当前候选，可能只存在于可见账本。缺失历史提示不否决正式替代。
  const canReplace = (current: LineFact, parent: LineFact) => {
    const from = projectOf(current),
      prior = projectOf(parent);
    return from === prior || (parent.state === 'superseded' && !prior && !from?.startsWith('isolated:'));
  };
  const records = [...new Map([...input].sort(compare).map((f) => [f.kind + ':' + f.id, f])).values()];
  const decisions = new Map(records.filter((f) => f.kind === 'decision').map((f) => [f.id, f]));
  // 只遍历当前可见集合。遇到循环时不用这条链推断归属。
  const roots = new Map<string, LineFact | null>();
  function root(start: LineFact) {
    const seen = new Set<string>();
    let cursor = start;
    let result: LineFact | null;
    while (true) {
      if (roots.has(cursor.id)) {
        result = roots.get(cursor.id)!;
        break;
      }
      if (seen.has(cursor.id)) {
        result = null;
        break;
      }
      seen.add(cursor.id);
      const parent = cursor.supersedes && decisions.get(cursor.supersedes);
      if (!parent || !canReplace(cursor, parent)) {
        result = cursor;
        break;
      }
      cursor = parent;
    }
    for (const id of seen) roots.set(id, result);
    return result ?? start;
  }
  const groups = new Map<string, { label: string; facts: Map<string, LineFact[]> }>();
  const corroboration = new Map<string, Set<string>>();
  const subjectKey = (f: LineFact) => digest([projectOf(f), subjectOf(f)]);
  if (boundary)
    for (const f of records) {
      if (!f.meetingId || canonical(f.text).includes(':')) continue;
      const key = subjectKey(f);
      const meetings = corroboration.get(key) ?? new Set<string>();
      meetings.add(f.meetingId);
      corroboration.set(key, meetings);
    }
  for (const source of records) {
    let f = source;
    if (source.kind === 'decision' && source.supersedes) {
      const parent = decisions.get(source.supersedes);
      if (!parent || !canReplace(source, parent) || root(source) === source) {
        const { supersedes, ...safe } = source;
        f = safe;
      }
    }
    const linked = f.kind === 'decision' ? source : decisions.get(f.implements ?? f.related ?? '');
    const anchor =
      linked && (!projectOf(f) || !projectOf(linked) || projectOf(f) === projectOf(linked))
        ? root(linked)
        : f;
    // 普通冒号前面可能只是机构名或发言人。显式议题字段和有效决策引用仍优先。
    const full = canonical(anchor.text);
    const label =
      boundary &&
      full.includes(':') &&
      !/^(议题|主题):/.test(full) &&
      ![...(corroboration.get(subjectKey(anchor)) ?? [])].some((m) => m !== anchor.meetingId)
        ? full
        : subjectOf(anchor);
    const key = digest([projectOf(anchor) ?? projectOf(f), label || anchor.id]);
    const group = groups.get(key) ?? { label: label || anchor.text, facts: new Map<string, LineFact[]>() };
    const id = factIdentity(f);
    const sources = group.facts.get(id) ?? [];
    sources.push(f);
    group.facts.set(id, sources);
    groups.set(key, group);
  }
  return [...groups].map(([key, g]) => ({
    key,
    label: g.label,
    facts: [...g.facts].map(([identity, sources]) => ({
      ...sources[0],
      identity,
      sources,
      lastAt: sources.at(-1)!.at,
    })),
  }));
}
export type LineIssue = ReturnType<typeof assembleIssues>[number] & {
  basis?: import('./issueGrouping.js').IssueBasis[];
};
