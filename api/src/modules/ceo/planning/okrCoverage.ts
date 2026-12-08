// api/src/modules/ceo/planning/okrCoverage.ts
// A5.1 CEO OKR 覆盖度与概念锚定门面（严格只通过 App 2 content-library/index 公开接口访问）
import {
  importOkrConfig,
  readCeoOkrCoverage,
  setOkrPreferredLine,
  type CeoOkrCoverageResponse,
  type ImportOkrConfigResult,
  type OkrKrConfig,
} from '../../content-library/index.js';
import type { DatabaseAdapter } from '../types.js';

export type { CeoOkrCoverageResponse, ImportOkrConfigResult, OkrKrConfig };

export async function getCeoOkrCoverage(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { scopeId?: string | null } = {},
  reader: typeof readCeoOkrCoverage = readCeoOkrCoverage,
): Promise<CeoOkrCoverageResponse> {
  if (!workspaceId) {
    return {
      objectives: [],
      needsEvidenceKrs: [],
      summary: {
        totalObjectives: 0,
        totalKrs: 0,
        coveredKrs: 0,
        weakKrs: 0,
        uncoveredKrs: 0,
        coveragePct: 0,
        needsEvidenceCount: 0,
      },
      availableLines: [],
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

export async function saveCeoOkrConfig(
  db: DatabaseAdapter,
  workspaceId: string,
  items: readonly OkrKrConfig[],
  importer: typeof importOkrConfig = importOkrConfig,
): Promise<ImportOkrConfigResult> {
  return importer(db, workspaceId, items);
}

export async function setCeoOkrPreferredLine(
  db: DatabaseAdapter,
  workspaceId: string,
  krId: string,
  preferredLineKey: string | null,
  updater: typeof setOkrPreferredLine = setOkrPreferredLine,
): Promise<{ id: string; preferredLineKey: string | null } | null> {
  return updater(db, workspaceId, krId, preferredLineKey);
}
