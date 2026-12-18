/**
 * 火山北京端入口（打包为 moment-inbox.cjs，不含数据库驱动）：
 *   node moment-inbox.cjs worker   常驻，读收件箱调 Bella，并发 MOMENT_INBOX_CONCURRENCY（默认 5）
 *   node moment-inbox.cjs mailbox  由本机经 ssh 调用：stdin 读交换请求，stdout 回结果
 */
import { basename } from 'node:path';
import { bundledCommit } from '../config/workerVersion.js';
import { createMomentWriter } from '../modules/content-library/moments/claude.js';
import { createInboxWorker, mailbox, type MailboxRequest } from '../modules/content-library/moments/inbox.js';
import { momentWritingPrompts } from '../modules/content-library/moments/prompts.js';
import { writingTargetApproved } from '../modules/content-library/moments/writingPolicy.js';

const root = () => process.env.MOMENT_INBOX_DIR?.trim() || '/root/worker/moment-inbox/data';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function runMailbox() {
  const text = await readStdin();
  const req = (text.trim() ? JSON.parse(text) : { put: [], ack: [] }) as MailboxRequest;
  process.stdout.write(JSON.stringify(await mailbox(root(), req)));
}

async function runWorker() {
  const env = process.env;
  const writer = createMomentWriter(env);
  if (!writer || !writingTargetApproved(env, writer)) {
    console.error('[moment-inbox] 写作未获批准或缺少 Bella 凭据，退出');
    process.exitCode = 1;
    return;
  }
  const worker = createInboxWorker({
    root: root(),
    workerCommit: bundledCommit,
    writer,
    concurrency: Number(env.MOMENT_INBOX_CONCURRENCY ?? 5) || 5,
    approvedPrompt: (kind) => momentWritingPrompts[kind],
    log: console.log,
  });
  await worker.recover();
  console.log(`[moment-inbox] 已启动，目录 ${root()}，并发 ${Number(env.MOMENT_INBOX_CONCURRENCY ?? 5) || 5}`);
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  while (!stopping) {
    try {
      await worker.tick();
    } catch {
      console.log('[moment-inbox] 本轮读收件箱失败');
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  await worker.drain();
}

if (/^moment-inbox\.(ts|[cm]?js)$/.test(basename(process.argv[1] ?? ''))) {
  const mode = process.argv[2];
  const task = mode === 'mailbox' ? runMailbox() : mode === 'worker' ? runWorker() : Promise.reject(Error('用法: worker | mailbox'));
  task.catch((err) => {
    console.error('[moment-inbox] 失败', (err as Error)?.message?.slice(0, 120));
    process.exitCode = 1;
  });
}
