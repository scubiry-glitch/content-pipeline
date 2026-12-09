import { describe, it, expect } from 'vitest';
import { ceoRunInsertFromClaimed } from '../../../src/modules/meeting-notes/runs/ceoRunInsert.js';

const base = { scopeKindExpr: "'library'", metadataExpr: "jsonb_build_object('a',1)" };

describe('ceoRunInsertFromClaimed (ADR-007 G0.1)', () => {
  it('生成指向 claimed 的 mn_runs INSERT，列与原字面量一致', () => {
    const sql = ceoRunInsertFromClaimed({ ...base, scopeIdExpr: 'NULL' }, 'balcony-prompt', '$4', '$3');
    expect(sql).toMatch(
      /^INSERT INTO mn_runs \(id,module,axis,scope_kind,scope_id,workspace_id,state,triggered_by,preset,sub_dims,metadata,target_worker\)\s+/,
    );
    expect(sql).toMatch(
      /SELECT \$4::uuid,'ceo','balcony-prompt','library',NULL,workspace_id,'queued','manual','lite','\{\}',\s+jsonb_build_object\('a',1\),\$3\s+FROM claimed RETURNING id$/,
    );
  });

  it('项目任务引用 claimed.scope_id 作为 scope_id', () => {
    const sql = ceoRunInsertFromClaimed({ ...base, scopeIdExpr: 'scope_id' }, 'warroom-sandbox', '$2', '$3');
    expect(sql).toContain("'warroom-sandbox','library',scope_id,workspace_id,'queued'");
  });
});
