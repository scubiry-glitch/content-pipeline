// Local operator entry point. A preview reads the source file only. Applying accepts its exact SHA-256.
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { getClient, closePool } from '../db/connection.js';
import { planDashboard } from '../modules/content-library/sources/dashboard/plan.js';
import { importDashboard } from '../modules/content-library/sources/dashboard/import.js';

async function main() {
  const {values}=parseArgs({options:{source:{type:'string'},'apply-sha256':{type:'string'},'list-held':{type:'boolean'}}});
  if (!values.source) throw new Error('请指定 --source <115 配置快照>');
  const file=await readFile(values.source);
  const sha256=createHash('sha256').update(file).digest('hex');
  const plan=planDashboard(JSON.parse(file.toString()));
  const counts=(items:{kind:string}[])=>items.reduce<Record<string,number>>((t,r)=>{t[r.kind]=(t[r.kind]??0)+1;return t;},{});
  const preview={sha256,default:counts(plan.rows.beike),'99wiki':counts(plan.rows.jiangsu),held:counts(plan.held)};
  if (values['list-held']) console.log(JSON.stringify(plan.held,null,2));
  if (values['apply-sha256']===undefined) {console.log(JSON.stringify(preview));return;}
  if (values['apply-sha256']!==sha256) throw new Error('快照摘要与预演不符');
  const db=await getClient();
  try {
    await db.query('BEGIN');
    const applied=await importDashboard(db,plan);
    await db.query('COMMIT');
    console.log(JSON.stringify({...preview,...applied}));
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {db.release();await closePool();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
