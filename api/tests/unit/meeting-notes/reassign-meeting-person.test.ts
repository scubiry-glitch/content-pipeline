import { expect, it, vi } from 'vitest';
import { reassignMeetingPerson } from '../../../src/modules/meeting-notes/review/reassignMeetingPerson.js';

it('scopes consensus-side references through their parent item because sides have no meeting_id', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith('UPDATE mn_consensus_sides') && !/EXISTS[\s\S]*mn_consensus_items/u.test(sql)) {
      throw new Error('column meeting_id does not exist');
    }
    return { rows: [], rowCount: sql.startsWith('UPDATE mn_consensus_sides') ? 1 : 0 };
  });
  const results = await reassignMeetingPerson({ query }, 'meeting-A', 'from-person', 'to-person');
  expect(results.find(r => r.table === 'mn_consensus_sides')?.reassigned).toBe(1);
  const side = query.mock.calls.find(([sql]) => sql.startsWith('UPDATE mn_consensus_sides'))![0];
  expect(side).toContain('item.meeting_id = $3');
  expect(side).toContain('item.id = mn_consensus_sides.item_id');
  expect(side).toContain('item.workspace_id = mn_consensus_sides.workspace_id');
});
