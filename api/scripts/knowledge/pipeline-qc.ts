// ADR-006 P5.4 · 手动运行 7 维 pipelineQC（逐个工作区，写 content_qc_daily；同一天重复运行覆盖当天结果）
//   npx tsx scripts/knowledge/pipeline-qc.ts
import 'dotenv/config';
import { query } from '../../src/db/connection.js';
import { runPipelineQcAll } from '../../src/modules/content-library/qc/runner.js';

runPipelineQcAll({ query } as any)
  .then((rows) => {
    for (const r of rows) console.log(`${r.workspaceId}  overall=${r.overall ?? '-'}  ${r.status}${r.error ? `  ${r.error}` : ''}`);
    process.exit(0);
  })
  .catch((e) => { console.error(e); process.exit(1); });
