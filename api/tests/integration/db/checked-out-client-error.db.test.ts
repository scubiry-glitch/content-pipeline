import { expect, it } from 'vitest';
import pg from 'pg';
import { guardCheckedOutClients } from '../../../src/db/connection.js';

// 隧道重置时，借出且两条语句之间的连接会 emit 'error'；无人监听即整个进程崩溃（笔记本 worker 12-14 的崩溃形态）
function freshPool() {
  return new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 2,
  });
}

async function killWhileCheckedOut(guard: boolean) {
  const p = freshPool();
  p.on('error', () => undefined);
  if (guard) guardCheckedOutClients(p);
  const c = await p.connect();
  await c.query('BEGIN');
  const pid = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const errors: string[] = [];
  const origEmit = c.emit.bind(c);
  // 记录 emit('error') 时是否有监听者：没有监听者的 'error' 在真实进程里就是 uncaught 崩溃
  (c as any).emit = (ev: string, ...args: any[]) => {
    if (ev === 'error') errors.push(c.listenerCount('error') > 0 ? 'handled' : 'unhandled');
    if (ev === 'error' && c.listenerCount('error') === 0) return false; // 不让测试进程真的崩
    return origEmit(ev, ...args);
  };
  await p.query('SELECT pg_terminate_backend($1)', [pid]);
  await new Promise((r) => setTimeout(r, 300));
  await expect(c.query('SELECT 1')).rejects.toThrow();
  c.release(true);
  await p.end();
  return errors;
}

it('未加防护时，借出连接被服务端断开会产生无人监听的 error（复现崩溃）', async () => {
  expect(await killWhileCheckedOut(false)).toContain('unhandled');
});

it('guardCheckedOutClients 后同样的断开只记日志，不会成为 uncaught error', async () => {
  const errors = await killWhileCheckedOut(true);
  expect(errors.length).toBeGreaterThan(0);
  expect(errors).not.toContain('unhandled');
});
