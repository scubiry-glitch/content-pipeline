import { expect, it } from 'vitest';
import { getAtlasTensionGrid } from '../../../src/modules/ceo/rooms/compass/atlasEvidence.js';

it('跨会议参与人不采用章节标题或本地说话人编号', async () => {
  const rows = ['赵一濛', '说话人 1', '第八部分', '会议地点'].map(personName => ({ personName }));
  const db = { query: async () => ({ rows }) };
  expect((await getAtlasTensionGrid(db, null)).cells).toEqual([{ personName: '赵一濛' }]);
});
