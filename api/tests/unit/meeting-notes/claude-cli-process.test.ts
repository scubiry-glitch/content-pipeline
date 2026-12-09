import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { runClaudeCliMode } from '../../../src/modules/meeting-notes/runs/legacy/claudeCliRunner.js';
import type { MeetingNotesDeps } from '../../../src/modules/meeting-notes/types.js';

it('records stderr and exit code when the CLI exits before the PID write completes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mn-cli-test-'));
  const executable = join(dir, 'test-cli');
  const runId = randomUUID();
  const recordCliRaw = vi.fn(async () => {});
  try {
    await writeFile(executable, '#!/bin/sh\necho fixture-error >&2\nexit 7\n', { mode: 0o700 });
    vi.stubEnv('CLAUDE_CLI_BIN', executable);
    const query = vi.fn(async () => {
      await delay(250);
      return { rows: [] };
    });
    await expect(runClaudeCliMode(
      { db: { query } } as unknown as MeetingNotesDeps,
      { runId, meetingId: runId, assetId: runId },
      {
        promptKind: 'scope', prebuiltPrompt: 'fixture', meetingTitle: '', meetingKind: null,
        expertRoles: null, expertSnapshots: new Map(), preset: 'standard', decoratorChain: [],
        scopeConfig: null, participantsFromParse: [], transientRetriesLeft: 0,
      },
      { writeStep: async () => {}, bumpUsage: () => {}, recordCliRaw },
    )).rejects.toThrow('claude CLI exit 7: fixture-error');
    expect(query).toHaveBeenCalledOnce();
    expect(recordCliRaw).toHaveBeenCalledWith('fixture-error\n');
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
