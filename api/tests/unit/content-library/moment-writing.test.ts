import { describe, expect, it, vi } from 'vitest';
import { writeNextMoment, momentWritingDigest } from '../../../src/modules/content-library/moments/writing.js';
import { momentWritingPrompts } from '../../../src/modules/content-library/moments/prompts.js';
import type { MomentDb } from '../../../src/modules/content-library/moments/types.js';

const workspaceId='workspace';
const env={MOMENTS_WRITING_APPROVAL:momentWritingDigest, MOMENTS_WRITING_CONFIRMED_BY:'owner'};
const sample={id:'private-id',kind:'glimmer',quote:'林老师说，下午三点，光刚好落在长桌中央。',source_revision:'r1',confidentiality:'public'};
function fixture(row: object | null = sample) {
  const events:string[]=[];
  const db={query:vi.fn(async (sql:string,_args?:unknown[])=>{
    if(sql.includes('FOR UPDATE')) return {rows:row?[row]:[]};
    if(sql.includes('kernel_egress_audit')){events.push('gate');return {rows:[{id:'audit'}]};}
    if(sql.includes('title=')) events.push('save');
    return {rows:[{id:'id'}],rowCount:1};
  })};
  const tx=async <T>(ws:string,fn:(db:MomentDb)=>Promise<T>)=>{
    expect(ws).toBe(workspaceId);
    const result=await fn(db);
    events.push('commit');
    return result;
  };
  const writer={destination:'https://bella-openapi.ke.com/v1/messages',model:'glm-5.3-flash',
    write:vi.fn(async (_system:string,_input:string)=>{
      events.push('write');
      return JSON.stringify({title:'一束光',body:'目光在长桌中央停了一会儿。'});
    })};
  return {events,db,tx,writer};
}
describe('公开小笺的写作与外发范围',()=>{
  it('只发送脱敏摘句，先提交审计，另起事务写回，保留原话',async()=>{
    const {events,tx,db,writer}=fixture();
    expect(await writeNextMoment(tx,workspaceId,writer,env)).toBe('written');
    expect(events).toEqual(['gate','commit','write','save','commit']);
    expect(writer.write.mock.calls[0][0]).toBe(momentWritingPrompts.glimmer);
    const input=writer.write.mock.calls[0][1];
    expect(input).toContain('有人说');
    expect(input).not.toMatch(/林老师|private-id|workspace/);
    const [select]=db.query.mock.calls[0];
    expect(select).toMatch(/a\.confidentiality\s*=\s*'public'/);
    expect(select).toContain('SKIP LOCKED');
    const [save,params]=db.query.mock.calls.at(-1)!;
    expect(save).toContain('source_revision');
    expect(save).toContain("a.confidentiality='public'");
    expect(save).not.toMatch(/SET quote/);
    expect(params).toContain('一束光');
    expect(db.query.mock.calls.every(([,p])=>p?.[0]===workspaceId)).toBe(true);
  });
  it.each(['internal','secret',null,'unknown'])('密级 %s 永不进入 GLM',async confidentiality=>{
    const {tx,writer}=fixture({...sample,confidentiality});
    await writeNextMoment(tx,workspaceId,writer,env);
    expect(writer.write).not.toHaveBeenCalled();
  });
  it('未审阅的模板、非指定模型或错误目的地禁止外发',async()=>{
    const {tx,db,writer}=fixture();
    await writeNextMoment(tx,workspaceId,writer,{...env,MOMENTS_WRITING_APPROVAL:'old'});
    await writeNextMoment(tx,workspaceId,writer,{...env,MOMENTS_WRITING_CONFIRMED_BY:' '});
    await writeNextMoment(tx,workspaceId,{...writer,model:'sonnet'},env);
    await writeNextMoment(tx,workspaceId,{...writer,destination:'https://example.org'},env);
    expect(writer.write).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });
  it('无法安全处理的公开摘句保留本地版本',async()=>{
    const {tx,events,writer}=fixture({...sample,quote:'联系我时，打电话给 13800138000。'});
    expect(await writeNextMoment(tx,workspaceId,writer,env)).toBe('local');
    expect(events).not.toContain('gate');
    expect(writer.write).not.toHaveBeenCalled();
  });
  it('审计未落地时不发请求',async()=>{
    const {tx,db,writer}=fixture();
    db.query.mockResolvedValueOnce({rows:[sample]}).mockResolvedValueOnce({rows:[]});
    await expect(writeNextMoment(tx,workspaceId,writer,env)).rejects.toThrow();
    expect(writer.write).not.toHaveBeenCalled();
  });
  it('第三次模型失败释放租约并标注为本地版本',async()=>{
    const {tx,db,writer}=fixture({...sample,attempt:3});
    writer.write.mockRejectedValueOnce(new Error('timeout'));
    expect(await writeNextMoment(tx,workspaceId,writer,env)).toBe('local');
    const [sql, args]=db.query.mock.calls.at(-1)!;
    expect(sql).toContain("writing_state='local'");
    expect(sql).toContain('writing_lease=$3');
    expect(args?.slice(0,2)).toEqual([workspaceId,sample.id]);
  });
  it('模型未返回合法短笺不覆盖本地版',async()=>{
    const {tx,events,writer}=fixture();
    writer.write.mockResolvedValueOnce('不是 JSON');
    expect(await writeNextMoment(tx,workspaceId,writer,env)).toBe('retry');
    expect(events).not.toContain('save');
  });
});

describe('照抄写作角度不算写过',()=>{
  const echo={...sample,kind:'echo',quote:'强调先把贵阳干明白，再去鼓楼等地。'};
  it('正文照抄规则角度时不写回',async()=>{
    const {tx,events,writer}=fixture(echo);
    writer.write.mockResolvedValueOnce(JSON.stringify({title:'贵阳在前',body:'先后之间藏着真正的轻重。如果只能先保住前半步，眼下最该放下哪一件？'}));
    expect(await writeNextMoment(tx,workspaceId,writer,env)).toBe('retry');
    expect(events).not.toContain('save');
  });
  it('标题与角度标题相同也不写回',async()=>{
    const {tx,events,writer}=fixture(echo);
    writer.write.mockResolvedValueOnce(JSON.stringify({title:'取舍的次序',body:'贵阳这一步扎稳了，鼓楼才有了落脚的地方。'}));
    expect(await writeNextMoment(tx,workspaceId,writer,env)).toBe('retry');
    expect(events).not.toContain('save');
  });
  it('GLM 返回合法 scene 时一并写入 art_scene',async()=>{
    const {tx,db,writer}=fixture();
    const scene='临窗乌木长案上一束清朗晨光斜照青瓷水盂，旁置墨竹数枝。';
    writer.write.mockResolvedValueOnce(JSON.stringify({title:'一束光',body:'目光在长桌中央停了一会儿。',scene}));
    expect(await writeNextMoment(tx,workspaceId,writer,env)).toBe('written');
    const [save,params]=db.query.mock.calls.at(-1)!;
    expect(save).toContain('art_scene=$6');
    expect(params?.[5]).toBe(scene);
  });
});
