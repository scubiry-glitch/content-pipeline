import { expect, it, vi } from 'vitest';
import { sourceTitles } from '../../../src/modules/meeting-notes/scope/reviewRead.js';

it('只批量查询同工作区可见的关联会议，排除本场、重复和空标题', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [{ id: 'a', title: '  周会  ' }, { id: 'b', title: ' ' }] });
  expect(await sourceTitles({ query }, 'ws', 'm', ['m'])).toEqual({});
  expect(query).not.toHaveBeenCalled();
  expect(await sourceTitles({ query }, 'ws', 'm', ['m', 'a', 'b', 'a'])).toEqual({ a: '周会' });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('v.workspace_id=$1'), ['ws', ['a', 'b']]);
  expect(query.mock.calls[0][0]).toContain('a.is_hidden IS NOT TRUE');
});
