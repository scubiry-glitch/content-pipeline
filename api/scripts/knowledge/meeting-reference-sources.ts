import { createHash } from 'node:crypto';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import { pairSpeech, type Study } from './meeting-action-control.js';
import { feedbackFreeReport } from './meeting-feedback-free.js';
import type { Client } from 'pg';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { transcriptMentions } from './meeting-project-recall.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

type Grade = Parameters<typeof freezeStack>[0];
type Source = Grade['refs'][number] & {
  workspace: string;
  source: 'accept' | 'replace' | 'upload' | 'other';
  previous: string | null;
};

// Reason strings alone do not attest to review. Check the corresponding
// decision, including the operator. Never export the free-form reason.
// The replacement is still reviewed if the original was later restored,
// but it no longer provides an exclusive negative alternative.
export async function readSources(db: Pick<Client, 'query'>, ws: string, ids: string[]): Promise<Source[]> {
  if (!ws) throw Error('missing workspace');
  return (
    await db.query<Source>(
      `SELECT m.workspace_id AS workspace,m.meeting_id AS "meetingId",m.scope_id AS "scopeId",s.kind,
 CASE WHEN q.state='rejected' THEN 'replace'
 WHEN q.state='accepted' THEN 'accept'
 WHEN m.reason='bound-at-upload' AND m.bound_by IS NOT NULL THEN 'upload'
 ELSE 'other' END AS source,
 CASE WHEN q.state='rejected' AND NOT EXISTS (
   SELECT 1 FROM mn_scope_members old WHERE old.workspace_id=$1
   AND old.meeting_id=m.meeting_id AND old.scope_id=q.scope_id
 ) THEN q.scope_id END AS previous
 FROM mn_scope_members m
 JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=m.scope_id
 LEFT JOIN mn_scope_suggestions q ON q.workspace_id=$1 AND q.meeting_id=m.meeting_id
 AND q.scope_kind=s.kind AND q.decided_by=m.bound_by AND q.decided_at IS NOT NULL
 AND ((m.reason='suggestion-accepted' AND q.scope_id=m.scope_id AND q.state='accepted')
 OR (m.reason='suggestion-replaced:'||q.id::text AND q.scope_id<>m.scope_id AND q.state='rejected'))
 WHERE m.workspace_id=$1 AND m.meeting_id=ANY($2::uuid[]) AND s.status='active'
 AND s.kind IN ('project','client') AND m.reason IS DISTINCT FROM 'adr008:classification:v1'`,
      [ws, ids],
    )
  ).rows;
}

type Input = Omit<Grade, 'docs' | 'roots'> & {
  docs: (Grade['docs'][number] & { text: string })[];
  sources: Source[];
  base: Record<'first' | 'back', Proposal[]>;
};

