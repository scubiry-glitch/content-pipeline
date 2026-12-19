import { hearingAvailability } from './responsibilityHearing.js';
import { passageIndex, corroborateLinks } from './businessPassages.js';
import { stageQuery } from '../../../src/modules/meeting-notes/scope/projectResidual.js';
import { subjectsOf, feedbackBatches, type LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';

export type LocalEncoder = (texts: string[]) => Promise<number[][][]>;
const validDay = (day: string) =>
  /^\d{4}-\d\d-\d\d$/.test(day) &&
  Number.isFinite(Date.parse(day)) &&
  new Date(day).toISOString().slice(0, 10) === day;
const stamp = (t?: string): t is string =>
  !!t &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(t) &&
  validDay(t.slice(0, 10)) &&
  Number.isFinite(Date.parse(t));
const clean = (v: string) => v.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
type Episode = {
  available: string;
  meeting: string;
  day: string;
  score: number;
  scope: string;
  shared: string[];
};
function select(episodes: Episode[], day: string, veto: (id: string) => boolean, first: boolean) {
  // Rank eligible days by similarity alone. Keep all ties at the boundary.
  const days = new Map<string, Episode[]>();
  for (const e of episodes) {
    const current = days.get(e.day) ?? [];
    if (!current.length || e.score > current[0].score) days.set(e.day, [e]);
    else if (e.score === current[0].score) current.push(e);
  }
  const cutoff = [...days.values()].map((v) => v[0].score).sort((a, b) => b - a)[5] ?? 0;
  const visible = [...days.keys()].filter((d) => days.get(d)![0].score >= cutoff).sort();
  const at = (when?: string) => {
    const hits = when && days.get(when);
    if (!hits || hits.length !== 1 || veto(hits[0].scope)) return;
    return hits[0];
  };
  const past = visible.filter((d) => d < day);
  const earlier = at(past.at(-1)),
    later = at(visible.find((d) => d > day));
  const latest = at(visible.at(-1));
  const second = first ? at(past.at(-2)) : later;
  const agreement = earlier && second && earlier.scope === second.scope ? earlier.scope : undefined;
  const ranked = [...visible].sort((a, b) => days.get(b)![0].score - days.get(a)![0].score);
  const top = at(ranked[0]),
    next = at(ranked[1]);
  const tied = ranked.length > 2 && days.get(ranked[1])![0].score === days.get(ranked[2])![0].score;
  const nearest = !tied && top && next && top.scope === next.scope ? top.scope : undefined;
  const shared = !!earlier?.shared.some((k) => second?.shared.includes(k));
  // Preserve witnesses inside the caller's workspace, independently of a winning label.
  const evidence = (first ? [second, earlier] : [earlier, second]).flatMap((t) =>
    t ? [{ meeting: t.meeting, day: t.day, scope: t.scope, available: t.available }] : [],
  );
  return {
    evidence,
    nearest,
    before: earlier?.scope,
    priorSource: earlier?.meeting,
    after: later?.scope,
    latest: latest?.scope,
    bracket: first ? undefined : agreement,
    paired: agreement,
    shared,
    grounded: shared ? agreement : undefined,
    candidates: [
      ...new Set(visible.flatMap((d) => days.get(d)!.map((e) => e.scope)).filter((id) => !veto(id))),
    ].sort(),
  };
}

// These pointers identify meetings, never scopes. Freeze them before looking
// at either side's project, including whether a project has been registered.
function businessLinks(episodes: Omit<Episode, 'scope'>[]) {
  const ranked = [...episodes].sort((a, b) => b.score - a.score || a.meeting.localeCompare(b.meeting));
  const unique = (rows: typeof ranked) =>
    rows.length && rows[0].score !== rows[1]?.score ? rows[0].meeting : undefined;
  // Drop a whole tie straddling the three-meeting budget.
  const threshold = ranked[3]?.score ?? 0;
  return {
    pool: ranked.map((e) => e.meeting),
    nearest: unique(ranked),
    actor: unique(ranked.filter((e) => e.shared.length)),
    shortlist: ranked
      .slice(0, 3)
      .filter((e) => e.score > threshold)
      .map((e) => e.meeting),
  };
}

function mean(chunks: number[][]) {
  if (!chunks.length) return;
  const v = new Float64Array(chunks[0].length);
  for (const c of chunks) {
    if (!v.length || c.length !== v.length || !c.every(Number.isFinite)) throw Error('invalid local vectors');
    c.forEach((w, i) => (v[i] += w));
  }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  if (n) return v.map((x) => x / n);
}

// The event date and the time at which we learned the assignment are independent.
// No current title, inferred object, project label or target membership enters the encoder.
export async function businessMemory(
  x: LanguageInput,
  encode: LocalEncoder,
  triggered?: ReadonlySet<string>,
  observe?: (
    id: string,
    first: boolean,
    original: number[][],
    stage?: { at: string; chunks: number[][] },
  ) => void,
) {
  const ws = x.workspace;
  if (!ws) throw Error('workspace required');
  const docs = x.docs.filter((d) => d.workspace === ws && d.id).sort((a, b) => a.id.localeCompare(b.id));
  const ids = new Set(docs.map((d) => d.id));
  if (ids.size !== docs.length) throw Error('duplicate meeting');
  const family = meetingFamilies(
    docs.map((d) => ({ id: d.id, text: clean(d.text) })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  const groups = new Map<string, number[]>();
  const catalog = new Map(
    x.catalog.filter((s) => s.workspace === ws && s.status === 'active').map((s) => [s.id, s]),
  );
  const labels = docs.map((d, i) => {
    const key = family.get(d.id)!;
    groups.set(key, [...(groups.get(key) ?? []), i]);
    return x.refs.filter((r) => r.meetingId === d.id);
  });
  const hours = feedbackBatches(docs, family, labels);
  const texts = new Map<string, number>();
  function build(first: boolean) {
    return docs.map((d) => {
      const runs = x.runs.filter(
        (r) => r.workspace === ws && r.meeting === d.id && (first ? r.first : r.last),
      );
      const at = runs[0]?.at;
      if (
        !stamp(d.when) ||
        !validDay(d.day) ||
        runs.length !== 1 ||
        !runs[0].runId ||
        !stamp(at) ||
        at < d.when ||
        (first && x.finished.get(d.id) !== at)
      )
        return;
      const query = stageQuery(x, d, first);
      const body = [
        ...new Set(
          query.combined
            .split('\n')
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      ]
        .sort()
        .join('\n');
      if (!body) return;
      if (!texts.has(body)) texts.set(body, texts.size);
      return {
        at,
        body,
        action: [query.decision, query.commitment].filter(Boolean).join('\n'),
        vector: texts.get(body)!,
        keys: subjectsOf(d, x, first).keys,
      };
    });
  }
  const early = build(true),
    late = build(false);
  function transcript(first: boolean) {
    return docs.map((d) => {
      if (!triggered || !stamp(d.when) || !validDay(d.day) || (first && !triggered.has(d.id))) return;
      const body = clean(d.text).trim();
      if (!body) return;
      if (!texts.has(body)) texts.set(body, texts.size);
      return { at: d.when, vector: texts.get(body)!, keys: new Set<string>() };
    });
  }
  const rawEarly = transcript(true),
    rawLate = transcript(false);
  const retrieve = triggered ? passageIndex(docs) : undefined;
  const position = new Map(docs.map((d, i) => [d.id, i]));
  const raw = texts.size ? await encode([...texts.keys()]) : [];
  if (raw.length !== texts.size) throw Error('missing local vectors');
  const vectors = raw.map(mean);
  if (new Set(vectors.flatMap((v) => (v ? [v.length] : []))).size > 1)
    throw Error('incompatible local vectors');
  // Let an offline replay inspect exactly the same validated windows before
  // pooling. Label lookup remains separate from the choice of a source.
  if (observe) {
    for (const first of [true, false])
      docs.forEach((d, i) => {
        const text = (first ? rawEarly : rawLate)[i];
        const stage = (first ? early : late)[i];
        if (text)
          observe(
            d.id,
            first,
            raw[text.vector],
            stage ? { at: stage.at, chunks: raw[stage.vector] } : undefined,
          );
      });
  }
  const cache = new Map<number, Map<number, number>>();
  function similarity(a: number, b: number) {
    const u = vectors[a],
      v = vectors[b];
    if (!u || !v) return 0;
    if (!cache.has(a)) cache.set(a, new Map());
    const entry = cache.get(a)!;
    if (!entry.has(b))
      entry.set(
        b,
        u.reduce((s, t, i) => s + t * v[i], 0),
      );
    return entry.get(b)!;
  }
  return (first: boolean, held = false, original = false, trace: boolean | 'pool' | 'both' = false) => {
    const views = original ? (first ? rawEarly : rawLate) : first ? early : late;
    return docs.map((target, i) => {
      const query = views[i];
      const pool: { versions: number[]; best: Omit<Episode, 'scope'> }[] = [];
      const peers: Omit<Episode, 'scope'>[] = [];
      if (query)
        for (const [key, versions] of groups) {
          if (key === family.get(target.id)) continue;
          if (held && (hours[i].has('') || [...hours[versions[0]]].some((h) => !h || hours[i].has(h))))
            continue;
          const known = versions.filter((j) => !first || docs[j].when < target.when);
          if (
            !known.length ||
            known.some(
              (j) =>
                !stamp(docs[j].when) ||
                !validDay(docs[j].day) ||
                docs[j].day === target.day ||
                (first && docs[j].day > target.day),
            )
          )
            continue;
          // A revised meeting cannot supply evidence on two sides of a change.
          if (new Set(known.map((j) => docs[j].day)).size !== 1) continue;
          const choices = known
            .flatMap((j) => {
              const source = views[j];
              if (!source || (first && source.at >= target.when)) return [];
              const score = similarity(query.vector, source.vector);
              if (!(score > 0)) return [];
              return [
                {
                  available: source.at,
                  meeting: docs[j].id,
                  day: docs[j].day,
                  score,
                  shared: [...query.keys].filter((k) => source.keys.has(k)),
                },
              ];
            })
            .sort((a, b) => b.score - a.score);
          if (choices.length) {
            pool.push({ versions: known, best: choices[0] });
            if (choices[0].score !== choices[1]?.score) peers.push(choices[0]);
          }
        }
      const links = businessLinks(peers);
      const passages =
        original && query
          ? retrieve?.(
              target.id,
              links.pool,
              links.shortlist,
              (first ? early : late)[i]?.body ?? '',
              new Map(peers.map((e) => [e.meeting, e.score])),
            )
          : undefined;
      const floor = [...peers].map((e) => e.score).sort((a, b) => b - a)[6] ?? 0;
      const scores = new Map(peers.map((e) => [e.meeting, e.score]));
      const semanticSix = links.pool.filter((id) => scores.get(id)! > floor);
      const unionSix = [...new Set([...links.shortlist, ...(passages?.mixed ?? [])])];
      for (const id of semanticSix) {
        if (unionSix.includes(id)) continue;
        const group = semanticSix.filter((k) => scores.get(k) === scores.get(id) && !unionSix.includes(k));
        if (unionSix.length + group.length > 6) break;
        unionSix.push(...group);
      }
      function read(kind: 'project' | 'client') {
        const episodes: Episode[] = [];
        for (const { versions, best } of pool) {
          const known = versions.flatMap((j) =>
            labels[j].filter(
              (t) =>
                t.kind === kind &&
                stamp(t.boundAt) &&
                t.boundAt >= docs[j].when &&
                (!first || t.boundAt < target.when),
            ),
          );
          if (
            !known.some((t) => t.meetingId === best.meeting) ||
            new Set(known.map((r) => r.scopeId)).size !== 1
          )
            continue;
          const scope = known[0].scopeId;
          const item = catalog.get(scope);
          if (
            !item ||
            item.kind !== kind ||
            !stamp(item.createdAt) ||
            known.some((t) => item.createdAt! > t.boundAt!) ||
            versions.some((j) => x.deny.has(docs[j].id + ':' + scope))
          )
            continue;
          const bound = known
            .filter((t) => t.meetingId === best.meeting)
            .map((t) => t.boundAt!)
            .sort()[0];
          episodes.push({ ...best, scope, available: best.available > bound ? best.available : bound });
        }
        const veto = (id: string) => x.deny.has(target.id + ':' + id);
        const stage = first ? early : late;
        const action = stage[i]?.action;
        const hearing =
          original && kind === 'project' && action && query
            ? hearingAvailability(
                { meeting: target.id, when: target.when, day: target.day, action },
                episodes.flatMap((e) => {
                  const source = stage[position.get(e.meeting)!];
                  if (!source?.action || veto(e.scope) || !scores.has(e.meeting)) return [];
                  return [
                    {
                      ...e,
                      action: source.action,
                      available: source.at > e.available ? source.at : e.available,
                    },
                  ];
                }),
                first,
              )
            : undefined;
        return {
          // A replay may grade a chosen pointer only after the model has voted.
          assignments:
            trace && (kind === 'project' || trace === 'both')
              ? new Map(
                  episodes
                    .filter(
                      (e) =>
                        (trace === 'pool' || trace === 'both'
                          ? scores.has(e.meeting)
                          : links.shortlist.includes(e.meeting)) && !veto(e.scope),
                    )
                    .map((e) => [e.meeting, e.scope]),
                )
              : undefined,
          hearing,
          ...select(episodes, target.day, veto, first),
          corroborated: passages ? corroborateLinks(passages, episodes, veto) : undefined,
        };
      }
      return {
        meeting: target.id,
        dated: validDay(target.day),
        usable: !!query,
        links,
        passages,
        semanticSix,
        unionSix,
        project: read('project'),
        client: read('client'),
      };
    });
  };
}
