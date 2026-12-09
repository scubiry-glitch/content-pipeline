import { z } from 'zod';
import { generateWorkspaceCandidates } from '../../modules/content-library/topics/candidates.js';
import { query } from '../../db/connection.js';
import type { FastifyInstance } from 'fastify';
import { currentWorkspaceId, NO_WORKSPACE_SENTINEL } from '../../kernel/workspace/index.js';
import { runContentModelJob } from '../../modules/content-library/model/jobs.js';
import {
  dailyFocusReport,
  validateFocusOutput,
  type FocusModel,
} from '../../modules/ceo/planning/dailyFocusReport.js';
import type { PlanningBundle } from '../../modules/ceo/planning/types.js';

const input = z
  .object({ workspaceId: z.string().uuid(), scopeId: z.string().uuid().nullable().optional() })
  .strict();
const system = {
  item: '根据给出的单条事项、理由与建议动作提炼简报。不扩写事实。仅输出 JSON 对象 {"brief":"简报","action":"动作","confidence":"medium"}。confidence 只取 high、medium、low。',
  summary:
    '根据给出的焦点逐条分析汇总，保留不确定性。不添加新事实。仅输出 JSON 对象 {"headline":"一句话", "actions":["可执行动作"]}。actions 为一到五条字符串，不能使用对象。',
};
export function budgetedModel(workspaceId: string, scopeId: string | null): FocusModel {
  return async (stage, prompt) => {
    const result = await runContentModelJob(
      {
        workspaceId,
        job: 'daily_focus',
        revision: 'ceo.daily_focus.v2/' + stage + '/' + (scopeId ?? 'all'),
        system: system[stage],
        prompt,
        options: { temperature: 0, maxTokens: 800, responseFormat: 'json' },
      },
      { validate: (raw) => validateFocusOutput(stage, raw) },
    );
    if (result.status === 'cached' || result.status === 'generated') return result.output;
    if (result.status === 'disabled') return null;
    throw Error('焦点模型暂不可用');
  };
}
export function registerDailyFocusReport(
  app: FastifyInstance,
  read: (ws: string, scope: string | null) => Promise<PlanningBundle | undefined>,
  modelFor = budgetedModel,
) {
  app.post('/ceo/planning/topic-candidates/generate', async (req, reply) => {
    const body = input.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: '请检查工作区和范围' });
    const ws = currentWorkspaceId(req);
    if (!ws || ws === NO_WORKSPACE_SENTINEL || ws !== body.data.workspaceId) return reply.code(403).send({ message: '当前工作区无权访问' });
    return generateWorkspaceCandidates({ query }, ws, body.data.scopeId);
  });
  app.post('/ceo/planning/daily-focus', async (req, reply) => {
    const ws = currentWorkspaceId(req),
      body = input.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: '请检查工作区和范围' });
    if (!ws || ws === NO_WORKSPACE_SENTINEL || ws !== body.data.workspaceId)
      return reply.code(403).send({ message: '当前工作区无权访问' });
    const scope = body.data.scopeId ?? null;
    const bundle = await read(ws, scope);
    if (!bundle) return reply.code(404).send({ message: '此范围不可见' });
    return dailyFocusReport(bundle, modelFor(ws, scope));
  });
}
