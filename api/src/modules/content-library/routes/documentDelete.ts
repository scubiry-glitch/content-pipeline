// DELETE /documents/:id — 软删除文档节点。
// 文档节点就是 assets 表里 source_kind 非 discussion 的记录；知识库各投影读取时已过滤 is_deleted，
// 所以这里只打标记（is_deleted / deleted_at / deleted_by），不级联删除派生行，数据保留以便恢复。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { inKnowledgeWorkspace } from './knowledge.js';

export function registerDocumentDelete(app: FastifyInstance) {
  app.delete('/documents/:id', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const { id } = z.object({ id: z.string().min(1).max(500) }).parse(req.params);
      const deletedBy = req.auth?.user?.email ?? req.auth?.user?.id ?? null;
      const { rows } = await db.query(
        `UPDATE assets a SET is_deleted=true, deleted_at=NOW(), deleted_by=$3
          WHERE a.workspace_id=$1 AND a.id=$2 AND a.is_deleted IS NOT TRUE
            AND a.source_kind IS DISTINCT FROM 'discussion'
          RETURNING a.id, a.created_at, a.updated_at`,
        [ws, id, deletedBy],
      );
      const row = rows[0] as { id: string; created_at: string; updated_at: string } | undefined;
      return row && { data: { id: row.id, deleted: true }, meta: buildViewMeta([row]) };
    }),
  );
}
