// api/scripts/registry-party-backfill.ts
// ADR-006 身份统一 · 阶段 2：content_document_facets(kind='party') 文本 → kernel registry 实体映射（content_party_links）。
// 分流：机构词缀 → entity role='org'（confirmed）；纯人名 → 精确匹配 person entry（confirmed），
//       匹配不上注册新 person candidate；地名/业务概念 = 抽取噪音，仅报告不动表。
// 用法：npx tsx scripts/registry-party-backfill.ts [--apply]   （缺省 dry-run）
import { readFileSync } from 'node:fs';
import pg from 'pg';

const apply = process.argv.includes('--apply');

for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^(DB_\w+)=(.*)$/);
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!;
}

const normalize = (s: string) =>
  s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
/** 字典 key：在 normalize 基础上去空格（「政研通 BP」≡「政研通BP」）；展示名保留原文 */
const keyOf = (s: string) => normalize(s).replace(/\s+/g, '');

// —— 分流规则 ——
const ORG_SUFFIX = /(银行|银联|人行|央行|分行|信用社|证券|保险|基金|信托|政府|国务院|省政府|商务部|财政部|央行|厅$|局$|委员会|办公室|金融办|市场监管局|人社|文旅|统计局|税务局|贝壳|政研通|研究院|研究所|大学|学院)$/;
const ORG_EXACT = new Set([
  '政研通', '政研通 bp', '政研通bp', '银联', '贝壳', '新居住产业基金', '零售信贷部',
  '国务院', '商务部', '央行', '人行江苏', '省政府', '政府', '国企',
  '江苏人社厅', '江苏市场监管局', '江苏文旅厅', '江苏省委金融办', '江苏税务局', '江苏统计局', '江苏财政厅', '苏政办发',
]);
const NOISE_EXACT = new Set([
  // 地名（应属 city facet）
  '北京', '上海', '成都', '江苏省', '沈阳',
  // 业务概念（非当事人）
  '高端信用卡', '保租房', '长租公寓', '养老', '美租',
]);
const isOrg = (v: string) => ORG_EXACT.has(normalize(v).replace(/\s+/g, '')) || ORG_SUFFIX.test(v.trim());
const isNoise = (v: string) => NOISE_EXACT.has(normalize(v).replace(/\s+/g, ''));

const c = new pg.Client({
  host: process.env.DB_HOST ?? '127.0.0.1',
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME ?? 'author',
  user: process.env.DB_USER ?? 'postgres',
});
await c.connect();

const values = (await c.query(
  `SELECT f.workspace_id, f.value, count(*) AS rows, sum(count(*)) OVER (PARTITION BY f.workspace_id, f.value) AS cnt
   FROM content_document_facets f WHERE f.kind='party' GROUP BY f.workspace_id, f.value`,
)).rows as Array<{ workspace_id: string; value: string; rows: number; cnt: number }>;

// person 字典（name_key + alias_key → entry_id）
interface PersonEntry { id: string; workspace_id: string; name: string }
const personRows = (await c.query(
  `SELECT id, workspace_id, name FROM kernel_registry_entries WHERE kind='entity' AND role='person'`,
)).rows as PersonEntry[];
const personDict = new Map<string, PersonEntry>();
for (const p of personRows) personDict.set(`${p.workspace_id}::${keyOf(p.name)}`, p);
const aliasRows = (await c.query(
  `SELECT a.workspace_id, a.entry_id, a.alias FROM kernel_registry_aliases a
   JOIN kernel_registry_entries e ON e.workspace_id=a.workspace_id AND e.id=a.entry_id
   WHERE e.kind='entity' AND e.role='person'`,
)).rows as Array<{ workspace_id: string; entry_id: string; alias: string }>;
for (const a of aliasRows) {
  const k = `${a.workspace_id}::${normalize(a.alias).replace(/\s+/g, '')}`;
  const nk = a.workspace_id + '::' + normalize(a.alias).replace(/\s+/g, '');
  if (!personDict.has(nk)) personDict.set(nk, { id: a.entry_id, workspace_id: a.workspace_id, name: a.alias });
}

// —— 逐值处理 ——
const report: Array<{ value: string; rows: number; action: string; entry?: string }> = [];
const jobs: Array<{ ws: string; asset: string; value: string; entryId: string; state: string; matchedBy: string }> = [];
const newEntries: Array<{ ws: string; name: string; id: string }> = [];

