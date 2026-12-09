import dotenv from 'dotenv';
dotenv.config();
import { query, closePool } from '../db/connection.js';
import { writeFileSync } from 'fs';
const IDS = ['4d7db16d-3c44-4c11-9dc7-1b9eaf7d5904', 'e849ce66-f9a9-41b6-a963-bd9a32b4ad2b', '5bee7327-3d1b-4e65-9cbe-b0a6012535a5', 'f846d7f2-537f-4051-8f4b-c62d958920d3', '50ecf0a0-8c2f-4f38-b4ef-ecaa64d4eeee'];
const snap: any = {};
for (const mid of IDS) {
  const r = await query(`
    SELECT title, metadata->'analysis'->'_generated'->>'by' AS by, metadata->'analysis' AS analysis
    FROM assets WHERE id::text = $1`, [mid]);
  const l2 = await query(`
    SELECT
      (SELECT COUNT(*) FROM mn_decisions WHERE meeting_id::text = $1) AS dec,
      (SELECT COUNT(*) FROM mn_tensions WHERE meeting_id::text = $1) AS ten,
      (SELECT COUNT(*) FROM mn_commitments WHERE meeting_id::text = $1) AS com,
      (SELECT COUNT(DISTINCT person_id) FROM mn_speech_quality WHERE meeting_id::text = $1 AND person_id IS NOT NULL) AS spk`, [mid]);
  const a = r.rows[0]?.analysis ?? {};
  const ten = Array.isArray(a.tension) ? a.tension : [];
  const ps = Array.isArray(a.participants) ? a.participants : [];
  const real = ps.filter((p: any) => { const n = String(p?.name ?? ''); return n && !/^说话人?\d*$/.test(n); }).length;
  let secs = 0; const secList: string[] = [];
  for (const k of ['focusMap', 'consensus', 'crossView', 'newCognition']) if (Array.isArray(a[k]) && a[k].length) { secs++; secList.push(k); }
  let oo = JSON.stringify(a).includes('[object Object]');
  let qM = 0, tM = 0, inferred = 0;
  for (const t of ten) for (const m of (Array.isArray(t.moments) ? t.moments : [])) {
    tM++;
    const q = typeof m === 'string' ? m : String(m?.quote ?? '');
    if (q && !q.includes('[object Object]')) qM++;
    if (m?.evidence === 'inferred') inferred++;
  }
  snap[mid] = { title: r.rows[0]?.title, by: r.rows[0]?.by, tension: ten.length, participants: ps.length, realNames: real, speakers: Number(l2.rows[0].spk), sections: secs, secList, oo, momentQuoteRate: tM ? Math.round(qM / tM * 100) : 0, inferred, l2: { dec: Number(l2.rows[0].dec), ten: Number(l2.rows[0].ten), com: Number(l2.rows[0].com) } };
}
writeFileSync('/tmp/gold-before.json', JSON.stringify(snap, null, 2));
for (const [mid, s] of Object.entries(snap) as any) console.log(`${mid.slice(0,8)} ${s.by} 张力${s.tension} 人${s.participants}(${s.realNames}真/${s.speakers}说话) 板块${s.sections} L2:${s.l2.dec}/${s.l2.ten}/${s.l2.com}`);
await closePool();
