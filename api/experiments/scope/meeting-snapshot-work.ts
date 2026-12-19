import { completeStage3 } from '../../src/modules/meeting-notes/runs/staged/stageCompletion.js';
import type { StageRelation } from '../../src/modules/content-library/index.js';
import { activityLocator, activityText } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { meetingFamilies, eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

type RecordRow = {
  workspace: string;
  meeting: string;
  run: string;
  first: boolean;
  last: boolean;
  at: string;
  source: 'stage' | 'legacy';
  actions: string[];
  claims: string[];
};
type Grade = Parameters<typeof freezeStack>[0];
export type SnapshotInput = Pick<Grade, 'workspace' | 'refs' | 'deny'> & {
  docs: (Grade['docs'][number] & { text: string; day: string })[];
  catalog: (Grade['catalog'][number] & { parentId?: string | null })[];
  base: Record<'first' | 'back', Proposal[]>;
  records: RecordRow[];
  facts: StageRelation[];
};

const legacyFields = [
  ['people,commitments', 'mn_commitments', 'text', 'actions'],
  ['projects,decisions', 'mn_decisions', 'title', 'actions'],
  ['projects,assumptions', 'mn_assumptions', 'text', 'claims'],
] as const;

// Only the snapshot supplies the statement. Today's table is a visibility check,
// never a substitute for the text that existed at the end of the original run.
export async function readSnapshotWork(db: SuggestDb, ws: string, ids: string[]): Promise<RecordRow[]> {
  if (!ws || !ids.length) return [];
  const legacy = legacyFields
    .map(
      ([path, table, key, kind]) => `
   SELECT '${kind}' AS kind,item->>'${key}' AS line
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v.snapshot#>'{${path}}')='array'
     THEN v.snapshot#>'{${path}}' ELSE '[]'::jsonb END) item
   JOIN ${table} n ON n.workspace_id=$1 AND n.id::text=item->>'id' AND n.meeting_id=r.scope_id
   WHERE n.node_status='active' AND n.retracted_at IS NULL AND n.confidentiality IN ('public','internal')`,
    )
    .join(' UNION ALL ');
  const { rows } = await db.query(
    `WITH ranked AS (
 SELECT r.workspace_id::text AS workspace,r.scope_id,r.id,r.finished_at,r.started_at,
 r.metadata->'staged' AS stage,a.metadata->'analysis' AS analysis,
 row_number() OVER(PARTITION BY r.scope_id ORDER BY r.finished_at,r.id)=1 AS first,
 row_number() OVER(PARTITION BY r.scope_id ORDER BY r.finished_at DESC,r.id DESC)=1 AS last
 FROM mn_runs r JOIN assets a ON a.workspace_id=$1 AND a.id=r.scope_id::text
 WHERE r.workspace_id=$1 AND r.scope_kind='meeting' AND r.state='succeeded' AND r.module='mn'
 AND a.id=ANY($2::text[]) AND r.finished_at>=a.created_at AND a.is_hidden IS NOT TRUE
 AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true')
 SELECT r.workspace,r.scope_id::text AS meeting,r.id::text AS run,r.first,r.last,
 to_char(r.finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
 CASE WHEN v.id IS NOT NULL THEN 'legacy' ELSE 'stage' END AS source,
 CASE WHEN v.id IS NOT NULL THEN archive.actions ELSE
   jsonb_path_query_array(r.analysis,'$.summary.actionItems[*].what') END AS actions,
 CASE WHEN v.id IS NOT NULL THEN archive.claims ELSE
   jsonb_path_query_array(r.analysis,'$.crossView[*].claim') ||
   jsonb_path_query_array(r.analysis,'$.consensus[*].text') ||
   jsonb_path_query_array(r.analysis,'$.newCognition[*].after') END AS claims
 FROM ranked r LEFT JOIN mn_axis_versions v ON r.stage IS NULL AND v.workspace_id=$1
 AND v.run_id=r.id AND v.scope_kind='meeting' AND v.scope_id=r.scope_id AND v.axis='all'
 AND v.created_at>=r.started_at AND v.created_at<=r.finished_at AND v.snapshot->>'meetingId'=r.scope_id::text
 LEFT JOIN LATERAL (
  SELECT coalesce(jsonb_agg(line) FILTER(WHERE kind='actions'),'[]') AS actions,
   coalesce(jsonb_agg(line) FILTER(WHERE kind='claims'),'[]') AS claims
  FROM (${legacy}) entries
 ) archive ON v.id IS NOT NULL
 WHERE (r.first OR r.last) AND (v.id IS NOT NULL OR (
   r.analysis#>>'{_generated,runId}'=r.id::text AND r.analysis#>>'{_generated,by}'='staged'
   AND ${completeStage3('r.stage')}
   AND r.stage#>>'{stage5,analysis}'='written'
   AND r.stage#>>'{stage3,error}' IS NULL AND r.stage#>>'{stage5,error}' IS NULL))
 ORDER BY r.scope_id,r.id`,
    [ws, ids],
  );
  return rows;
}

const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const clean = (s: string) => norm(s.replace(/<!--[\s\S]*?(?:-->|$)/g, ' '));
function statements(a: unknown) {
  return [
    ...new Set(
      Array.isArray(a)
        ? a
            .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1200)
            .map(clean)
            .filter(Boolean)
        : [],
    ),
  ];
}

