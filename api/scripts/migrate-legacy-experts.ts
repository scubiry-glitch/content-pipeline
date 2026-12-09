/**
 * 一次性迁移：旧专家表 → expert_profiles（ADR-007 G2.4a）
 *
 * 用法（在 api/ 下）：
 *   npx tsx scripts/migrate-legacy-experts.ts            # dry-run：只打印会插入什么
 *   npx tsx scripts/migrate-legacy-experts.ts --apply    # 真写。幂等：expert_id 已存在则跳过
 *
 * 迁的是两张表：`experts`（旧 CRUD 页录入）和 `expert_library`（蓝军评审员名单）。
 * 旧表不动，不删数据；确认新版能读到后是否 DROP 由人决定。
 */
import { query, ensureDbPoolConnected, closePool } from '../src/db/connection.js';
import { legacyRowToProfile, insertLegacyProfile, type LegacyExpertRow } from '../src/modules/expert-library/index.js';

const apply = process.argv.includes('--apply');

async function main(): Promise<void> {
  await ensureDbPoolConnected();

  const sources: Array<{ table: LegacyExpertRow['table']; sql: string }> = [
    {
      table: 'experts',
      sql: `SELECT 'experts' AS table, angle AS role, id, name, title, company, domain, bio, status
            FROM experts ORDER BY created_at`,
    },
    {
      table: 'expert_library',
      sql: `SELECT 'expert_library' AS table, role, id, name, title, domains, bio, system_prompt, expertise_level,
                   CASE WHEN is_active THEN 'active' ELSE 'inactive' END AS status
            FROM expert_library ORDER BY expertise_level DESC, name`,
    },
  ];

  let inserted = 0;
  let skipped = 0;
  for (const src of sources) {
    let rows: any[];
    try {
      rows = (await query(src.sql)).rows;
    } catch (err: any) {
      console.log(`\n[${src.table}] 读不到（${err.message.split('\n')[0]}）— 跳过`);
      continue;
    }
    console.log(`\n[${src.table}] ${rows.length} 行`);
    for (const row of rows) {
      const profile = legacyRowToProfile(row as LegacyExpertRow);
      const dm = profile.display_metadata;
      const line = `  ${profile.expert_id.padEnd(40)} ${profile.name}  role=${String(dm.role)}  domain={${profile.domain.join(',')}}`;
      if (!apply) {
        console.log(`${line}  (dry-run)`);
        continue;
      }
      const r = await insertLegacyProfile({ query }, profile);
      if (r === 'inserted') inserted++;
      else skipped++;
      console.log(`${line}  → ${r}`);
    }
  }

  console.log(apply ? `\n完成：插入 ${inserted}，跳过 ${skipped}。再跑一次应全部为 skipped。` : '\n(dry-run，未写库。加 --apply 执行)');

  // 自检：新版按角色能读到
  const check = await query(
    `SELECT display_metadata->>'role' AS role, COUNT(*)::int AS n FROM expert_profiles
     WHERE display_metadata->>'source' = 'legacy' GROUP BY 1 ORDER BY 1`,
  );
  console.log('expert_profiles 里带角色的旧专家：', check.rows.map((r: any) => `${r.role}=${r.n}`).join('  ') || '无');
}

main()
  .catch((err) => {
    console.error('迁移失败：', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
