import { describe, expect, it, vi } from 'vitest';
vi.mock('node:child_process', () => ({ execFile: vi.fn((_f, _args, _opts, cb) => cb(null, { stdout: JSON.stringify({ observedAt: 'now', tasks: [], receipts: [], errors: [] }) })) }));
import { readExternalSchedules } from '../../../src/kernel/operations/externalSchedules.js';
describe('external schedules', () => {
  it('returns sanitized metadata from the read-only collector', async () => {
    expect(await readExternalSchedules()).toMatchObject({ tasks: [], receipts: [], errors: [] });
  });
});