// A projected phrase must occur in the original speech. A repeated phrase
// across two model fields cannot serve as two independent pieces of evidence.
function fragments(fields: string[], body: string, masked: string[]) {
  const keys = new Set<string>();
  for (const value of fields) {
    const text = masked.reduce((v, n) => v.replaceAll(n, ' '), value);
    for (const word of text.match(/[\p{Script=Han}a-z0-9]+/gu) ?? [])
      for (let i = 0; i + 4 <= word.length; i++) {
        const key = word.slice(i, i + 4);
        if (/\p{L}/u.test(key) && body.includes(key)) keys.add(key);
      }
  }
  return keys;
}
export function prepareSnapshots(input: SnapshotInput, first: boolean) {
  const { workspace, records, facts } = input;
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const families = meetingFamilies(
    docs.map((d) => ({ ...d, text: clean(d.text) })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  return docs.flatMap((d) => {
    const matches = records.filter(
      (r) => r.meeting === d.id && r.workspace === workspace && (first ? r.first : r.last),
    );
    if (matches.length !== 1) return [];
    const r = matches[0];
    if (!d.when || !r.at || r.at < d.when || !r.run || !d.text) return [];
    const catalog = input.catalog.filter(
      (s) => s.workspace === workspace && (!first || (!!s.createdAt && s.createdAt < d.when)),
    );
    const body = norm(activityText(d.text));
    const exclusions = statements(clean(d.text).split(/[。!?;\n]/));
    const actions = statements(r.actions),
      claims = statements(r.claims);
    if (r.source === 'stage') {
      // Visibility is checked against the original turn numbers. Parsing
      // the stripped transcript again would renumber every later anchor.
      const locate = activityLocator(d.text);
      for (const f of facts) {
        if (
          f.workspaceId !== workspace ||
          f.meetingId !== d.id ||
          f.runId !== r.run ||
          !f.quote ||
          !f.id ||
          !f.predicate ||
          !f.object ||
          !f.subject ||
          f.createdAt < d.when ||
          f.createdAt > r.at ||
          !f.createdAt
        )
          continue;
        if (locate(f.quote, f.turns)) claims.push(clean(f.quote));
      }
    }
    // No undated aliases as historical positive evidence.
    const scopes = catalog.map((s) => ({ ...s, aliases: [] }));
    const named: string[] = [],
      mentions: string[] = [];
    let hasMention = false;
    const lines = statements(body.split(/[。!?;\n]/));
    for (const kind of ['client', 'project'] as const) {
      const { parties } = spokenDirectory(scopes, [], kind);
      const possible = parties.filter(
        ({ s, locate }) =>
          s.status === 'active' &&
          eligibleSubject(s.name, body) &&
          !scopes.some((x) => x.parentId === s.id) &&
          lines.filter((t) => locate(t)).length >= 2,
      );
      const seen = possible.filter(({ locate }) => [...actions, ...claims].some((t) => locate(t)));
      if (seen.length) hasMention = true;
      const contested = kind === 'project' && seen.length > 1;
      for (const { s, locate } of seen) {
        if (
          contested ||
          input.deny.has(d.id + ':' + s.id) ||
          [...lines, ...exclusions, ...actions, ...claims].some(
            (t) =>
              locate(t) && (!eligibleSubject(s.name, t, t) || /仅供参考|参考案例|终止合作|不再合作/.test(t)),
          )
        )
          continue;
        mentions.push(s.id);
        if (actions.some((a) => locate(a) && claims.some((c) => c !== a && locate(c)))) named.push(s.id);
      }
    }
    const mask = [...new Set(scopes.map((s) => norm(s.name)).filter((n) => n.length >= 2))].sort(
      (a, b) => b.length - a.length,
    );
    const action = fragments(actions, body, mask),
      claim = fragments(claims, body, mask);
    for (const k of action) claim.delete(k);
    return [
      {
        d,
        r,
        family: families.get(d.id),
        mask,
        body,
        action,
        claim,
        named,
        mentions,
        hasMention,
        hasText: !!(actions.length || claims.length),
      },
    ];
  });
}

type Sample = ReturnType<typeof prepareSnapshots>[number];
function similarity(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let hits = 0;
  for (const word of a) if (b.has(word)) hits++;
  return hits / Math.sqrt(a.size * b.size);
}
function validDay(day: string) {
  return !!day && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}
function comparable(x: Sample, y: Sample, first: boolean) {
  return (
    x.family !== y.family &&
    validDay(x.d.day) &&
    validDay(y.d.day) &&
    x.d.day !== y.d.day &&
    (!first || (y.d.day < x.d.day && y.r.at < x.d.when))
  );
}

// Freeze the source order without seeing *any* project assignments. Never fall
// back to a lower rank if the selected family lacks a usable assignment.
function rankWork(x: Sample, all: Sample[], first: boolean) {
  if (!x.action.size || !x.claim.size) return [];
  const scored = all
    .flatMap((y) => {
      if (!comparable(x, y, first)) return [];
      const a = similarity(x.action, y.action),
        b = similarity(x.claim, y.claim);
      return a && b ? [{ y, score: a * b }] : [];
    })
    .sort((a, b) => b.score - a.score);
  return scored;
}

export function snapshotStudy(input: SnapshotInput) {
  const grade = { ...input, roots: new Set<string>() };
  function pass(first: boolean) {
    const prepared = prepareSnapshots(input, first);
    const baseline = { name: 'baseline', rows: input.base[first ? 'first' : 'back'] };
    function score(key: string, rows: Proposal[]) {
      const f = freezeStack(grade, [baseline, { name: key, rows }], first);
      return { gain: f.score(f.frozen[1].gain), alone: f.score(f.admitted[1]), total: f.score(f.kept) };
    }
    const order = prepared.map((x) => rankWork(x, prepared, first));
    function feedback(mode: 'stageOnly' | 'history' | 'retrospective' | 'independent') {
      const n = mode === 'independent' ? 2 : 1;
      const rows = prepared.flatMap((x, i) => {
        if (mode === 'stageOnly' && x.r.source !== 'stage') return [];
        const sources = order[i].filter((p) => mode !== 'stageOnly' || p.y.r.source === 'stage');
        const families = new Set<string>();
        const ranked = sources.filter(({ y }) => {
          if (!y.family || families.has(y.family)) return false;
          families.add(y.family);
          return true;
        });
        if (ranked.length < n || ranked[n - 1].score === ranked[n]?.score) return [];
        const labels = new Set<string>();
        for (const { y, score } of ranked.slice(0, n)) {
          if (sources.some((p) => p.score === score && p.y.family === y.family && p.y !== y)) return [];
          const available = input.refs.filter(
            (t) =>
              t.meetingId === y.d.id &&
              t.kind === 'project' &&
              t.boundAt &&
              t.boundAt >= y.d.when &&
              (!first || mode === 'retrospective' || t.boundAt < x.d.when),
          );
          if (!available.length) return [];
          for (const t of available) {
            if (input.deny.has(y.d.id + ':' + t.scopeId)) return [];
            labels.add(t.scopeId);
          }
        }
        return labels.size === 1 ? [{ meeting: x.d.id, scope: [...labels][0] }] : [];
      });
      return score(mode, rows);
    }
    function evaluate(key: 'mentions' | 'named' | 'one' | 'two') {
      const rows = prepared.flatMap((x) => {
        const meeting = x.d.id;
        if (key === 'mentions' || key === 'named') return x[key].map((scope) => ({ meeting, scope }));
        if (!x.d.day || x.hasMention || !x.action.size || !x.claim.size) return [];
        const peers = prepared.filter(
          (y) =>
            y.named.length &&
            comparable(x, y, first) &&
            [...x.action].some((k) => y.action.has(k)) &&
            [...x.claim].some((k) => y.claim.has(k)),
        );
        const choices = new Set(peers.flatMap((y) => y.named));
        if (choices.size !== 1 || new Set(peers.map((y) => y.family)).size < (key === 'two' ? 2 : 1))
          return [];
        return [{ meeting, scope: [...choices][0] }];
      });
      return score(key, rows);
    }
    return {
      stageOnly: feedback('stageOnly'),
      history: feedback('history'),
      independent: feedback('independent'),
      retrospective: first ? feedback('retrospective') : undefined,
      legacyPaired: prepared.filter((x) => x.r.source === 'legacy' && x.action.size && x.claim.size).length,
      legacy: prepared.filter((x) => x.r.source === 'legacy').length,
      stage: prepared.filter((x) => x.r.source === 'stage').length,
      populated: prepared.filter((x) => x.hasText).length,
      paired: prepared.filter((x) => x.action.size && x.claim.size).length,
      mentions: evaluate('mentions'),
      named: evaluate('named'),
      one: evaluate('one'),
      two: evaluate('two'),
    };
  }
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    first: pass(true),
    back: pass(false),
  };
}
