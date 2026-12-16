import 'dotenv/config';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { z } from 'zod';
import { reviewQuestions } from './question-dedupe/review.js';

async function main() {
  const {values} = parseArgs({options: {
    workspace: {type:'string'}, meeting: {type:'string'}, undo: {type:'string'}, apply: {type:'string'},
  }});
  const digest = z.string().regex(/^[a-f0-9]{64}$/).optional();
  const args = z.object({workspace:z.string().uuid(),meeting:z.string().uuid(),undo:digest,apply:digest}).parse(values);
  const env = process.env;
  const pool = new pg.Pool({
    host: z.enum(['127.0.0.1','localhost','::1']).parse(env.DB_HOST),
    port: Number(env.DB_PORT ?? 5432), database:z.string().min(1).parse(env.DB_NAME),
    user:z.string().min(1).parse(env.DB_USER), password:env.DB_PASSWORD,
    max:1, connectionTimeoutMillis:5000, statement_timeout:30000,
  });
  try {
    const client = await pool.connect();
    try {
      console.log(JSON.stringify(await reviewQuestions(client,args.workspace,args.meeting,args),null,2));
    } finally { client.release(); }
  } finally { await pool.end(); }
}

void main().catch(() => {
  console.error('操作失败，请核对本机连接、工作区、会议和预览摘要。');
  process.exitCode = 1;
});
