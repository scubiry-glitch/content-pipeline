import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const exec = promisify(execFile);
export interface ExternalTask {
  id: string; title: string; source: 't3' | 'launchd'; enabled: boolean;
  schedule: string; nextRunAt: string | null; lastRunAt: string | null;
  status: string; runCount: number | null; lastExitStatus?: number | null;
}
export interface Receipt { id: string; title: string; at: string | null; status: string; counts: Record<string, number> }
export interface ExternalSchedules { observedAt: string; tasks: ExternalTask[]; receipts: Receipt[]; errors: string[] }
// Whitelisted metadata only. Read-only local SQLite, never select prompts, tokens or message bodies.
const probe = `
import json,sqlite3,sys,subprocess,plistlib
from pathlib import Path
home=Path(sys.argv[1]);root=str(home/'website/content-pipeline')
result=dict(observedAt=sys.argv[2],tasks=[],receipts=[],errors=[])
try:
 c=sqlite3.connect((home/'.t3/userdata/statev2.sqlite').as_uri()+'?mode=ro',uri=True,timeout=2)
 c.row_factory=sqlite3.Row
 for row in c.execute('SELECT s.task_id,s.title,s.enabled,s.schedule_json,s.next_run_at,s.last_run_at,s.last_run_status,s.run_count FROM scheduled_tasks s JOIN projection_projects p ON p.project_id=s.project_id WHERE p.workspace_root=? AND p.deleted_at IS NULL',(root,)):
  r=dict(row);result['tasks'].append(dict(id=r['task_id'],title=r['title'],source='t3',enabled=bool(r['enabled']),schedule=r['schedule_json'],nextRunAt=r['next_run_at'],lastRunAt=r['last_run_at'],status=r['last_run_status'] or 'unknown',runCount=r['run_count']))
 c.close()
except Exception: result['errors'].append('T3 任务元数据读取失败，无法确认最新调度状态。')
for p in sorted((home/'Library/LaunchAgents').glob('com.contentpipeline.*.plist')):
 try:
  j=json.loads(subprocess.run(['/usr/bin/plutil','-convert','json','-o','-',str(p)],check=True,capture_output=True,text=True,timeout=3).stdout)
  label=j['Label'];r=subprocess.run(['launchctl','list',label],capture_output=True,text=True,timeout=3)
  import re
  m=re.search(r'"LastExitStatus"\\s*=\\s*(-?\\d+);',r.stdout)
  code=int(m[1]) if m else None
  running=bool(re.search(r'"PID"\\s*=',r.stdout))
  schedule=('每 '+str(j['StartInterval'])+' 秒') if 'StartInterval' in j else json.dumps(j.get('StartCalendarInterval','由 launchd 配置触发'),ensure_ascii=False)
  result['tasks'].append(dict(id=label,title=label,source='launchd',enabled=r.returncode==0,schedule=schedule,nextRunAt=None,lastRunAt=None,status='running' if running else 'failed' if code not in (0,None) else 'idle' if r.returncode==0 else 'unloaded',runCount=None,lastExitStatus=code))
 except Exception:
  result['tasks'].append(dict(id=p.stem,title=p.stem,source='launchd',enabled=False,schedule='定义不可读',nextRunAt=None,lastRunAt=None,status='unknown',runCount=None))
  result['errors'].append(p.stem+' 定义读取失败，无法确认调度状态。')
b=home/'Library/Application Support/content-pipeline/archive-batches/20261208-laptop'
for rel,title in [('quality/cycle.json','归档批次质检循环'),('quality/adjudicate-last-run.json','每日逐篇裁定'),('last-hourly-report.json','每小时归档汇报')]:
 try:
  j=json.loads((b/rel).read_text());counts={};errors=0
  for key in ['processed','closedNow','newArticlesSincePrevious']:
   if isinstance(j.get(key),(int,float)): counts[key]=j[key]
  for key in ['assessed','applied','inspected','inspect']:
   for k,v in (j.get(key) or {}).items():
    if isinstance(v,(int,float)): counts[key+'.'+k]=v
    if k in ['failed','errors']: errors+=len(v) if isinstance(v,list) else v if isinstance(v,int) else 0
  errors+=len(j.get('errors',[]));counts['errors']=errors
  result['receipts'].append(dict(id=rel,title=title,at=j.get('at') or j.get('reportedAt') or j.get('observedAt'),status='partial' if errors else 'recorded',counts=counts))
 except Exception: result['errors'].append(title+'回执不可读。')
print(json.dumps(result,ensure_ascii=False))
`;
export async function readExternalSchedules(): Promise<ExternalSchedules> {
  try {
    const { stdout } = await exec('/usr/bin/python3', ['-c', probe, homedir(), new Date().toISOString()], { timeout: 12000, maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout) as ExternalSchedules;
  } catch {
    return { observedAt: new Date().toISOString(), tasks: [], receipts: [], errors: ['本机调度来源暂不可读。'] };
  }
}