for (const v of values) {
  const key = normalize(v.value);
  if (isNoise(v.value)) { report.push({ value: v.value, rows: Number(v.cnt), action: 'noise（地名/概念，不动）' }); continue; }
  if (isOrg(v.value)) {
    // 用去空格后的名做 name，避免「政研通 BP/BP」因 DB name_key 含空格分裂为两条
    const canonicalOrg = v.value.replace(/\s+/g, '');
    const e = await c.query(
      `INSERT INTO kernel_registry_entries (workspace_id, kind, role, name, external_key, state)
       VALUES ($1, 'entity', 'org', $2, $3, 'confirmed')
       ON CONFLICT (workspace_id, kind, role, COALESCE(axis,''), COALESCE(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), name_key)
       DO UPDATE SET state='confirmed' RETURNING id, (xmax=0) AS inserted`,
      [v.workspace_id, canonicalOrg, `party-text:${key.replace(/\s+/g, '')}`],
    );
    const entryId = (e.rows[0] as { id: string }).id;
    report.push({ value: v.value, rows: Number(v.cnt), action: 'org confirmed', entry: entryId.slice(0, 8) });
    jobs.push({ ws: v.workspace_id, asset: '', value: v.value, entryId, state: 'confirmed', matchedBy: 'auto_org' });
    continue;
  }
  // 人名：精确匹配 name 或 alias
  const hit = personDict.get(`${v.workspace_id}::${key.replace(/\s+/g, '')}`);
  if (hit) {
    report.push({ value: v.value, rows: Number(v.cnt), action: `person 精确匹配（${hit.name}）`, entry: hit.id.slice(0, 8) });
    jobs.push({ ws: v.workspace_id, asset: '', value: v.value, entryId: hit.id, state: 'confirmed', matchedBy: 'exact_name' });
  } else {
    // 注册新 person candidate（写入仅限 --apply；dry-run 只报告）
    let entryId = 'dry-run';
    if (apply) {
      const e = await c.query(
        `INSERT INTO kernel_registry_entries (workspace_id, kind, role, name, external_key, state)
         VALUES ($1, 'entity', 'person', $2, $3, 'candidate')
         ON CONFLICT (workspace_id, kind, role, COALESCE(axis,''), COALESCE(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), name_key)
         DO UPDATE SET external_key=COALESCE(kernel_registry_entries.external_key, EXCLUDED.external_key) RETURNING id, (xmax=0) AS inserted`,
        [v.workspace_id, v.value.trim(), `party-text:${key.replace(/\s+/g, '')}`],
      );
      entryId = (e.rows[0] as { id: string }).id;
      if ((e.rows[0] as { inserted: boolean }).inserted) newEntries.push({ ws: v.workspace_id, name: v.value.trim(), id: entryId });
      jobs.push({ ws: v.workspace_id, asset: '', value: v.value, entryId, state: 'candidate', matchedBy: 'auto_person_new' });
    }
    report.push({ value: v.value, rows: Number(v.cnt), action: 'person 新注册 candidate', entry: entryId.slice(0, 8) });
  }
}

console.log('== 阶段 2 party → registry 映射 ==');
for (const r of report) console.log(`  ${r.value}  (${r.rows} 行) → ${r.action} ${r.entry ?? ''}`);
const noise = report.filter((r) => r.action.startsWith('noise')).length;
const org = report.filter((r) => r.action.includes('org')).length;
const personHit = report.filter((r) => r.action.includes('精确匹配')).length;
const personNew = report.filter((r) => r.action.includes('新注册')).length;
console.log(`\n分流统计: org=${org} person匹配=${personHit} person新注册=${personNew} noise=${noise}`);

if (!apply) {
  console.log('\n[dry-run] 加 --apply 执行（写入 party_links 需逐 asset 展开行）。');
  await c.end();
  process.exit(0);
}

// —— 逐 asset 行展开写入 party_links ——
let links = 0;
for (const j of jobs) {
  const r = await c.query(
    `INSERT INTO content_party_links (workspace_id, asset_id, value, entry_id, state, matched_by)
     SELECT f.workspace_id, f.asset_id, f.value, $2, $3, $4
     FROM content_document_facets f
     WHERE f.workspace_id=$1 AND f.kind='party' AND f.value=$5
     ON CONFLICT (workspace_id, asset_id, value)
       DO UPDATE SET entry_id=EXCLUDED.entry_id, state=EXCLUDED.state, matched_by=EXCLUDED.matched_by`,
    [j.ws, j.entryId, j.state, j.matchedBy, j.value],
  );
  links += r.rowCount ?? 0;
}
const v = await c.query(`SELECT state, matched_by, count(*) FROM content_party_links GROUP BY state, matched_by`);
console.log(`\n== 执行完成 == party_links 行: ${links}`);
console.log('分布:', JSON.stringify(v.rows));
await c.end();
