// selftest.ts — 虚构数据自检：解析/证据定位/分块覆盖/结构校验 + 临时 schema 并发/重复/CAS/租约
// 不读任何真实会议内容；临时表用完即 DROP。
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import {
  buildSystemPrompt, chunkLines, locateEvidence, numberedBlock, parseModelJson,
  splitLines, validateResultShape,
} from './lib.js';

const API_ROOT = '/Users/scubiry/worker/content-pipeline/api';
const apiReq = createRequire(`${API_ROOT}/package.json`);
const { Pool } = apiReq('pg') as typeof import('pg');

let failed = 0;
function check(name: string, cond: boolean) {
  if (!cond) { failed++; console.log(`FAIL ${name}`); } else { console.log(`ok   ${name}`); }
}

// ---------- 虚构会议（纯合成，非任何真实内容） ----------
const FAKE = [
  '测试者甲：大家好，今天讨论食堂菜单改版。',   // 1
  '',                                        // 2
  '测试者乙：我认为应该增加素食窗口。',         // 3
  '测试者甲：我不同意，成本会上升。',           // 4
  '测试者丙：我之前反对改版，但看到预算表后支持试点。', // 5
  '主持人：好，议题一通过。议题二是停车费。',     // 6
  '测试者乙：停车费我觉得维持现状即可。',        // 7
].join('\n');
const lines = splitLines(FAKE);

// 1) 行号与编号块
const block = numberedBlock(lines, 1);
check('numbered.count', lines.length === 7);
check('numbered.fmt', block.split('\n')[0].endsWith('|测试者甲：大家好，今天讨论食堂菜单改版。'));

// 2) 分块覆盖：所有行恰好一次、行号连续
const segs = chunkLines(lines, 30);
const covered = segs.flatMap(s => s.lines.map((_, i) => s.start + i));
check('chunk.coverage', covered.length === 7 && covered.every((v, i) => v === i + 1));
check('chunk.segcount', segs.length >= 2 && segs.length <= 7);
// 大文本分块仍全覆盖
const bigLines = Array.from({ length: 500 }, (_, i) => `行${i + 1}：合成内容${'x'.repeat(40)}`);
const bigSegs = chunkLines(bigLines, 2000);
const bigCovered = bigSegs.flatMap(s => s.lines.map((_, i) => s.start + i));
check('chunk.big.coverage', bigCovered.length === 500 && bigCovered.every((v, i) => v === i + 1));

// 3) 结果结构校验
const valid = {
  schema: 1,
  coverage: { lineCount: 7, segments: 2, complete: true },
  dimensions: {
    participants: { status: 'ok', reason: 'x' }, topics: { status: 'mapping', reason: 'x' },
    tensions: { status: 'repairable', reason: 'x' }, beliefs: { status: 'source_insufficient', reason: 'x' },
  },
  proposals: {
    participants: [{ displayName: '测试者乙', role: '成员', evidence: [{ line: 3, quote: '增加素食窗口' }] }],
    topics: [{ title: '食堂菜单改版', summary: 's', evidence: [{ line: 6, quote: '议题一通过' }] }],
    tensions: [{
      topic: '素食窗口',
      sideA: { who: '测试者乙', position: '增加', reported: false, evidence: [{ line: 3, quote: '应该增加素食窗口' }] },
      sideB: { who: '测试者甲', position: '成本上升', reported: false, evidence: [{ line: 4, quote: '成本会上升' }] },
    }],
    beliefs: [{
      who: '测试者丙', before: '反对改版', trigger: '预算表', after: '支持试点',
      beforeEvidence: [{ line: 5, quote: '我之前反对改版' }],
      triggerEvidence: [{ line: 5, quote: '看到预算表后' }],
      afterEvidence: [{ line: 5, quote: '支持试点' }],
    }],
  },
  issues: [{ dimension: 'topics', kind: 'missing', reason: 'r', evidence: [] }],
};
check('shape.valid', validateResultShape(JSON.parse(JSON.stringify(valid))).length === 0);
const broken = JSON.parse(JSON.stringify(valid));
broken.schema = 2;
broken.dimensions.tensions.status = 'nope';
broken.proposals.participants[0].evidence = [];
broken.proposals.tensions[0].sideA.reported = 'yes';
broken.issues[0].dimension = 'x';
const errs = validateResultShape(broken);
check('shape.invalid.detected', errs.length >= 5);

