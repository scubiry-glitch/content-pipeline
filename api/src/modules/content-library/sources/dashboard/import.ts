import { addAlias, attachTopic, createEntry, type NewEntry, type RegistryTx } from '../../../../kernel/registry/index.js';
import { targets, type DashboardPlan, type Domain, type SourceRow } from './plan.js';

const domains:Domain[]=['beike','jiangsu'];

/** Called inside a single transaction. The two accepted domains and the new membership commit together. */
export async function importDashboard(tx:RegistryTx, plan:DashboardPlan) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('dashboard-115:two-domains'))");
  const ws = (await tx.query("SELECT id,slug,owner_id,is_shared FROM workspaces WHERE slug IN ('default','99wiki') ORDER BY slug FOR NO KEY UPDATE")).rows;
  const home = ws.find(w=>w.slug===targets.beike);
  if (!home || home.is_shared || !home.owner_id) throw new Error('default 必须是有所有者的私有工作区');
  const owner = (await tx.query("SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND role='owner' FOR UPDATE",[home.id,home.owner_id])).rows;
  if (owner.length!==1) throw new Error('default 的 owner 成员关系无效');
  let bank = ws.find(w=>w.slug===targets.jiangsu);
  const created = !bank;
  if (!bank) {
    bank = (await tx.query(`INSERT INTO workspaces(name,slug,owner_id,is_shared) VALUES ('99wiki','99wiki',$1,false)
      RETURNING id,slug,owner_id,is_shared`,[home.owner_id])).rows[0];
    await tx.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'owner')",[bank.id,home.owner_id]);
  }
  if (!created) await tx.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE',[bank.id]);
  const members = (await tx.query('SELECT user_id,role FROM workspace_members WHERE workspace_id=$1 FOR UPDATE',[bank.id])).rows;
  if (bank.is_shared || bank.owner_id!==home.owner_id || members.length!==1 || members[0].user_id!==home.owner_id || members[0].role!=='owner') {
    throw new Error('99wiki 的私有性或成员与授权不一致');
  }
  const result = {workspaceCreated:created,inserted:{beike:0,jiangsu:0}};
  for (const domain of domains) {
    const id = domain==='beike' ? home.id : bank.id;
    await tx.query("SELECT set_config('app.workspace_id',$1,true)",[id]);
    result.inserted[domain]=await writeRows(tx,id,domain,plan.rows[domain]);
  }
  return result;
}

async function writeRows(tx:RegistryTx, ws:string, domain:Domain, rows:SourceRow[]) {
  let count=0;
  async function entry(key:string, props:NewEntry):Promise<string> {
    const externalKey='115:'+key;
    const existing=(await tx.query('SELECT id FROM kernel_registry_entries WHERE workspace_id=$1 AND external_key=$2',[ws,externalKey])).rows[0];
    if (existing) return existing.id;
    return (await createEntry(tx,ws,{...props,externalKey,state:'confirmed'})).id;
  }
  for (const row of rows) {
    const data=JSON.stringify(row.data);
    const existing=(await tx.query(`SELECT data=$4::jsonb AS same FROM content_dashboard_config
      WHERE workspace_id=$1 AND kind=$2 AND external_id=$3`,[ws,row.kind,row.key,data])).rows[0];
    if (existing) {
      if (!existing.same) throw new Error('已登记配置与本次来源不同，请复核 '+row.kind+'/'+row.key);
      continue;
    }
    const domainRow=rows[0];
    if (domainRow.kind!=='domain' || domainRow.key!==domain) throw new Error('配置缺少主域');
    const domainId=await entry('domain:'+domain,{kind:'axis',axis:'knowledge',role:'domain',name:(domainRow.data as {name:string}).name});
    const subject = row.subject ? await entry('subject:'+row.subject,{kind:'entity',role:'subject',name:row.subject}) : null;
    let node:string|null=null;
    if (row.kind==='domain' || row.kind==='override') node=domainId;
    if (row.kind==='alias' && subject) {
      node=subject;
      if (row.key!==row.subject) await addAlias(tx,ws,subject,row.key);
    }
    if (row.kind==='route' && row.concept && row.group) {
      const group = await entry('group:'+domain+':'+row.group,{kind:'axis',axis:'knowledge',role:'capability',name:row.group,parentId:domainId});
      node = await entry('route:'+row.key,{kind:'topic',role:'issue',name:row.concept});
      const mount=await tx.query('SELECT 1 FROM kernel_registry_mounts WHERE workspace_id=$1 AND topic_id=$2 AND node_id=$3',[ws,node,group]);
      if (!mount.rows.length) await attachTopic(tx,ws,node,group,'active');
    }
    await tx.query(`INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data,entry_id,subject_id)
      VALUES ($1,$2,$3,$4,$5,$6)`,[ws,row.kind,row.key,data,node,subject]);
    count++;
  }
  return count;
}
