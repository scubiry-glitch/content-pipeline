import { execFileSync } from 'node:child_process';
import { asCommit } from '../../config/workerVersion.js';

type Row = {worker:string; build:string|null; n:number};
type Courier = {ts?:string; workerSeenAt?:string; workerCommit?:string; courierCommit?:string};
type Query = (sql:string) => Promise<Row[]>;
const workers = ['local-mac','volcano-beijing','laptop-worker','vm46','moment-inbox'];

function baseline() {
  try {
    return asCommit(execFileSync('git',['rev-parse','--verify','refs/heads/main'],{
      encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore'],
    }).trim());
  } catch { return 'unknown'; }
}

export function versionSummary(target:string, now:number, rows:Row[], courier?:Courier|null) {
  const alerts = new Set<string>();
  const expected = asCommit(target);
  if (expected==='unknown') alerts.add('worker_version_baseline_unknown');
  const fresh = (at?:string) => !!at && Math.abs(now-Date.parse(at)) < 15*60_000;
  const nodes = workers.map(worker => {
    const versions = rows.filter(r=>r.worker===worker);
    let host:string[] = [], peer:string[] = [];
    if (worker==='moment-inbox') {
      if (fresh(courier?.ts)) {
        host = [asCommit(courier?.courierCommit)];
        if (fresh(courier?.workerSeenAt)) peer = [asCommit(courier?.workerCommit)];
      }
    } else {
      for (const row of versions) {
        const parts = (row.build ?? '').split('/');
        const valid = parts.length === (worker==='local-mac' ? 1 : 2);
        host.push(asCommit(valid && parts[0]));
        if (worker!=='local-mac') peer.push(asCommit(valid && parts[1]));
      }
    }
    host = [...new Set(host)].sort();
    peer = [...new Set(peer)].sort();
    const issues:string[] = [];
    if (!host.length || (worker!=='local-mac' && !peer.length)) issues.push('missing');
    if (host.length>1 || peer.length>1) issues.push('mixed');
    if ([...host,...peer].includes('unknown')) issues.push('unknown');
    if (expected!=='unknown' && [...host,...peer].some(v=>v!=='unknown' && v!==expected)) issues.push('drift');
    for (const issue of issues) alerts.add('worker_version_'+issue);
    return {worker,host,peer,issues};
  });
  return {expected,nodes,alerts:[...alerts]};
}

// A pause affects scheduling, not what version is loaded. An expired heartbeat is no proof of life.
export async function workerVersions(query:Query,courier?:Courier|null,now=Date.now(),expected=baseline()) {
  const rows = await query(`SELECT worker,build,count(*)::int n FROM dispatch_workers
    WHERE heartbeat>clock_timestamp()-interval '90 seconds'
      AND worker IN ('local-mac','volcano-beijing','laptop-worker','vm46') GROUP BY worker,build`);
  return versionSummary(expected,now,rows,courier);
}