// 4) 证据定位：正确行 / 错行唯一重定位 / 编造 / 歧义 / 双方同引文
const ev1 = locateEvidence(JSON.parse(JSON.stringify(valid)), lines);
check('ev.correct-line', ev1.ok && ev1.relocated === 0);
const ev2doc = JSON.parse(JSON.stringify(valid));
ev2doc.proposals.participants[0].evidence[0].line = 6; // quote 在第 3 行，唯一 → 重定位
const ev2 = locateEvidence(ev2doc, lines);
check('ev.relocate-unique', ev2.ok && ev2.relocated === 1
  && ev2.result.proposals.participants[0].evidence[0].line === 3);
const ev3doc = JSON.parse(JSON.stringify(valid));
ev3doc.proposals.topics[0].evidence[0].quote = '这句原文里不存在'; // 编造
check('ev.fabricated-rejected', !locateEvidence(ev3doc, lines).ok);
const ev4doc = JSON.parse(JSON.stringify(valid));
// 编造的行号 + 歧义引文（'测试者乙' 出现在第 3、7 两行，但报的行号 1 不含它）
ev4doc.proposals.participants[0].evidence = [{ line: 1, quote: '测试者乙' }];
const ev4 = locateEvidence(ev4doc, lines);
check('ev.ambiguous-rejected', !ev4.ok && ev4.problems.some(p => p.includes('ambiguous')));
const ev5doc = JSON.parse(JSON.stringify(valid));
ev5doc.proposals.tensions[0].sideB.evidence = [{ line: 3, quote: '应该增加素食窗口' }]; // 与 sideA 同引
check('ev.same-quote-two-sides', !locateEvidence(ev5doc, lines).ok);

// 5) 模型输出解析
check('json.plain', parseModelJson('{"a":1}')?.a === 1);
check('json.fenced', parseModelJson('```json\n{"a":2}\n```')?.a === 2);
check('json.garbage', parseModelJson('not json at all') === null);
check('json.prefixed', parseModelJson('好的，结果如下：{"a":3}')?.a === 3);

// 6) prompt 构建含合同
check('prompt.contract', buildSystemPrompt('full', 7).includes('"schema": 1') && buildSystemPrompt('merge', 7).includes('禁止新增引文'));

