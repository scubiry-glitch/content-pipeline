import { describe, expect, it, vi } from 'vitest';
import { buildArchiveOverview } from '../../../src/modules/meeting-notes/ingest/archiveOverview.js';

describe('meeting archive overview', () => {
  it('keeps unavailable local evidence unknown and reports the missing bridge', async () => {
    const query = vi.fn();
    const result = await buildArchiveOverview({ query }, 'ws', { available: false, error: '读取失败' });
    expect(result.local.available).toBe(false);
    expect(result.bridge.state).toBe('unconfigured');
    expect(query).not.toHaveBeenCalled();
    expect(result.meta.display_state).toBe('degraded');
  });
  it('filters meeting data by workspace and keeps local inventory separate', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'm1', title: '测试', state: 'succeeded' }] });
    const local = { available: true as const, files: 4, pending: 1, retrying: 1, baseline: 2, accepted: 1, reused: 1, meetingIds: ['m1'], updatedAt: null };
    const result = await buildArchiveOverview({ query }, 'ws', local);
    expect(query.mock.calls[0][0]).toContain('a.workspace_id = $1');
    expect(query.mock.calls[0][1]).toEqual(['ws', ['m1']]);
    expect(result.meetings).toHaveLength(1);
    expect(result.local).not.toHaveProperty('meetingIds');
    expect(result.local.files).toBe(4);
  });
});
