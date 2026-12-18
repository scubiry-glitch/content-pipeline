import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { registerAccountSlots } from '../../../src/kernel/operations/accountSlots.js';
import { withRunArchive } from '../../../src/lib/archiveBatch.js';
import { registerMeetingExchange } from '../../../src/providers/meetingExchange.js';
import { withStagedWorkspace } from '../../../src/modules/meeting-notes/runs/staged/meetingExchange.js';
import { stageCheckpoint } from '../../../src/modules/meeting-notes/runs/staged/checkpoint.js';
import { persistQualityGate, type QualityGateResult } from '../../../src/modules/meeting-notes/runs/staged/qualityGate.js';
import { storeMandates } from '../../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import { mergeStagedMetadata, writeQualityReport } from '../../../src/modules/meeting-notes/runs/staged/stagedRunner.js';
import type { MeetingNotesDeps } from '../../../src/modules/meeting-notes/types.js';
import type { QualityReport } from '../../../src/modules/meeting-notes/runs/staged/stage4.js';

vi.mock('../../../src/modules/run-routing/index.js', () => ({
  workerAcceptsModule: () => true, getWorkerId: () => 'laptop-worker',
}));

afterEach(() => vi.unstubAllEnvs());

it('protects every staged run write with the exchange lease and keeps the old unbound path available', async () => {
  const runId = randomUUID(), workspaceId = randomUUID(), meetingId = randomUUID(), workerId = randomUUID();
  const query = vi.fn(async (_sql: string, _args: unknown[] = []) => ({ rows: [] }));
  const deps = { db: { query } } as unknown as MeetingNotesDeps;
  const write = async () => {
    await mergeStagedMetadata(deps, runId, {});
    await writeQualityReport(deps, runId, {} as QualityReport);
    await stageCheckpoint(deps.db, workspaceId, runId, '')!.put('stage', {});
    await storeMandates(deps.db, { workspace: workspaceId, meeting: meetingId }, runId,
      { source: 'a'.repeat(64), items: [], version: 1 });
    await persistQualityGate(deps.db, { workspaceId, meetingId, runId, pageVersion: null } as QualityGateResult);
  };
  await write();
  expect(query.mock.calls).toHaveLength(5);
  expect(query.mock.calls.every(([sql]) => !sql.includes('worker_id'))).toBe(true);
  query.mockClear();
  const node = 'laptop-worker';
  for (const [name, value] of Object.entries({
    WORKER_ID: 'local-mac', WORKER_EXCHANGE_TARGET: node, MN_MODEL_ACCOUNT: 'bella', MN_STAGED_LLM: 'claude-cli',
    MEETING_EXCHANGE_APPROVED_BY: 'fixture', MN_STAGED_CLAUDE_MODEL: 'glm-5.3-flash', ANTHROPIC_BASE_URL: 'https://bella-openapi.ke.com',
  })) vi.stubEnv(name, value);
  registerAccountSlots({ connect: vi.fn() }, 'bella', 1, { master: randomBytes(32), baseUrl: '' });
  const unregister = registerMeetingExchange({ worker: node, request: vi.fn() });
  try {
    await withRunArchive({ runId }, () => withStagedWorkspace({
      runId, workspaceId, meetingId, workerId, node, instance: randomUUID(),
    }, write));
    expect(query.mock.calls).toHaveLength(5);
    for (const [sql, args] of query.mock.calls) {
      expect(sql).toMatch(/state\s*=\s*'running'/);
      expect(sql).toContain('worker_id=$' + args.length);
      expect(args.at(-1)).toBe(workerId);
    }
  } finally { unregister(); }
});