// 7) PG sha256 表达式与本地 crypto 一致（hash 口径核验，无真实内容）
{
  const dbEnv: Record<string, string> = {};
  for (const line of (await import('node:fs')).readFileSync('/Users/scubiry/worker/worker.env', 'utf-8').split('\n')) {
    const m = line.match(/^([A-Z_0-9]+)=(.*)$/); if (m) dbEnv[m[1]] = m[2].trim();
  }
  const pool = new Pool({
    host: dbEnv.DB_HOST, port: Number(dbEnv.DB_PORT), database: dbEnv.DB_NAME,
    user: dbEnv.DB_USER, password: dbEnv.DB_PASSWORD, max: 2,
  });
  const probe = '自检探针-selftest-probe-001';
  const r = await pool.query(`SELECT encode(sha256(convert_to($1,'UTF8')),'hex') AS h`, [probe]);
  const local = createHash('sha256').update(probe, 'utf8').digest('hex');
  check('pg.sha256.match', r.rows[0].h === local);

  // ---------- 临时 schema 并发/重复/CAS/租约/次数耗尽（协议与主 runner 同构） ----------
  const S = 'mn_qa_selftest';
  const T = `${S}.reviews`;
  await pool.query(`DROP SCHEMA IF EXISTS ${S} CASCADE`);
  await pool.query(`CREATE SCHEMA ${S}`);
  await pool.query(`CREATE TABLE ${T} (
    batch_id text, workspace_id uuid, meeting_id uuid, pass text,
    source_hash text, analysis_hash text, input_hash text, input jsonb,
    state text default 'queued', lease_owner text, lease_until timestamptz,
    attempts integer, result jsonb, usage jsonb, error_code text, updated_at timestamptz,
    primary key (batch_id, meeting_id, pass, input_hash))`);
  const mk = async (id: string) => pool.query(
    `INSERT INTO ${T} (batch_id, meeting_id, pass, input_hash) VALUES
     ('t', gen_random_uuid(), 'before', $1)`, [id]);

  await mk('a'); await mk('b'); await mk('c');

  // claim（容量 1，锁定文本独立于真实批次）
  async function claimTest(owner: string, capacity: number): Promise<any> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const lock = await c.query(`SELECT pg_try_advisory_xact_lock(hashtextextended('selftest-quality-cap',0)) AS got`);
      if (!lock.rows[0].got) { await c.query('ROLLBACK'); return { kind: 'locked' }; }
      const leases = await c.query(`SELECT count(*)::int AS n FROM ${T} WHERE state='running' AND lease_until > now()`);
      if (capacity - leases.rows[0].n <= 0) { await c.query('ROLLBACK'); return { kind: 'capacity' }; }
      const q = await c.query(
        `WITH cand AS (
           SELECT batch_id, meeting_id, pass, input_hash FROM ${T}
           WHERE COALESCE(attempts,0) < 3 AND (state='queued' OR (state='running' AND lease_until < now()))
           ORDER BY meeting_id ASC FOR UPDATE SKIP LOCKED LIMIT 1
         )
         UPDATE ${T} r SET state='running', lease_owner=$1,
           lease_until=now()+make_interval(secs=>600), attempts=COALESCE(r.attempts,0)+1, updated_at=now()
         FROM cand WHERE r.batch_id=cand.batch_id AND r.meeting_id=cand.meeting_id
           AND r.pass=cand.pass AND r.input_hash=cand.input_hash
         RETURNING r.meeting_id, r.input_hash, r.attempts`, [owner]);
      await c.query('COMMIT');
      return { kind: 'row', row: q.rows[0] };
    } finally { c.release(); }
  }
  const r1 = await claimTest('w1', 1);
  const r2 = await claimTest('w2', 1);
  check('db.claim.first', r1.kind === 'row');
  check('db.claim.capacity-second-blocked', r2.kind === 'capacity');

  // 重复保护：容量 2 时第二个 worker 领到不同行
  const r3 = await claimTest('w2', 2);
  check('db.claim.distinct-rows', r3.kind === 'row'
    && r3.row.meeting_id !== r1.row.meeting_id);

  // CAS：错误 owner 写不进；正确 owner 成功
  const casWrong = await pool.query(
    `UPDATE ${T} SET state='done', result='{}'::jsonb
     WHERE meeting_id=$1 AND input_hash=$2 AND state='running' AND lease_owner='w-other'`,
    [r1.row.meeting_id, r1.row.input_hash]);
  check('db.cas.wrong-owner-blocked', casWrong.rowCount === 0);
  const casRight = await pool.query(
    `UPDATE ${T} SET state='done', result='{"schema":1}'::jsonb, usage='{}'::jsonb
     WHERE meeting_id=$1 AND input_hash=$2 AND state='running' AND lease_owner='w1'`,
    [r1.row.meeting_id, r1.row.input_hash]);
  check('db.cas.right-owner', casRight.rowCount === 1);

  // 过期租约恢复 + 次数耗尽收敛
  await pool.query(
    `UPDATE ${T} SET state='queued', attempts=3 WHERE meeting_id=$1 AND input_hash=$2`,
    [r3.row.meeting_id, r3.row.input_hash]);
  const r4 = await claimTest('w1', 2);
  check('db.claim.exhausted-not-claimed', r4.kind === 'capacity' || (r4.kind === 'row' && r4.row.meeting_id !== r3.row.meeting_id));
  await pool.query(`UPDATE ${T} SET state='running', lease_until=now()-interval '1 s', attempts=1 WHERE input_hash='c'`);
  const r5 = await claimTest('w1', 2);
  check('db.claim.expired-lease-recovered', r5.kind === 'row');

  await pool.query(`DROP SCHEMA ${S} CASCADE`);
  await pool.end();
}

console.log(failed === 0 ? 'SELFTEST PASS' : `SELFTEST FAILED (${failed})`);
process.exit(failed === 0 ? 0 : 1);
