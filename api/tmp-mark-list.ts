import { readFileSync } from 'node:fs';
import pg from 'pg';
const env = Object.fromEntries(readFileSync('.env','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')).trim(), l.slice(l.indexOf('=')+1).trim()]));
const client = new pg.Client({ host: env.DB_HOST||'127.0.0.1', port: +(env.DB_PORT||5432), database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD });
await client.connect();
const DEF='61307c1b-f493-45d2-803d-1250ad26c14c', WS='35c6d155-da46-4630-a813-2b2f04f4f8a6';
// 工艺件：工程流程记录，非业务内容
const ARTIFACT = `(a.title ~* '(prompt|sha256|checksum|渲染检查|验收记录|留档|回执|交接单|交付清单|manifest|entry[ _]points|SOURCES\\.md|logic relations|figure-spec|Storybook|终检|delivery-check|zyt 命令速查|Product Spec|check-?list|task-?list\\.md|structure 金标准|金标准$|search sanity|Grep Report|波次日志|导入日志|批次报告|readme|复检报告|quartz|sync report|一键归档|checksums)')`;
// 个人/娱乐件：非业务文档
const PERSONAL = `(a.title ~* '(王虹|Kakeya|狼兔|兔兔|奶茶|暑假|行程单|玩法说明|人人都是|Playbook|考题|真题|苏超|免费游|旅游攻略|论文答辩|毕业论文|漫展|游戏|追剧|影评)')`;
for (const [slug, ws] of [['default',DEF],['99wiki',WS]] as const) {
  const rows = (await client.query(`SELECT a.title FROM assets a WHERE a.workspace_id=$1 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.confidentiality='public' AND (a.source_kind='document' OR a.source_kind IS NULL) AND (${ARTIFACT} OR ${PERSONAL}) ORDER BY a.title`, [ws])).rows;
  console.log(`\n===== ${slug} 候选打标 ${rows.length} 条 =====`);
  for (const r of rows) console.log(' -', r.title.slice(0,64));
}
await client.end();