// Retrospective sensitivity analysis. Existing vetoes and historical inputs
// remain fixed. Even a verified decision was exposed to a recommendation.
export function sourceAudit(x: Input) {
  const grade = { ...x, roots: new Set<string>() };
  const freeze = (pass: 'first' | 'back') =>
    freezeStack(grade, [{ name: pass, rows: x.base[pass] }], pass === 'first');
  const first = freeze('first'),
    back = freeze('back');
  const { docs, active } = first;
  const key = (r: Grade['refs'][number]) => [r.meetingId, r.kind, r.scopeId].join(':');
  const trace = new Map(x.sources.filter((t) => t.workspace === x.workspace).map((t) => [key(t), t]));
  const refs = first.refs
    .filter((r) => docs.has(r.meetingId))
    .map((r) => {
      const t = trace.get(key(r));
      return { ...r, source: t?.source ?? 'other', previous: t?.previous ?? null };
    });
  const reviewed = refs.filter((r) => r.source === 'accept' || r.source === 'replace');
  const score = (pass: typeof first) => ({
    all: pass.score(pass.kept),
    reviewed: freezeStack({ ...grade, refs: reviewed }, [], false).score(pass.kept),
  });
  const mentions = transcriptMentions(x);
  const speech = new Map(
    x.docs
      .filter((d) => d.workspace === x.workspace)
      .map((d) => [
        d.id,
        buildStage0({ content: d.text.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ') }).turns.map((t) =>
          t.text.normalize('NFKC').toLowerCase(),
        ),
      ]),
  );
  const summary = (kind: 'project' | 'client') => {
    const rows = refs.filter((r) => r.kind === kind);
    const count = (links: typeof rows) => ({
      links: links.length,
      meetings: new Set(links.map((r) => r.meetingId)).size,
    });
    const by = (source: Source['source']) => count(rows.filter((r) => r.source === source));
    const pairs = { both: 0, previousOnly: 0, currentOnly: 0, neither: 0, available: 0, unpaired: 0 };
    const seen = new Map<string, string[]>();
    for (const r of rows) {
      const id = r.meetingId,
        current = active.get(r.scopeId)!;
      const names = [current.name, ...(current.aliases ?? [])].filter((name) => mentions(id, { name }));
      if (names.length) seen.set(id, [...(seen.get(id) ?? []), ...names]);
      if (r.source !== 'replace') continue;
      // The rejected alternative is deliberately retained only in this comparison.
      const old = r.previous ? active.get(r.previous) : undefined;
      if (!old || old.kind !== kind || old.id === current.id) {
        pairs.unpaired++;
        continue;
      }
      const when = docs.get(id)!.when;
      if (when && old.createdAt && old.createdAt < when && current.createdAt && current.createdAt < when)
        pairs.available++;
      const before = mentions(id, old),
        after = names.length > 0;
      pairs[before ? (after ? 'both' : 'previousOnly') : after ? 'currentOnly' : 'neither']++;
    }
    const short = [...seen].filter(([, names]) =>
      names.every((n) => Array.from(n.normalize('NFKC').trim()).length === 2),
    );
    const shortIds = new Set(short.map(([id]) => id));
    const spoken = short.filter(([id, names]) =>
      speech
        .get(id)
        ?.some((turn) => names.some((n) => turn.includes(n.normalize('NFKC').trim().toLowerCase()))),
    );
    const shortReview = rows.filter(
      (r) =>
        shortIds.has(r.meetingId) &&
        (r.source === 'accept' || r.source === 'replace') &&
        mentions(r.meetingId, active.get(r.scopeId)!),
    );
    return {
      all: count(rows),
      accept: by('accept'),
      replace: by('replace'),
      upload: by('upload'),
      other: by('other'),
      pairs,
      visible: seen.size,
      shortOnly: short.length,
      shortSpoken: spoken.length,
      shortReviewed: count(shortReview),
    };
  };
  return {
    total: docs.size,
    first: score(first),
    back: score(back),
    project: summary('project'),
    client: summary('client'),
  };
}

export type Citation = {
  workspace: string;
  id: string;
  digest: string;
  bodyHash: string;
  quote: string;
  at: string;
};

// Directory facets have no historical timestamps. Keep only original, live
// document excerpts, rechecking both the asset and its archive clearance.
export async function readCitations(db: Pick<Client, 'query'>, ws: string) {
  if (!ws) throw Error('missing workspace');
  const ids = (
    await db.query<{ id: string }>(
      `SELECT c.asset_id AS id FROM content_document_candidates c JOIN assets a ON (a.workspace_id,a.id)=(c.workspace_id,c.asset_id) WHERE c.workspace_id=$1 AND c.facts_state='cited' AND a.confidentiality='public' AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.source_kind='document' ORDER BY c.asset_id`,
      [ws],
    )
  ).rows;
  const result: Citation[] = [];
  // The CLI uses a five second statement timeout. Bound each scan of original text.
  for (let i = 0; i < ids.length; i += 80) {
    const { rows } = await db.query<Citation>(
      `WITH visible AS MATERIALIZED (
 SELECT a.id,a.workspace_id,a.document_sha256,a.content,md5(regexp_replace(a.content,'[[:space:]]+','','g')) AS fingerprint,a.created_at,a.updated_at
 FROM content_document_candidates c JOIN assets a ON (a.workspace_id,a.id,a.document_sha256)=(c.workspace_id,c.asset_id,c.document_sha256)
WHERE c.workspace_id=$1::uuid AND c.asset_id=ANY($3::text[]) AND c.facts_state='cited' AND a.confidentiality='public' AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.created_at IS NOT NULL AND a.updated_at IS NOT NULL AND a.source_kind='document'
AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.workspace_id=$1::uuid AND v.id=a.id)
AND coalesce(a.metadata#>>'{archive,confidentiality}','') NOT IN ('internal','secret')
AND coalesce(a.metadata#>>'{archive,path}','') NOT ILIKE '%!_sensitive!_%' ESCAPE '!'
AND coalesce(a.metadata#>>'{archive,sourcePath}','') NOT ILIKE '%!_sensitive!_%' ESCAPE '!'
AND a.content !~* $2
AND NOT EXISTS(SELECT 1 FROM content_archive_imports i WHERE i.workspace_id=$1::uuid AND i.asset_id=a.id AND (i.metadata->>'confidentiality' IN ('internal','secret') OR concat(i.metadata->>'sourcePath',i.metadata->>'path') ILIKE '%!_sensitive!_%' ESCAPE '!'))
)
SELECT a.workspace_id AS workspace,a.id,a.fingerprint AS "bodyHash",a.document_sha256 AS digest, f.context->>'quote' AS quote,
to_char(greatest(f.created_at,a.created_at,a.updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
FROM visible a
JOIN content_facts f ON f.asset_id=a.id AND f.context->>'workspaceId'=$1::text AND f.context->>'documentSha256'=a.document_sha256
WHERE f.created_at IS NOT NULL AND f.context->>'source'='document_l1' AND f.context->>'kind'='source_excerpt' AND f.is_current AND f.superseded_by IS NULL AND f.context#>>'{citation,unit}' IN ('page','paragraph','slide')
AND f.context#>>'{citation,index}' ~ '^[1-9][0-9]*$' AND length(btrim(f.context->>'quote'))>0 AND strpos(a.content,f.context->>'quote')>0
`,
      [
        ws,
        'CONFIDENTIAL[[:space:]]+STRATEGY|(^|[\\n\\r])[[:blank:]#*]*(CONFIDENTIAL|商密|机密|仅限内部使用)[[:blank:]*]*([\\n\\r]|$)',
        ids.slice(i, i + 80).map((d) => d.id),
      ],
    );
    result.push(...rows);
  }
  return result;
}

const clean = (s: string) =>
  s
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, '。')
    .replace(/[\r\n]+/g, '。')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '');
