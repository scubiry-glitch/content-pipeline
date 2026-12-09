// ADR-007 G0.1 · mn_runs 写入的跨模块公开入口
//
// 契约（module-contracts 规则 2）：其它模块不得用 SQL 字面量写 mn_runs。
// CEO 的 balcony / war-room 需要「认领自己的行 + 入队」在一条语句里原子完成，
// 所以这里只拥有 INSERT INTO mn_runs ... SELECT ... FROM claimed 这一半；
// 调用方提供 `WITH claimed AS (... RETURNING workspace_id, ...)`，列按别名引用（见 CeoRunInsertSource）。

export interface CeoRunInsertSource {
  /** claimed 中：scope_kind 列的 SQL 表达式（可引用 scope_id） */
  scopeKindExpr: string;
  /** claimed 中：scope_id 列名，库级任务传 NULL 字面量 */
  scopeIdExpr: string;
  /** claimed 中：metadata 的 jsonb_build_object(...) 表达式，可引用 claimed 的列 */
  metadataExpr: string;
}

/** 调用方参数里 target_worker 的占位序号（例如 '$3'） */
export function ceoRunInsertFromClaimed(
  source: CeoRunInsertSource,
  axis: string,
  runIdParam: string,
  targetWorkerParam: string,
): string {
  return `INSERT INTO mn_runs (id,module,axis,scope_kind,scope_id,workspace_id,state,triggered_by,preset,sub_dims,metadata,target_worker)
       SELECT ${runIdParam}::uuid,'ceo','${axis}',${source.scopeKindExpr},${source.scopeIdExpr},workspace_id,'queued','manual','lite','{}',
              ${source.metadataExpr},${targetWorkerParam}
         FROM claimed RETURNING id`;
}
