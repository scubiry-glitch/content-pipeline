type Registration = {
  worker:string; age:number; registered:number; workspaces:number; expected:boolean; free:number;
};
type Health = { at:number; online:boolean; failures:number; exchangeBusy:boolean; qualityEnabled?:boolean; qualityError?:boolean };
export function observe(now: number, row:Registration, status: Health | null) {
  const alerts: string[] = [];
  if (!row.workspaces || row.registered !== row.workspaces) alerts.push('registration');
  if (!row.expected) alerts.push('capabilities');
  if (row.age == null || row.age >= 90) alerts.push('dispatch-heartbeat');
  if (!status) alerts.push('missing-status');
  else if (!status.online || !Number.isSafeInteger(status.at) || now-status.at > 60_000) alerts.push('stale-peer');
  if (status?.qualityEnabled && status.qualityError) alerts.push('quality-scan');
  return {
    ...row,alerts,transportFailures:status?.failures ?? null, busy:!!status?.exchangeBusy,
    statusSeconds:status ? Math.floor((now-status.at)/1000) : null,
  };
}