function* phrases(s: string) {
  for (const word of s.match(/[\p{L}\p{N}]{6,}/gu) ?? [])
    for (let i = 0; i + 6 <= word.length; i++) {
      const key = word.slice(i, i + 6);
      if (/\p{L}/u.test(key)) yield key;
    }
}
type Arm = 'document' | 'direct' | 'action' | 'peer';
const familyOf = (d: Study['docs'][number]) => d.family || d.id;
function materialPicks(x: Study, documents: Citation[], copies: Map<string, string>, first: boolean) {
  const docs = new Map(x.docs.filter((d) => d.workspace === x.workspace).map((d) => [d.id, d]));
  const actionIndex = new Map<string, { meeting: string; at: string; quote: string }[]>();
  pairSpeech(x, first, undefined, (meeting, at, quote) => {
    for (const key of new Set(phrases(quote))) {
      if (!actionIndex.has(key)) actionIndex.set(key, []);
      actionIndex.get(key)!.push({ meeting, at, quote });
    }
  });
  const arms: Record<Arm, Proposal[]> = { document: [], direct: [], action: [], peer: [] };
  const empty = { ...x, roots: new Set<string>(), refs: [], deny: new Set<string>() };
  const baseline = freezeStack(empty, [{ name: 'base', rows: x.base[first ? 'first' : 'back'] }], first);
  const stats = { open: 0, withDocument: 0, named: 0, overlap: 0, sameExcerpt: 0, ambiguous: 0 };
  const entries = x.catalog
    .filter((c) => c.workspace === x.workspace)
    .map((c) => ({ ...c, name: clean(c.name) }))
    .filter((c) => eligibleSubject(c.name, c.name))
    .sort((a, b) => b.name.length - a.name.length);
  const mentions = new Map(
    documents.map((r) => [r.quote, entries.filter((c) => eligibleSubject(c.name, r.quote, r.quote))]),
  );
  const index = new Map<string, Citation[]>();
  for (const row of documents)
    for (const key of new Set(phrases(row.quote))) {
      if (!index.has(key)) index.set(key, []);
      index.get(key)!.push(row);
    }
  for (const d of docs.values()) {
    if (baseline.kept.has(d.id)) continue;
    stats.open++;
    if (!d.text || (first && (!d.when || !x.triggers.has(d.id)))) continue;
    const available = documents.filter((r) => {
      const copy = copies.get(r.digest);
      return first ? r.at < d.when && (copy === undefined || copy > d.when) : copy === undefined;
    });
    const allowed = new Set(available);
    if (!available.length) continue;
    stats.withDocument++;
    const catalog = entries.filter((c) => !first || (!!c.createdAt && c.createdAt < d.when));
    const names = catalog.map((c) => c.name);
    const body = clean(d.text).split(/[。！？!?；;\n]/);

    const assignments = new Map<string, Set<string>>();
    const hits = new Map<string, Set<string>>();
    for (const r of available) {
      if (!assignments.has(r.digest)) assignments.set(r.digest, new Set());
      const same = new Set<string>();
      for (const c of mentions.get(r.quote) ?? []) {
        if (first && (!c.createdAt || c.createdAt >= d.when)) continue;
        assignments.get(r.digest)!.add(c.id);
        same.add(c.id);
      }
      if (same.size) hits.set(r.quote, same);
    }
    if (!hits.size) continue;
    stats.named++;
    const choices: Record<Arm, Set<string>> = {
      document: new Set(),
      direct: new Set(),
      action: new Set(),
      peer: new Set(),
    };
    const mask = (s: string) => names.reduce((text, n) => text.replaceAll(n, '。'), s);
    let linked = false,
      same = false;
    for (const line of body) {
      if (veto.test(line)) continue;
      for (const key of phrases(mask(line))) {
        if (!index.has(key)) continue;
        const found = index
          .get(key)!
          .filter(
            (r) =>
              allowed.has(r) &&
              !line.includes(r.quote) &&
              !r.quote.includes(line) &&
              mask(r.quote).includes(key),
          );
        if (!found.length) continue;
        linked = true;
        for (const r of found) {
          const ids = assignments.get(r.digest)!;
          for (const id of ids) choices.document.add(id);
          const named = hits.get(r.quote);
          if (!named) continue;
          same = true;
          for (const id of named) {
            choices.direct.add(id);
            for (const a of actionIndex.get(key) ?? []) {
              if (!mask(a.quote).includes(key) || a.quote.includes(r.quote) || r.quote.includes(a.quote))
                continue;
              if (a.meeting === d.id) choices.action.add(id);
              else if (
                familyOf(docs.get(a.meeting)!) !== familyOf(d) &&
                (!first || a.at < d.when) &&
                !line.includes(a.quote) &&
                !a.quote.includes(line)
              )
                choices.peer.add(id);
            }
          }
        }
      }
    }
    if (linked) stats.overlap++;
    if (same) stats.sameExcerpt++;
    if (choices.direct.size > 1) stats.ambiguous++;
    for (const arm of Object.keys(choices) as Arm[]) {
      if (choices[arm].size !== 1) continue;
      const id = [...choices[arm]][0];
      const item = catalog.find((c) => c.id === id);
      if (!item || item.status !== 'active') continue;
      const name = clean(item.name);
      if (body.some((line) => line.includes(name) && veto.test(line))) continue;
      arms[arm].push({ meeting: d.id, scope: id });
    }
  }
  return { arms, stats };
}

