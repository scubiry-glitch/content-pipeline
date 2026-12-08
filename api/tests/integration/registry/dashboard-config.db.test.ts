import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect,it } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { importDashboard } from '../../../src/modules/content-library/sources/dashboard/import.js';
import { planDashboard } from '../../../src/modules/content-library/sources/dashboard/plan.js';

function sample() {
  const route=(id:string,subject:string)=>({id,lineId:'line-'+id,canonicalSubject:subject,
    canonicalConcept:'同名议题',conceptGroup:'测试能力',dimension:'业务',goal:'验收',priority:1,signal:'high',
    subjectsAny:['A','B'],matchAny:['预算'],supportLineIds:['line-a','line-b']});
  return {
    domains:[{id:'beike',name:'甲域',subjects:['A']},{id:'jiangsu',name:'乙域',subjects:['B']}],
    aliases:{'甲一':'甲二','甲二':'A','乙':'B','冲突':'A','循环一':'循环二','循环二':'循环一'},
    overrides:{A:'beike',B:'jiangsu','冲突':'jiangsu'},routes:[route('a','A'),route('b','B')],
    pins:{external:{pinned:true},unknown:{pinned:true}},pinSources:{external:{subject:'B'}},
    lenses:{global:{}},okr:{groups:[{id:'beike',title:'甲',description:'',
      objectives:[{id:'o',title:'目标',target:'结果',krs:[{id:'k',title:'关键结果',target:'结果',routeIds:['a','b']}]}]}]},
  };
}

it('主归属、跨域引用、别名链、循环和悬空来源可逐项对账',()=>{
  const source=sample();
  const p=planDashboard(source);
  const rule=p.rows.beike.find(r=>r.kind==='route');
  expect(rule?.data).toMatchObject({subjectsAny:['A'],supportLineIds:['line-a']});
  expect(p.rows.beike.find(r=>r.key==='甲一')?.subject).toBe('A');
  expect(p.rows.jiangsu.find(r=>r.kind==='pin')?.key).toBe('external');
  expect(p.held.map(r=>r.kind+'/'+r.key)).toEqual(expect.arrayContaining(['okr/beike/o','alias/冲突','alias/循环一','pin/unknown','lens/global']));
  expect(()=>planDashboard({...source,routes:[...source.routes,source.routes[0]]})).toThrow('重复');
});

it('事务创建私有租户、只加同一 owner、保留两个同名议题和人工决定，重复导入零写入',async()=>{
  const db=await getClient();
  const schema='dashboard_test_'+randomUUID().replaceAll('-','');
  await db.query('BEGIN');
  try {
    await db.query('CREATE SCHEMA '+schema);
    await db.query('SET LOCAL search_path='+schema+',public');
    await db.query(`CREATE TABLE workspaces(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,slug text UNIQUE,
      owner_id uuid NOT NULL,is_shared boolean NOT NULL);
      CREATE TABLE workspace_members(workspace_id uuid REFERENCES workspaces,user_id uuid,role text,PRIMARY KEY(workspace_id,user_id));
      CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE is_shared;
      WITH w AS (INSERT INTO workspaces(name,slug,owner_id,is_shared) VALUES ('D','default',gen_random_uuid(),false) RETURNING *)
        INSERT INTO workspace_members SELECT id,owner_id,'owner' FROM w`);
    await db.query(readFileSync('src/db/migrations/050-kernel-registry.sql','utf8'));
    const ddl=readFileSync('src/modules/content-library/migrations/021-dashboard-config.sql','utf8');
    await db.query(ddl);
    await db.query(ddl);
    const src=sample(), p=planDashboard(src);
    expect((await importDashboard(db,p)).workspaceCreated).toBe(true);
    const acl=(await db.query(`SELECT w.slug,w.is_shared,count(m.user_id)::int n,bool_and(m.user_id=d.owner_id AND m.role='owner') correct
      FROM workspaces w JOIN workspaces d ON d.slug='default' JOIN workspace_members m ON w.id=m.workspace_id GROUP BY w.id ORDER BY w.slug`)).rows;
    expect(acl).toEqual(['99wiki','default'].map(slug=>({slug,is_shared:false,n:1,correct:true})));
    expect((await db.query("SELECT count(DISTINCT entry_id)::int n FROM content_dashboard_config WHERE kind='route'")).rows[0].n).toBe(2);
    await db.query("UPDATE kernel_registry_entries SET name='人工名称' WHERE external_key='115:route:a'");
    await db.query("UPDATE kernel_registry_mounts SET state='retracted'");
    expect(await importDashboard(db,p)).toEqual({workspaceCreated:false,inserted:{beike:0,jiangsu:0}});
    expect((await db.query("SELECT count(*)::int n FROM kernel_registry_mounts WHERE state='active'")).rows[0].n).toBe(0);
    expect((await db.query("SELECT name FROM kernel_registry_entries WHERE external_key='115:route:a'")).rows[0].name).toBe('人工名称');
    src.routes[0].priority++;
    await expect(importDashboard(db,planDashboard(src))).rejects.toThrow('请复核');
    await db.query("INSERT INTO workspace_members SELECT id,gen_random_uuid(),'member' FROM workspaces WHERE slug='99wiki'");
    await expect(importDashboard(db,p)).rejects.toThrow('成员');
  } finally {await db.query('ROLLBACK');db.release();}
});
