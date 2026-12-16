// PATCH /api/v1/account/profile — 当前登录账号的资料（昵称）。
// users.name 是账号在各处展示的名字（整合工作台问候、工作区成员列表）；会话每次请求都从 users 重读，改名后立刻生效。
// API Key 是凭证而非账号，没有资料可改。
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.js';
import { buildViewMeta } from '../contracts/index.js';

export interface AccountRouteDeps {
  db: { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };
}

// 注意：经 fastify.register 注册的插件若声明 2 个形参且不返回 Promise，avvio 会按回调式等待 done()；这里必须是 async。
export async function registerAccountRoutes(app: FastifyInstance, deps: AccountRouteDeps) {
  app.addHook('preHandler', authenticate);

  app.patch('/profile', async (req: FastifyRequest, reply: FastifyReply) => {
    const userId = req.auth?.user?.id;
    if (!userId || userId === 'api-key') {
      return reply.code(403).send({ error: 'Forbidden', code: 'LOGIN_REQUIRED', message: '请用登录账号使用此功能' });
    }
    let name: string;
    try {
      ({ name } = z.object({ name: z.string().trim().min(1).max(40) }).strict().parse(req.body));
    } catch {
      return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_NAME', message: '昵称需为 1–40 个字符' });
    }
    const row = (
      await deps.db.query(
        `UPDATE users SET name=$2, updated_at=NOW() WHERE id=$1 RETURNING id, name, created_at, updated_at`,
        [userId, name],
      )
    ).rows[0] as { id: string; name: string; created_at: string; updated_at: string } | undefined;
    if (!row) return reply.code(404).send({ error: 'Not Found', code: 'USER_NOT_FOUND', message: '账号不存在' });
    reply.header('cache-control', 'no-store');
    return { data: { id: row.id, name: row.name }, meta: buildViewMeta([row]) };
  });
}
