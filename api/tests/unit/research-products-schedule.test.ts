import { describe, expect, it, vi } from 'vitest';
import { initialProducts } from '../../src/modules/research-products/contracts.js';
import { createIssue, dueIssues } from '../../src/modules/research-products/store.js';
import { scheduleStatus } from '../../src/modules/research-products/schedule.js';

const config = { ...initialProducts('99wiki').learning!, enabled: true };
const now = new Date('2026-12-12T23:00:00Z');
describe('研究产品报期', () => {
  it('手动模式不入队，明确与启用状态区分', async () => {
    const query = vi.fn(async () => ({ rows: [{ product: 'learning', config }] }));
    await dueIssues({ query } as any, 'ws', now);
    expect(query).toHaveBeenCalledTimes(1);
    expect(scheduleStatus(config, now).mode).toBe('manual');
    expect(scheduleStatus({ ...config, enabled: false }, now).mode).toBe('disabled');
  });
  it('按上海业务日取定时与截稿较晚者，跨日重置', () => {
    const scheduled = { ...config, scheduledAt: '06:00' };
    expect(scheduleStatus(scheduled, now)).toMatchObject({ day: '2026-12-13', mode: 'due', at: '07:00' });
    expect(scheduleStatus(scheduled, new Date('2026-12-13T16:00:00Z'))).toMatchObject({ day: '2026-12-14', mode: 'waiting' });
    expect(scheduleStatus({ ...config, scheduledAt: '08:00' }, now).mode).toBe('waiting');
  });
  it('重启后已存在同日报期或已失败不重复生成', async () => {
    const cfg = { ...config, scheduledAt: '07:00' };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM research_products')) return { rows: [{ product: 'learning', config: cfg }] };
      if (sql.includes('FROM research_runs')) return { rows: [{ state: 'failed' }] };
      throw Error('重复创建');
    });
    for (let i=0; i<2; i++) await dueIssues({query} as any, 'ws', now);
    expect(query.mock.calls.filter(([s]) => s.includes('FROM research_runs'))).toHaveLength(2);
  });
});

it.each(['scheduled','manual','reevaluation'] as const)('保留真实触发来源 %s，定时扫描不能改写已入队的来源',async trigger=>{
  const cfg={...config,scheduledAt:'06:00'};
  const day='2020-01-02';
  const clock=new Date('2020-01-01T23:01:00Z');
  const rows:any[]=trigger==='reevaluation' ? [{version:1,state:'ready'}] : [];
  const db={query:async(sql:string, args:any[])=>{
    expect(args[0]).toBe(sql.includes('AT TIME ZONE') ? day : 'ws');
    if(sql.includes('FROM research_products'))return {rows:[{product:'learning',config:cfg,revision:3}]};
    if(sql.includes('FROM research_runs'))return {rows:rows.slice(-1)};
    if(sql.includes('AT TIME ZONE'))return {rows:[{cutoff:new Date('2020-01-01T23:00:00Z')}]};
    if(!sql.includes('INSERT INTO research_runs'))throw Error(sql);
    const value={input:args[5],version:args[4],state:'queued'};
    rows.push(value);
    return {rows:[value]};
  }} as any;
  if(trigger!=='scheduled')await createIssue(db,'ws','learning',day,trigger==='reevaluation'?1:undefined);
  await dueIssues(db,'ws',clock);
  await dueIssues(db,'ws',clock);
  expect(rows).toHaveLength(trigger==='reevaluation'?2:1);
  expect(rows.at(-1).input.trigger).toBe(trigger);
});
