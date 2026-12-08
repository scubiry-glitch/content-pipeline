// api/src/modules/ceo/planning/goalBoard.ts
// A5.2 CEO 规划台目标看板与全局聚合读取器（严格只经 App 2 content-library/index 公开接口读取）
import {
  readCeoGoalBoardAndAggregate,
  type CeoGoalBoardAggregate,
} from '../../content-library/index.js';
import type { DatabaseAdapter } from '../types.js';

export type { CeoGoalBoardAggregate };

export async function getCeoPlanningGoalBoard(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { scopeId?: string | null } = {},
  reader: typeof readCeoGoalBoardAndAggregate = readCeoGoalBoardAndAggregate,
): Promise<CeoGoalBoardAggregate> {
  if (!workspaceId) {
    return {
      goalBoard: [],
      unresolvedTensions: [],
      pendingFactChecks: [],
      summary: {
        totalLines: 0,
        confirmedGoals: 0,
        linesWithRisks: 0,
        unresolvedTensionCount: 0,
        pendingFactCheckCount: 0,
      },
      meta: {
        source: 'unknown',
        freshness: null,
        display_state: 'empty',
        proposed_relation_count: 0,
      },
    };
  }
  return reader(db, workspaceId, opts);
}
