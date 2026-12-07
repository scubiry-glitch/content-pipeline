import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { query, closePool } from './src/db/connection.js';
import { initLLMRouter, getLLMRouter } from './src/providers/index.js';
import { buildStage0 } from './src/modules/meeting-notes/runs/staged/stage0.js';
import { resolveIdentities } from './src/modules/meeting-notes/runs/staged/stage15.js';
import { emptySkeleton } from './src/modules/meeting-notes/runs/staged/stage1.js';
import { runStage3 } from './src/modules/meeting-notes/runs/staged/stage3.js';

const [id, modes, provider] = [process.argv[2], process.argv[3].split(','), process.argv[4]];
process.env.MN_STAGED_LLM = provider;
initLLMRouter();
const router = getLLMRouter();
const r = await query(`SELECT title, content FROM assets WHERE id = $1`, [id]);
const { title, content } = r.rows[0];
const stage0 = buildStage0({ content, people: [], attendeeIds: [], matchSpeaker: () => ({ personId: null, tier: 'none' }), entities: [] } as any);
const resolved = resolveIdentities(emptySkeleton() as any, { stage0 });
console.log(`=== ${id.slice(0, 8)} chars=${content.length} provider=${provider}`);
for (const mode of modes) {
  const warmup = mode.startsWith('warm');
  const calls: any[] = [];
  const t0 = Date.now();
  const llm = {
    async complete() { throw new Error('unused'); },
    async completeWithSystem(s: string, u: string, o: any) {
      const ts = Date.now() - t0;
      const res = await router.generate(u, 'expert_library', { ...o, systemPrompt: s, provider });
      const us: any = res.usage ?? {};
      const c = { s: Math.round(ts / 1000), e: Math.round((Date.now() - t0) / 1000), in: us.inputTokens, read: us.cacheReadTokens, write: us.cacheWriteTokens, out: us.outputTokens, len: res.content.length };
      calls.push(c); console.log(`  [${mode}]`, JSON.stringify(c));
      return res.content;
    },
  };
  const s3 = await runStage3({ llm, db: { query } } as any, {
    meetingId: id, workspaceId: null, runId: null, title: `${title} [${randomUUID().slice(0, 8)}]`,
    stage0, resolved, persistedIds: {}, branches: 4, warmup, persist: false,
  });
  const sum = (k: string) => calls.reduce((a, c) => a + (c[k] ?? 0), 0);
  const items = Object.values(s3.stats.items).reduce((a: number, b: any) => a + Number(b || 0), 0);
  console.log(JSON.stringify({ mode, sec: Math.round((Date.now() - t0) / 1000), failedGroups: s3.stats.failedGroups, calls: calls.length,
    in: sum('in'), read: sum('read'), write: sum('write'), out: sum('out'), items, quotes: s3.stats.quotes, errors: s3.errors.map((e) => e.slice(0, 160)) }));
}
await closePool();
