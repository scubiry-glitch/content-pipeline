/**
 * eval-person-roster.ts — 花名册识别效果评估（只读）
 *
 *   A. 真实标签回放：mn_meeting_participants 里的具名标签，逐场用「旧解析(精确)」与「新解析(分层)」解析，对比命中率
 *   B. 留一别名：把某人一个已知别名藏起来，再解析该别名 → 召回 / 误绑
 *   C. 自删误绑：把某人整个从花名册删掉，再解析其标准名 → 不应自动绑到别人（命中的要么是真重复，要么是误绑）
 *   D. 花名册卫生：同名重复簇、NFKC 变体、垃圾别名、未分类占位、高置信重复对 / 候选对
 *
 * 用法：npx tsx src/scripts/eval-person-roster.ts [--out report.json] [--label before|after]
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { query } from '../db/connection.js';
import { createPipelineDBAdapter } from '../modules/meeting-notes/adapters/pipeline.js';
import { PersonRoster } from '../modules/meeting-notes/runs/personRoster.js';
import { buildMatchIndex, matchPerson, type MatcherMember } from '../modules/meeting-notes/runs/personMatcher.js';
import { matchKey, normalizeName, cleanAlias, isJunkAlias, parseNameExpression } from '../modules/meeting-notes/parse/nameNormalize.js';
import { legacyNormalizeName } from '../modules/meeting-notes/parse/participantExtractor.js';
import { findDuplicatePairs } from '../modules/meeting-notes/review/peopleDedupe.js';
import { loadDedupePeople, loadNotSame } from '../modules/meeting-notes/review/peopleMergeService.js';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };

interface Row { id: string; canonical_name: string; aliases: string[]; person_kind: string | null; workspace_id: string; is_person: string | null }

function oldIndex(rows: Row[]) {
  // 旧 PersonRoster：legacy 归一后的 canonical / alias 精确，先到先得
  const m = new Map<string, string>();
  for (const r of rows) {
    const c = legacyNormalizeName(r.canonical_name);
    if (c && !m.has(c)) m.set(c, r.id);
  }
  for (const r of rows) for (const a of r.aliases ?? []) {
    const k = legacyNormalizeName(a);
    if (k && !m.has(k)) m.set(k, r.id);
  }
  return m;
}

(async () => {
  const label = arg('--label') ?? 'run';
  const db = createPipelineDBAdapter(query);
  const people: Row[] = (await query(
    `SELECT id::text, canonical_name, aliases, metadata->>'person_kind' AS person_kind, workspace_id::text, metadata->>'is_person' AS is_person FROM mn_people`,
  )).rows as any;
  const live = people.filter((p) => p.is_person !== 'false');
  const byWs = new Map<string, Row[]>();
  for (const p of live) (byWs.get(p.workspace_id) ?? byWs.set(p.workspace_id, []).get(p.workspace_id)!).push(p);

  // ---------- A. 真实标签回放 ----------
  const labels = (await query(
    `SELECT mp.meeting_id, mp.raw_label, a.workspace_id::text AS ws
       FROM mn_meeting_participants mp JOIN assets a ON a.id::text = mp.meeting_id
      WHERE mp.label_kind <> 'generic_asr'`,
  )).rows as any[];
  const oldIdx = new Map<string, Map<string, string>>();
  for (const [ws, rows] of byWs) oldIdx.set(ws, oldIndex(rows));
  const rosterCache = new Map<string, PersonRoster>();
  const A = { total: labels.length, old: 0, new: 0, newByTier: {} as Record<string, number>, unresolvedTiers: {} as Record<string, number>, gained: [] as string[], lost: [] as string[], changed: [] as string[] };
  for (const l of labels) {
    const oldHit = oldIdx.get(l.ws)?.get(legacyNormalizeName(l.raw_label)) ?? null;
    let roster = rosterCache.get(l.meeting_id);
    if (!roster) { roster = await PersonRoster.build({ db } as any, l.meeting_id); rosterCache.set(l.meeting_id, roster); }
    const r = roster.match(l.raw_label);
    if (oldHit) A.old++;
    if (r.personId) { A.new++; A.newByTier[r.tier] = (A.newByTier[r.tier] ?? 0) + 1; }
    else A.unresolvedTiers[r.tier] = (A.unresolvedTiers[r.tier] ?? 0) + 1;
    const name = (id: string | null) => id ? live.find((p) => p.id === id)?.canonical_name ?? id : '∅';
    if (!oldHit && r.personId) A.gained.push(`${l.raw_label} → ${name(r.personId)} [${r.tier}]`);
    if (oldHit && !r.personId) A.lost.push(`${l.raw_label} (旧→${name(oldHit)}) 新:${r.tier}`);
    if (oldHit && r.personId && oldHit !== r.personId) A.changed.push(`${l.raw_label}: 旧→${name(oldHit)} 新→${name(r.personId)} [${r.tier}]`);
  }

  // 参会关系：同场出现过的人
  const coRows = (await query(
    `SELECT person_id::text AS p, meeting_id::text AS m FROM (
            SELECT person_id, meeting_id::text AS meeting_id FROM mn_commitments
      UNION SELECT person_id, meeting_id::text FROM mn_speech_quality
      UNION SELECT person_id, meeting_id::text FROM mn_role_trajectory_points
      UNION SELECT person_id, meeting_id::text FROM mn_focus_map
      UNION SELECT proposer_person_id, meeting_id::text FROM mn_decisions) t WHERE person_id IS NOT NULL`,
  )).rows as any[];
  const meetingsOf = new Map<string, Set<string>>();
  const peopleIn = new Map<string, Set<string>>();
  for (const r of coRows) {
    (meetingsOf.get(r.p) ?? meetingsOf.set(r.p, new Set()).get(r.p)!).add(r.m);
    (peopleIn.get(r.m) ?? peopleIn.set(r.m, new Set()).get(r.m)!).add(r.p);
  }
  const coAttendees = (pid: string) => {
    const s = new Set<string>([pid]);
    for (const m of meetingsOf.get(pid) ?? []) for (const x of peopleIn.get(m) ?? []) s.add(x);
    return s;
  };

  const toMember = (r: Row): MatcherMember => ({ id: r.id, canonicalName: r.canonical_name, aliases: r.aliases ?? [], personKind: r.person_kind });

  // ---------- B. 留一别名 ----------
  const B = { trials: 0, oldCorrect: 0, noAtt: { correct: 0, wrong: 0, miss: 0, candidateHit: 0 }, att: { correct: 0, wrong: 0, miss: 0, candidateHit: 0 }, wrongSamples: [] as string[], missSamples: [] as string[] };
  for (const [, rows] of byWs) {
    for (const p of rows) {
      if (p.person_kind !== 'person') continue;
      const canonKey = matchKey(p.canonical_name);
      const aliases = [...new Set((p.aliases ?? []).map(cleanAlias).filter((a): a is string => !!a && matchKey(a) !== canonKey))];
      for (const alias of aliases) {
        // 该别名也是别人的名字/别名 → 本来就有歧义，跳过
        if (rows.some((o) => o.id !== p.id && [o.canonical_name, ...(o.aliases ?? [])].some((n) => matchKey(n) === matchKey(alias)))) continue;
        B.trials++;
        const stripped = rows.map((r) => r.id === p.id ? { ...toMember(r), aliases: (r.aliases ?? []).filter((a) => matchKey(cleanAlias(a) ?? a) !== matchKey(alias)) } : toMember(r));
        const old = oldIndex(stripped.map((m) => ({ id: m.id, canonical_name: m.canonicalName, aliases: m.aliases } as any))).get(legacyNormalizeName(alias));
        if (old === p.id) B.oldCorrect++;
        const idx = buildMatchIndex(stripped);
        for (const [mode, ctx] of [['noAtt', {}], ['att', { attendeeIds: coAttendees(p.id) }]] as const) {
          const r = matchPerson(idx, alias, ctx as any);
          const bucket = (B as any)[mode];
          if (r.personId === p.id) bucket.correct++;
          else if (r.personId) {
            bucket.wrong++;
            if (mode === 'att' && B.wrongSamples.length < 40) B.wrongSamples.push(`${alias}（应为 ${p.canonical_name}）→ ${live.find((x) => x.id === r.personId)?.canonical_name} [${r.tier}]`);
          } else {
            bucket.miss++;
            if (r.candidates.some((c) => c.id === p.id)) bucket.candidateHit++;
            if (mode === 'att' && B.missSamples.length < 40) B.missSamples.push(`${alias}（应为 ${p.canonical_name}）→ ${r.tier} 候选[${r.candidates.map((c) => c.name).join('、')}]`);
          }
        }
      }
    }
  }

  // ---------- C. 自删误绑 ----------
  const C = { trials: 0, autoBound: 0, byTier: {} as Record<string, number>, samples: [] as string[] };
  for (const [, rows] of byWs) {
    for (const p of rows) {
      if (p.person_kind !== 'person' || parseNameExpression(p.canonical_name).kind !== 'single') continue;
      C.trials++;
      const idx = buildMatchIndex(rows.filter((r) => r.id !== p.id).map(toMember));
      const r = matchPerson(idx, p.canonical_name, { attendeeIds: coAttendees(p.id) });
      if (r.personId) {
        C.autoBound++;
        C.byTier[r.tier] = (C.byTier[r.tier] ?? 0) + 1;
        C.samples.push(`${p.canonical_name} → ${live.find((x) => x.id === r.personId)?.canonical_name} [${r.tier}]`);
      }
    }
  }

  // ---------- D. 卫生 ----------
  const sameNameClusters = (await query(
    `SELECT count(*)::int n FROM (SELECT workspace_id, canonical_name FROM mn_people GROUP BY 1, 2 HAVING count(*) > 1) t`,
  )).rows[0].n;
  const keyClusters = new Map<string, number>();
  for (const p of live) {
    if (!['person', null, 'unclear'].includes(p.person_kind as any)) continue;
    if (parseNameExpression(p.canonical_name).kind !== 'single') continue;
    const k = `${p.workspace_id}|${matchKey(p.canonical_name)}`;
    keyClusters.set(k, (keyClusters.get(k) ?? 0) + 1);
  }
  const dedupePeople = await loadDedupePeople(db);
  const pairs = findDuplicatePairs(dedupePeople, { notSame: await loadNotSame(db) });
  const D = {
    people: people.length,
    byKind: people.reduce((acc: Record<string, number>, p) => { const k = p.person_kind ?? 'null'; acc[k] = (acc[k] ?? 0) + 1; return acc; }, {}),
    sameCanonicalClusters: sameNameClusters,
    sameMatchKeyClusters: [...keyClusters.values()].filter((n) => n > 1).length,
    nonNormalizedNames: people.filter((p) => normalizeName(p.canonical_name) !== p.canonical_name).length,
    junkAliases: people.reduce((n, p) => n + (p.aliases ?? []).filter(isJunkAlias).length, 0),
    unclassifiedPlaceholders: people.filter((p) => p.person_kind == null && parseNameExpression(p.canonical_name).kind === 'placeholder').length,
    unclassifiedCompounds: people.filter((p) => p.person_kind == null && parseNameExpression(p.canonical_name).kind === 'compound').length,
    autoPairs: pairs.filter((p) => p.auto).length,
    candidatePairs: pairs.filter((p) => !p.auto).length,
    candidateByTier: pairs.filter((p) => !p.auto).reduce((acc: Record<string, number>, p) => { acc[p.tier] = (acc[p.tier] ?? 0) + 1; return acc; }, {}),
  };

  const pct = (a: number, b: number) => b ? `${(100 * a / b).toFixed(1)}%` : '-';
  const report = { label, at: new Date().toISOString(), A, B, C, D };
  console.log(`\n===== 花名册评估 [${label}] =====`);
  console.log(`A 真实标签回放：${A.total} 条  旧命中 ${A.old} (${pct(A.old, A.total)})  新命中 ${A.new} (${pct(A.new, A.total)})`);
  console.log(`  新命中分层: ${JSON.stringify(A.newByTier)}  未命中: ${JSON.stringify(A.unresolvedTiers)}`);
  console.log(`  新增命中 ${A.gained.length}，丢失 ${A.lost.length}，改判 ${A.changed.length}`);
  for (const s of A.gained.slice(0, 40)) console.log(`    + ${s}`);
  for (const s of A.lost.slice(0, 20)) console.log(`    - ${s}`);
  for (const s of A.changed.slice(0, 20)) console.log(`    ~ ${s}`);
  console.log(`B 留一别名：${B.trials} 次  旧正确 ${B.oldCorrect} (${pct(B.oldCorrect, B.trials)})`);
  for (const mode of ['noAtt', 'att'] as const) {
    const b = B[mode];
    console.log(`  新[${mode === 'att' ? '有参会人' : '无参会人'}] 正确 ${b.correct} (${pct(b.correct, B.trials)})  误绑 ${b.wrong} (${pct(b.wrong, B.trials)})  未绑 ${b.miss}（其中候选含正确答案 ${b.candidateHit}）`);
  }
  for (const s of B.wrongSamples) console.log(`    ✗ ${s}`);
  for (const s of B.missSamples) console.log(`    · ${s}`);
  console.log(`C 自删误绑：${C.trials} 人  自动绑到他人 ${C.autoBound} (${pct(C.autoBound, C.trials)})  ${JSON.stringify(C.byTier)}`);
  for (const s of C.samples.slice(0, 60)) console.log(`    ? ${s}`);
  console.log(`D 卫生：${JSON.stringify(D)}`);
  const out = arg('--out');
  if (out) { writeFileSync(out, JSON.stringify(report, null, 2)); console.log(`\n报告已写入 ${out}`); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
