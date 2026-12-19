import { sourceKey } from '../storylines/aggregation.js';
import { routeKey, routeEvidence, type MatchObserver } from '../storylines/ruleRouting.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { loadKnowledgeProjection } from './projection.js';
import { indexState } from './storylinePerspectives.js';

type Line = { key: string; members: { kind: string; id: string }[] };
function memberships(lines: Line[]) {
  const map = new Map<string, Set<string>>();
  let total = 0;
  for (const l of lines)
    for (const m of l.members) {
      const k = sourceKey(m),
        set = map.get(k) ?? new Set();
      if (!set.has(l.key)) total++;
      set.add(l.key);
      map.set(k, set);
    }
  return { map, total };
}
export function compareMemberships(before: Line[], after: Line[]) {
  const a = memberships(before),
    b = memberships(after);
  const counts = { before: a.total, after: b.total, same: 0, moved: 0, lost: 0, gained: 0, partial: 0 };
  const changed = new Set<string>();
  for (const key of new Set([...a.map.keys(), ...b.map.keys()])) {
    const x = a.map.get(key),
      y = b.map.get(key);
    if (!x) counts.gained++;
    else if (!y) counts.lost++;
    else if (x.size === y.size && [...x].every((id) => y.has(id))) {
      counts.same++;
      continue;
    } else if ([...x].some((id) => y.has(id))) counts.partial++;
    else counts.moved++;
    for (const id of [...(x ?? []), ...(y ?? [])]) if (!!x?.has(id) !== !!y?.has(id)) changed.add(id);
  }
  return { ...counts, changed: [...changed] };
}

export async function routeImpact(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  rule?: string,
  lineKey?: string,
  offset = 0,
  priority?: number,
) {
  const matches = new Map<string, { id: string; why: string; selected: boolean }[]>();
  const reasons = new Map<string, string>();
  const observe: MatchObserver = (node, eligible, chosen) => {
    if (!eligible.length) return;
    matches.set(
      sourceKey(node),
      eligible.map((r) => {
        const path = routeEvidence(r, node).routing;
        const via =
          path?.via === 'owner'
            ? '目标主体'
            : path?.via === 'related'
              ? '相关主体'
              : path?.via === 'hint'
                ? '局部提示词'
                : '旧匹配';
        return {
          id: r.id,
          why:
            via + ' · ' + (path?.match === 'backbone' ? '主干' : path?.match === 'topic' ? '议题' : '匹配词'),
          selected: chosen.includes(r),
        };
      }),
    );
  };
  const p = await loadKnowledgeProjection(db, ws, scope, undefined, false, { observe, reasons });
  const rules = p.okrRouting.rules.filter((r) => !r.reserved);
  const labels = new Map(rules.map((r) => [r.id, r.label]));
  if (rule && !labels.has(rule)) return;
  const line = lineKey ? p.lines.find((l) => l.key === lineKey) : undefined;
  if (lineKey && !line) return;
  const stats = rules.map((r) => {
    const hits = p.nodes.filter((n) => matches.get(sourceKey(n))?.some((x) => x.id === r.id));
    const selected = hits.filter((n) => matches.get(sourceKey(n))!.some((x) => x.id === r.id && x.selected));
    return {
      id: r.id,
      label: r.label,
      priority: r.priority,
      matched: hits.length,
      selected: selected.length,
      overlap: hits.filter((n) => matches.get(sourceKey(n))!.length > 1).length,
      last:
        selected
          .map((n) => n.at)
          .filter(Boolean)
          .sort()
          .at(-1) ?? null,
    };
  });
  const lineLabels = new Map(p.lines.map((l) => [l.key, l.label]));
  const samples = p.nodes
    .flatMap((n) => {
      const key = sourceKey(n),
        entries = matches.get(key) ?? [];
      if (
        line
          ? !n.lineKeys.includes(line.key)
          : rule
            ? !entries.some((x) => x.id === rule)
            : entries.length < 2
      )
        return [];
      return [
        {
          kind: n.kind,
          id: n.id,
          title: n.title,
          at: n.at,
          assigned: n.lineKeys.map((k) => {
            const hit = entries.find((x) => x.selected && routeKey(x.id) === k);
            const why = reasons.get(JSON.stringify([k, key]));
            return {
              key: k,
              label: lineLabels.get(k),
              reason: hit
                ? ['规则命中', hit.why, why === '历史成员保留' || why === '人工纳入' ? why : null]
                    .filter(Boolean)
                    .join(' · ')
                : (why ?? '未知'),
            };
          }),
          rules: entries.map((x) => ({ ...x, label: labels.get(x.id) })),
        },
      ];
    })
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const base = { stats, total: samples.length, samples: samples.slice(offset, offset + 30) };
  const meta = p.meta(p.nodes);
  if (!rule) return { data: base, meta };
  const next = await loadKnowledgeProjection(
    db,
    ws,
    scope,
    undefined,
    false,
    priority === undefined ? { omitRule: rule } : { reprioritize: { id: rule, priority } },
  );
  const { changed, ...counts } = compareMemberships(p.lines, next.lines);
  const left = await indexState(db, ws, scope, p),
    right = await indexState(db, ws, scope, next);
  const refs = await db.query(
    `SELECT DISTINCT kr->>'id' AS id FROM content_dashboard_config c
 CROSS JOIN LATERAL jsonb_array_elements(c.data->'krs') kr
 WHERE c.workspace_id=$1 AND c.kind='okr' AND (kr->'routeIds') ? $2 AND kr->>'id' IS NOT NULL`,
    [ws, rule],
  );
  const indexLost = [...left].filter(([k, v]) => v.indexed && !right.get(k)?.indexed).length;
  const indexAdded = [...right].filter(([k, v]) => v.indexed && !left.get(k)?.indexed).length;
  const nextLabels = new Map(next.lines.map((l) => [l.key, l.label]));
  const affected = changed.map((k) => ({
    key: k,
    label: lineLabels.get(k) ?? nextLabels.get(k),
    current: lineLabels.has(k),
    indexChange:
      left.get(k)?.indexed && !right.get(k)?.indexed
        ? '退出'
        : right.get(k)?.indexed && !left.get(k)?.indexed
          ? '加入'
          : null,
  }));
  return {
    data: {
      ...base,
      impact: { priority, ...counts, indexLost, indexAdded, affected, krIds: refs.rows.map((r) => r.id) },
    },
    meta,
  };
}
