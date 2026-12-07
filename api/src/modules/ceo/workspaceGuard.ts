// CEO 模块 workspace 守卫（ADR-006 P1.1：复用 kernel/workspace/createWorkspaceGuard）
import { createWorkspaceGuard } from '../../kernel/workspace/index.js';

const CEO_COLLECTION_TABLE: Record<string, string> = {
  runs: 'mn_runs',
  lines: 'ceo_strategic_lines',
  directors: 'ceo_directors',
  concerns: 'ceo_director_concerns',
  stakeholders: 'ceo_stakeholders',
  sandbox: 'ceo_sandbox_runs',
  people: 'mn_people',
};

export const ceoWorkspaceGuard = createWorkspaceGuard({
  collectionTable: CEO_COLLECTION_TABLE,
});
