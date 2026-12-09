// api/scripts/registry-roster-backfill.ts
// ADR-006 身份统一 · 阶段 1：mn_people 花名册挂 kernel registry（entity role='person'）。
// 原则：不搬表、不改 mn schema；同名组按 org 相等 / 别名交集自动合并（mn_merge_people_logged，可审计可撤销），
//       证据不足的同名组只挂 survivor 一条 candidate entry，其余行不挂、留待人工。
// 用法：npx tsx scripts/registry-roster-backfill.ts [--apply]   （缺省 dry-run）
import { readFileSync } from 'node:fs';
import pg from 'pg';

const apply = process.argv.includes('--apply');

// .env 解析（只取 DB_*）
for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^(DB_\w+)=(.*)$/);
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!;
}

const normalize = (s: string) =>
  s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** 转写占位名（说话人N / speakerN 等）不进总名册 */
const isPlaceholderName = (s: string) =>
  /^(说话人|说话⼈|发言人|speaker)\s*[0-9ivx]*$/i.test(normalize(s)) || normalize(s) === '';

const c = new pg.Client({
  host: process.env.DB_HOST ?? '127.0.0.1',
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME ?? 'author',
  user: process.env.DB_USER ?? 'postgres',
});
await c.connect();

interface Person {
  id: string;
  workspace_id: string;
  canonical_name: string;
  aliases: string[];
  org: string | null;
  created_at: Date;
}

const people = (await c.query(
  `SELECT id, workspace_id, canonical_name, aliases, org, created_at FROM mn_people ORDER BY created_at ASC`,
)).rows as Person[];
const placeholderRows = people.filter((p) => isPlaceholderName(p.canonical_name)).length;

// —— 分组：同 workspace + 同规范名 ——
interface Group {
  workspaceId: string;
  key: string;
  members: Person[];
}
const groupMap = new Map<string, Group>();
for (const p of people) {
  if (isPlaceholderName(p.canonical_name)) continue;
  const key = `${p.workspace_id}::${normalize(p.canonical_name)}`;
  let g = groupMap.get(key);
  if (!g) groupMap.set(key, (g = { workspaceId: p.workspace_id, key, members: [] }));
  g.members.push(p);
}

// —— 组内自动合并判定：org 相等（非 NULL）或别名交集非空 ——
const mergePairs: Array<{ target: Person; source: Person; reason: string }> = [];
const unmergedGroups: Group[] = [];
for (const g of groupMap.values()) {
  if (g.members.length === 1) continue;
  // survivor = 最早创建
  const sorted = [...g.members].sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
  const alive = new Set(sorted.map((p) => p.id));
  for (let i = 1; i < sorted.length; i++) {
    const cand = sorted[i]!;
    if (!alive.has(cand.id)) continue;
    // 找已存活集合里第一个可合并目标
    for (const t of sorted.slice(0, i)) {
      if (!alive.has(t.id)) continue;
      const orgEq = t.org !== null && cand.org !== null && t.org === cand.org;
      const aliasIx = cand.aliases.some((a) => t.aliases.some((b) => normalize(b) === normalize(a)));
      if (orgEq || aliasIx) {
        mergePairs.push({ target: t, source: cand, reason: orgEq ? `org=${t.org}` : 'alias 交集' });
        alive.delete(cand.id);
        break;
      }
    }
  }
  if (alive.size > 1) unmergedGroups.push(g);
}

// —— 统计（dry-run 输出）——
const singleCount = [...groupMap.values()].filter((g) => g.members.length === 1).length;
const dupGroupTotal = [...groupMap.values()].filter((g) => g.members.length > 1).length;
const rowsTotal = people.length;
const mergedAway = new Set(mergePairs.map((m) => m.source.id));
const confirmedGroups = singleCount + (dupGroupTotal - unmergedGroups.length);
const candidateRows = unmergedGroups.reduce((n, g) => n + g.members.length, 0);

