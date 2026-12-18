// Same-snapshot comparison. Only aggregate counts leave the transaction.
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { loadKnowledgeProjection } from '../../src/modules/content-library/views/projection.js';
import { readPerspectives } from '../../src/modules/content-library/views/storylinePerspectives.js';
import { storyCards } from '../../src/modules/content-library/views/storylineDetail.js';
import { sourceKey } from '../../src/modules/content-library/storylines/aggregation.js';

async function replay(client: Client, ws: string, scopeId?: string) {
  let next = Promise.resolve();
  const db = {
    query(sql: string, params?: unknown[]) {
      const task = next.then(() => client.query(sql, params));
      next = task.then(
        () => {},
        () => {},
      );
      return task;
    },
  };
  const start = Date.now();
  const p = await loadKnowledgeProjection(db, ws, scopeId ?? null);
  const projected = Date.now();
  const now = new Date();
  const read = async (lens: 'index' | 'discovery' | 'leads') =>
    (await readPerspectives(db, ws, p, { scopeId, lens, limit: p.lines.length + 1, offset: 0 }, now)).data
      .items;
  const index = await read('index');
  const overhead = Date.now() - projected;
  const discovery = await read('discovery'),
    leads = await read('leads');
  const all = [...index, ...discovery, ...leads];
  const unique = new Map(all.map((c) => [c.key, c]));
  const old = storyCards(p).filter((c) => !c.candidate);
  const missed = old.filter((c) => !unique.has(c.key)).length;
  const keys = new Set(p.lines.map((l) => l.key));
  const covered = p.lines.filter(
    (l) => unique.get(l.key)?.lineId === l.lineId && unique.get(l.key)?.memberCount === l.members.length,
  );
  const sources = (lines: typeof p.lines) => new Set(lines.flatMap((l) => l.members.map(sourceKey))).size;
  const change = discovery.filter((c) => c.perspective.quality === 'change');
  const invalid = discovery.filter(({ perspective: v }) =>
    v.quality === 'change'
      ? !v.event?.turn
      : v.examples.length !== 2 ||
        v.examples.some((x) => !x.turn) ||
        v.examples[0].meetingId === v.examples[1].meetingId,
  ).length;
  const linked = [...unique.values()].filter((c) => c.perspective.related.length);
  const missingLink = linked.some((c) =>
    c.perspective.related.some(
      (r) =>
        !keys.has(r.key) ||
        !r.turn ||
        !unique
          .get(r.key)!
          .perspective.related.some(
            (other) =>
              other.key === c.key &&
              other.rel === r.rel &&
              other.turn === r.turn &&
              other.meetingId === r.meetingId,
          ),
    ),
  );
  const fresh = await loadKnowledgeProjection(db, ws, scopeId ?? null);
  const repeated = await readPerspectives(
    db,
    ws,
    fresh,
    { scopeId, lens: 'discovery', limit: fresh.lines.length + 1, offset: 0 },
    now,
  );
  const stable = JSON.stringify(repeated.data.items) === JSON.stringify(discovery);
  const oldKeys = new Set(old.map((l) => l.key));
  const newlySurfaced = discovery.filter((l) => !oldKeys.has(l.key)).length;
  const originalLeads = leads.filter((l) => oldKeys.has(l.key)).length;
  if (
    !stable ||
    missed ||
    invalid ||
    missingLink ||
    covered.length !== p.lines.length ||
    [index, discovery, leads].some((rows) => new Set(rows.map((c) => c.key)).size !== rows.length)
  )
    throw Error();
  return {
    projectionMs: projected - start,
    overhead,
    old: old.length,
    newlySurfaced,
    originalLeads,
    index: index.length,
    discovery: discovery.length,
    overlap: discovery.filter((c) => c.perspective.indexed).length,
    change: change.length,
    recurring: discovery.length - change.length,
    leads: leads.length,
    linked: linked.length,
    lines: p.lines.length,
    covered: covered.length,
    sources: sources(p.lines),
    coveredSources: sources(covered),
    missed,
    invalid,
    stable,
  };
}

async function main() {
  const [file, scope] = process.argv.slice(2);
  const e = parse(readFileSync(file));
  if (!scope || !e.DB_HOST || !e.DB_PORT || !e.DB_NAME || !e.DB_USER || e.DB_PASSWORD === undefined)
    throw Error();
  const client = new Client({
    host: e.DB_HOST,
    port: +e.DB_PORT,
    user: e.DB_USER,
    password: e.DB_PASSWORD,
    database: e.DB_NAME,
    options: '-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=1000',
    connectionTimeoutMillis: 4000,
  });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query(
      `SELECT w.id, w.id=pub.id AS target
  FROM workspaces w JOIN workspaces pub ON w.owner_id=pub.owner_id JOIN mn_scopes s ON s.workspace_id=pub.id
  WHERE s.id=$1 AND s.status='active' AND (w.slug='default' OR w.id=pub.id)
  AND current_setting('transaction_read_only')='on' ORDER BY target DESC`,
      [scope],
    );
    if (rows.length !== 2 || rows.filter((r) => r.target).length !== 1) throw Error();
    for (const row of rows) {
      console.log(JSON.stringify({ target: row.target, ...(await replay(client, row.id)) }));
      if (row.target) console.log(JSON.stringify({ scoped: true, ...(await replay(client, row.id, scope)) }));
    }
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
}
main().catch((e) => {
  console.error('G9 replay failed', /^[A-Z0-9]{5}$/.test(e.code) ? e.code : 'config or data');
  process.exitCode = 1;
});
