import dotenv from 'dotenv';
dotenv.config();
import { query, closePool } from '../db/connection.js';
import { buildStage3SystemPrompt, buildStage3BranchTask } from '../modules/meeting-notes/runs/staged/prompts/interpret.js';
import { makeZhipuLlm } from '../providers/zhipu.js';

const r = await query(`SELECT content FROM assets WHERE id::text LIKE '6dab93b5%'`);
const c = String(r.rows[0].content ?? '');
// 取带「说话人N:」标签的行前 40 行
const lines = c.split('\n').filter((l: string) => /^说话人\d+/.test(l.trim())).slice(0, 40);
const system = buildStage3SystemPrompt();
const task = buildStage3BranchTask({ branches: ['people'], personaByAxis: {} as any, decorators: undefined as any });
const user = `## 会议《赵一濛快速会议》转写节选\n\n${lines.join('\n').slice(0, 6000)}\n\n---\n${typeof task === 'string' ? task : (task as any).user ?? JSON.stringify(task).slice(0, 800)}`;
const llm = makeZhipuLlm?.() ?? (globalThis as any).__llm;
if (!llm) { console.log('zhipu factory not found'); }
else {
  const raw = await llm.completeWithSystem(system, user, { temperature: 0.2, maxTokens: 2000, responseFormat: 'json' as any });
  const m = String(raw).match(/"people"\s*:\s*\[[\s\S]*?\]/);
  console.log('people 段:', (m?.[0] ?? String(raw)).slice(0, 1200));
}
await closePool();
