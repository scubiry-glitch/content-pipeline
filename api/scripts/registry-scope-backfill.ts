// api/scripts/registry-scope-backfill.ts
// ADR-006 身份统一 · 阶段 3：mn_scopes（project/client/topic 聚合容器）→ kernel registry kind='scope'。
// 同 workspace + 同规范名 + 同 kind 的多条 scope（如重复注册的「装修贷款」）→ survivor 挂 candidate，其余不挂，留人工合并。
// 用法：npx tsx scripts/registry-scope-backfill.ts [--apply]
import { readFileSync } from 'node:fs';
import pg from 'pg';

const apply = process.argv.includes('--apply');

for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^(DB_\w+)=(.*)$/);
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!;
}

const normalize = (s: string) =>
  s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

const c = new pg.Client({
  host: process.env.DB_HOST ?? '127.0.0.1',
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME ?? 'author',
  user: process.env.DB_USER ?? 'postgres',
});
await c.connect();

interface Scope {
  id: string;
  workspace_id: string;
  kind: string; // project | client | topic
  slug: string;
  name: string;
  status: string;
  created_at: Date;
}

const scopes = (await c.query(
  `SELECT id, workspace_id, kind, slug, name, status, created_at FROM mn_scopes ORDER BY created_at ASC`,
)).rows as Scope[];

// —— 分组：同 workspace + 同 kind + 同规范名 ——
const groups = new Map<string, Scope[]>();
for (const s of scopes) {
  const k = `${s.workspace_id}::${s.kind}::${normalize(s.name)}`;
  (groups.get(k) ?? groups.set(k, []).get(k)!).push(s);
}

const dupGroups = [...groups.values()].filter((g) => g.length > 1);
const dupRows = dupGroups.reduce((n, g) => n + g.length, 0);
const survivorOf = (g: Scope[]) => [...g].sort((a, b) => a.created_at.getTime() - b.created_at.getTime())[0]!;
const dupSurvivors = new Set(dupGroups.map((g) => survivorOf(g).id));

console.log('== 阶段 3 mn_scopes → registry 回填 ==');
console.log(`mn_scopes 总数: ${scopes.length}（project ${scopes.filter(s=>s.kind==='project').length} / client ${scopes.filter(s=>s.kind==='client').length} / topic ${scopes.filter(s=>s.kind==='topic').length}）`);
console.log(`重名组: ${dupGroups.length} 组 ${dupRows} 行 → survivor 挂 candidate`);
if (dupGroups.length > 0) {
  for (const g of dupGroups) console.log(`  重名: ${g.map((s) => `${s.name}(${s.slug},${s.id.slice(0, 8)})`).join(' / ')}`);
}
console.log(`预计 registry 新增: ~${groups.size} 条 kind='scope'（confirmed ~${groups.size - dupGroups.length} + candidate ~${dupGroups.length}）`);

if (!apply) {
  console.log('\n[dry-run] 加 --apply 执行。');
  await c.end();
  process.exit(0);
}

let ins = 0;
for (const g of groups.values()) {
  const survivor = survivorOf(g);
  const state = dupSurvivors.has(survivor.id) ? 'candidate' : 'confirmed';
  const r = await c.query(
    `INSERT INTO kernel_registry_entries (workspace_id, kind, role, name, external_key, state)
     VALUES ($1, 'scope', $2, $3, $4, $5)
     ON CONFLICT (workspace_id, kind, role, COALESCE(axis,''), COALESCE(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), name_key)
       DO UPDATE SET external_key = EXCLUDED.external_key, state = EXCLUDED.state
     RETURNING id, (xmax = 0) AS inserted`,
    [survivor.workspace_id, survivor.kind, survivor.name, `mn_scope:${survivor.id}`, state],
  );
  if ((r.rows[0] as { inserted: boolean }).inserted) ins++;
  // slug 顺手作别名（精确 key 检索用）
  if (survivor.slug) {
    await c.query(
      `INSERT INTO kernel_registry_aliases (workspace_id, entry_id, alias) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, entry_id, alias_key) DO NOTHING`,
      [survivor.workspace_id, (r.rows[0] as { id: string }).id, survivor.slug],
    );
  }
}

const v = await c.query(`SELECT role, state, count(*) FROM kernel_registry_entries WHERE kind='scope' GROUP BY role, state`);
console.log(`\n== 执行完成 == 新增 ${ins} 条 scope entry`);
console.log('registry scope 分布:', JSON.stringify(v.rows));
await c.end();