export async function materialReport(
  x: Study,
  input: Citation[],
  load: Parameters<typeof feedbackFreeReport>[1],
) {
  if (!x.workspace) throw Error('missing workspace');
  const docs = x.docs.filter((d) => d.workspace === x.workspace);
  const ids = new Set(docs.map((d) => d.id));
  const originals = docs.map((d) => ({
    bodyHash: createHash('md5').update(d.text.replace(/\s+/g, '')).digest('hex'),
    when: d.when,
    text: clean(d.text),
  }));
  const copies = new Map<string, string>();
  const documents = input
    .filter((c) => c.workspace === x.workspace && c.id && c.digest && c.bodyHash && c.at && !ids.has(c.id))
    .map((c) => ({ ...c, quote: clean(c.quote) }));
  // One duplicated long excerpt disqualifies even other excerpts of this
  // document, from the time both the excerpt and the meeting are visible.
  for (const r of documents)
    for (const d of originals) {
      if (d.bodyHash !== r.bodyHash && (r.quote.length < 28 || !d.text.includes(r.quote))) continue;
      const at = d.when > r.at ? d.when : r.at;
      if (!copies.has(r.digest) || at < copies.get(r.digest)!) copies.set(r.digest, at);
    }
  const usable = documents.filter((c) => c.quote && !veto.test(c.quote));
  const early = materialPicks(x, usable, copies, true),
    late = materialPicks(x, usable, copies, false);
  const feedback = await load();
  const run = (base: Study['base']) => feedbackFreeReport({ ...x, base }, async () => feedback);
  const baseline = await run(x.base);
  async function pass(k: 'first' | 'back') {
    const score = async (arm: Arm) => {
      const r = (await run({ first: early.arms[arm], back: late.arms[arm] }))[k];
      return {
        gain: r.afterVeto,
        veto: r.rejected,
        total: baseline[k].afterVeto.covered + r.afterVeto.covered,
      };
    };
    return {
      total: docs.length,
      baseline: baseline[k].afterVeto,
      materials: new Set(usable.filter((c) => !copies.has(c.digest)).map((c) => c.digest)).size,
      excluded: copies.size,
      stats: (k === 'first' ? early : late).stats,
      document: await score('document'),
      direct: await score('direct'),
      action: await score('action'),
      peer: await score('peer'),
      confirmedMisbindings: null,
    };
  }
  return { first: await pass('first'), back: await pass('back') };
}