console.log('== 阶段 1 花名册 → registry 回填 ==');
console.log(`mn_people 总行数        : ${rowsTotal}（跳过转写占位名 ${placeholderRows} 行）`);
console.log(`规范名分组              : ${groupMap.size}（唯一名 ${singleCount}，重名组 ${dupGroupTotal}）`);
console.log(`自动合并对              : ${mergePairs.length}（合并后归一 confirmed 组 ${confirmedGroups}）`);
console.log(`证据不足重名组          : ${unmergedGroups.length} 组 ${candidateRows} 行 → survivor 挂 candidate，其余行不挂`);
console.log(`预计 registry 新增      : ~${groupMap.size} 条 entity role='person'（confirmed ~${confirmedGroups} + candidate ~${unmergedGroups.length}）`);
if (mergePairs.length > 0) {
  console.log('\n自动合并明细（前 10）:');
  for (const m of mergePairs.slice(0, 10)) {
    console.log(`  ${m.source.canonical_name}(${m.source.id.slice(0, 8)}) → ${m.target.canonical_name}(${m.target.id.slice(0, 8)})  [${m.reason}]`);
  }
}

if (!apply) {
  console.log('\n[dry-run] 加 --apply 执行。');
  await c.end();
  process.exit(0);
}

// —— 执行 ——
// 1) 同名组自动合并（可审计）
let merged = 0;
for (const m of mergePairs) {
  // 引用重指到 target 再合并（logged 版含快照与撤销）
  await c.query(`SELECT mn_merge_people_logged($1, $2, 'registry-backfill', $3)`, [
    m.target.id,
    m.source.id,
    `阶段1自动合并: ${m.reason}`,
  ]);
  merged++;
}

// 2) 每组挂一条 registry entry（survivor 承载 external_key）
let insConfirmed = 0;
let insCandidate = 0;
let skipped = 0;
const unmergedSurvivors = new Set(unmergedGroups.map((g) => sortSurvivor(g).id));
for (const g of groupMap.values()) {
  const survivor = sortSurvivor(g);
  const state = unmergedSurvivors.has(survivor.id) ? 'candidate' : 'confirmed';
  const r = await c.query(
    `INSERT INTO kernel_registry_entries (workspace_id, kind, role, name, external_key, state)
     VALUES ($1, 'entity', 'person', $2, $3, $4)
     ON CONFLICT (workspace_id, kind, role, COALESCE(axis,''), COALESCE(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), name_key)
       DO UPDATE SET external_key = EXCLUDED.external_key, state = EXCLUDED.state
     RETURNING id, (xmax = 0) AS inserted`,
    [survivor.workspace_id, survivor.canonical_name, `mn_people:${survivor.id}`, state],
  );
  const row = r.rows[0] as { id: string; inserted: boolean };
  if (row.inserted) state === 'confirmed' ? insConfirmed++ : insCandidate++;
  else skipped++;

  // 3) 别名搬运：mn aliases + 被合并行的 canonical 名
  const aliasSource = g.members
    .filter((p) => p.id === survivor.id || mergedAway.has(p.id))
    .flatMap((p) => [p.canonical_name, ...p.aliases]);
  const seen = new Set([normalize(survivor.canonical_name)]);
  for (const a of aliasSource) {
    const k = normalize(a);
    if (!k || k === '' || seen.has(k)) continue;
    seen.add(k);
    await c.query(
      `INSERT INTO kernel_registry_aliases (workspace_id, entry_id, alias) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, entry_id, alias_key) DO NOTHING`,
      [survivor.workspace_id, row.id, a],
    );
  }
}
function sortSurvivor(g: Group): Person {
  const aliveIds = new Set(
    g.members.map((p) => p.id).filter((id) => !mergedAway.has(id)),
  );
  const alive = g.members.filter((p) => aliveIds.has(p.id));
  return alive.sort((a, b) => a.created_at.getTime() - b.created_at.getTime())[0]!;
}

// 4) 验证
const v = await c.query(
  `SELECT state, count(*) FROM kernel_registry_entries WHERE kind='entity' AND role='person' GROUP BY state`,
);
console.log(`\n== 执行完成 ==`);
console.log(`自动合并: ${merged} 次；entry 插入 confirmed=${insConfirmed} candidate=${insCandidate} 复用更新=${skipped}`);
console.log('registry person 分布:', JSON.stringify(v.rows));
await c.end();
