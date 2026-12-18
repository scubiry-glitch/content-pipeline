// Same-snapshot comparison. Only aggregate counts leave the transaction.
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { loadKnowledgeProjection } from '../../src/modules/content-library/views/projection.js';
import { readFocus } from '../../src/modules/content-library/views/storylineFocus.js';
import { storyCards } from '../../src/modules/content-library/views/storylineDetail.js';
import { storylinePage } from '../../src/modules/content-library/views/storylinePage.js';
import { sourceKey } from '../../src/modules/content-library/storylines/aggregation.js';

async function replay(client: Client, ws: string) {
  let next = Promise.resolve();
  function database(baseline = false) {
    return {
      query(sql: string, params?: unknown[]) {
        const task = next.then(() => client.query(sql, params));
        next = task.then(
          () => {},
          () => {},
        );
        return task.then((result) => {
          // Disable only the implicit defaults in memory to recover the pre-G8 index.
          if (baseline && sql.includes('AS automation') && sql.includes('AS has_policy')) {
            return { ...result, rows: result.rows.map((r) => ({ ...r, installed: false })) };
          }
          return result;
        });
      },
    };
  }
  const db = database();
  const start = Date.now();
  const before = await loadKnowledgeProjection(database(true), ws, null);
  const oldMs = Date.now() - start;
  const p = await loadKnowledgeProjection(db, ws, null);
  const newMs = Date.now() - start - oldMs;
  const map = new Map(p.lines.map((l) => [l.key, l]));
  const lost = before.lines.filter((l) => !map.has(l.key));
  const auto = p.lines.filter((l) => l.key.startsWith('auto:'));
  const total = (items: typeof p.lines) => items.reduce((n, l) => n + l.members.length, 0);
  const again = await loadKnowledgeProjection(db, ws, null);
  const fingerprint = (projection: typeof p) =>
    JSON.stringify(
      projection.lines.map((l) => [l.key, l.lineId, l.label, l.members.map(sourceKey), l.decisionLinks]),
    );
  const stable = fingerprint(p) === fingerprint(again);
  let blocked = 0,
    projectConflicts = 0;
  const missing = before.lines.reduce((n, l) => {
    const seen = new Set(map.get(l.key)?.members.map(sourceKey));
    const absent = l.members.filter((m) => !seen.has(sourceKey(m)));
    for (const m of absent) {
      const node = p.nodeByKey.get(sourceKey(m));
      if (node?.reviewReason === 'project-conflict') projectConflicts++;
      if (node && p.issueHints.get((node.signalType ?? 'question') + ':' + node.id)?.blocked) blocked++;
    }
    return n + absent.length;
  }, 0);
  const mp = await loadKnowledgeProjection(db, ws, null, undefined, true);
  const focus = (await readFocus(db, ws, mp)).data;
  const ids = new Set(p.lines.map((l) => l.lineId));
  const autoKeys = new Set(auto.map((l) => l.key));
  const formal = new Set(
    p.lines.filter((l) => !autoKeys.has(l.key)).flatMap((l) => l.members.map(sourceKey)),
  );
  const overlap = auto.flatMap((l) => l.members.map(sourceKey)).filter((k) => formal.has(k)).length;
  const changed = p.lines.filter((l) => !autoKeys.has(l.key) && l.decisionLinks?.length).length;
  const catalog = storylinePage(storyCards(p), { limit: 30, offset: 0, catalog: 'main' }).total;
  return {
    oldMs,
    newMs,
    stable,
    blocked,
    projectConflicts,
    catalog,
    oldLines: before.lines.length,
    oldMemberships: total(before.lines),
    lost: lost.length,
    missing,
    lines: p.lines.length,
    auto: auto.length,
    autoMembers: total(auto),
    overlap,
    formalDecisionChains: changed,
    focus: focus.total,
    primary: focus.items.filter((l) => l.primary).length,
    linked: focus.items.filter((l) => ids.has(l.id)).length,
    reportOnly: focus.items.filter((l) => l.id.startsWith('fact-')).length,
    other: focus.items.filter((l) => !ids.has(l.id) && !l.id.startsWith('fact-')).length,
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
    for (const row of rows)
      console.log(JSON.stringify({ target: row.target, ...(await replay(client, row.id)) }));
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
}
main().catch((e) => {
  console.error('G8 replay failed', /^[A-Z0-9]{5}$/.test(e.code) ? e.code : 'config or data');
  process.exitCode = 1;
});
