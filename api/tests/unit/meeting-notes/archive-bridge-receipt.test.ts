import { expect, it, vi } from 'vitest';
const { readFile } = vi.hoisted(() => ({ readFile: vi.fn() }));
vi.mock('node:fs/promises', () => ({ readFile }));
import { readMeetingBridge } from '../../../src/modules/meeting-notes/ingest/archiveOverview.js';
it('does not claim a new source is configured using a legacy-only receipt', async () => {
  readFile.mockResolvedValue(JSON.stringify({ apply: true, at: '2026-12-11', counts: { '98wiki': {} } }));
  expect((await readMeetingBridge('public-affairs')).state).toBe('unconfigured');
});
it('records a successfully scanned empty public-affairs source', async () => {
  readFile.mockResolvedValue(JSON.stringify({ apply: true, at: '2026-12-11', counts: { 'public-affairs': {} } }));
  expect((await readMeetingBridge('public-affairs')).state).toBe('configured');
});
