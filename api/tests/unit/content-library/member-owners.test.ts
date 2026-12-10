import { expect, it } from 'vitest';
import { loadMemberOwners, memberOwnerIndex, ownerDisplayName } from '../../../src/modules/content-library/views/memberOwners.js';
import type { StorylineQueryClient } from '../../../src/modules/content-library/storylines/repository.js';

const key = (kind: string, id: string) => JSON.stringify([kind, id]);

it('ownerDisplayName：裸说话人占位不算具名责任人；占位后带角色说明的只留后半段', () => {
  expect(ownerDisplayName('赵一濛')).toBe('赵一濛');
  expect(ownerDisplayName('  王五 ')).toBe('王五');
  expect(ownerDisplayName('说话人4')).toBe('');
  expect(ownerDisplayName('说话人 2')).toBe('');
  expect(ownerDisplayName('未具名')).toBe('');
  expect(ownerDisplayName('')).toBe('');
  expect(ownerDisplayName('说话人1 → GR/美租/金融战略负责人')).toBe('GR/美租/金融战略负责人');
  expect(ownerDisplayName('说话人B')).toBe('');
  expect(ownerDisplayName('说话人B → 产品负责人')).toBe('产品负责人');
});

it('ownerDisplayName：会议室、纪要章节标题这类误抽的非人名不算责任人', () => {
  expect(ownerDisplayName('上海-四方城-6层-会议室606')).toBe('');
  expect(ownerDisplayName('第十二部分')).toBe('');
  expect(ownerDisplayName('第二部分')).toBe('');
  expect(ownerDisplayName('第3节')).toBe('');
  // 带「部分」字样的真名字不误伤
  expect(ownerDisplayName('第一负责人')).toBe('第一负责人');
  expect(ownerDisplayName('David')).toBe('David');
});

it('memberOwnerIndex：会议问题取问题责任人，会议承诺取承诺人；文档、决议等没有责任人，不按 id 误配', () => {
  const members = [
    { kind: 'meeting_question', id: 'q1' },
    { kind: 'meeting_question', id: 'q2' },
    { kind: 'document', id: 'd1' },
    { kind: 'meeting_signal', id: 's1', signalType: 'commitment' },
    { kind: 'meeting_signal', id: 's2', signalType: 'decision' },
  ];
  const index = memberOwnerIndex(members, {
    questions: [
      { id: 'q1', owner_name: '赵一濛' },
      { id: 'q2', owner_name: '说话人4' },
      { id: 'q-other', owner_name: '不在线上的人' },
    ],
    commitments: [
      { id: 's1', owner_name: ' 王五 ' },
      { id: 's2', owner_name: '提议人' },
    ],
  });
  expect(index.get(key('meeting_question', 'q1'))).toEqual({ ownerName: '赵一濛' });
  expect(index.has(key('meeting_question', 'q2'))).toBe(false);
  expect(index.has(key('document', 'd1'))).toBe(false);
  expect(index.get(key('meeting_signal', 's1'))).toEqual({ ownerName: '王五' });
  expect(index.has(key('meeting_signal', 's2'))).toBe(false);
});

it('loadMemberOwners：先确认表已就绪；只查线上的会议问题和会议承诺，承诺经会议限定到本工作区', async () => {
  const calls: Array<[string, unknown[]]> = [];
  const db: StorylineQueryClient = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push([sql, params ?? []]);
      if (sql.includes('to_regclass')) return { rows: [{ ledger: true, commitments: true, meetings: true }] };
      if (sql.includes('v_question_ledger')) return { rows: [{ id: 'q1', owner_name: '赵一濛' }] };
      if (sql.includes('mn_commitments')) return { rows: [{ id: 's1', owner_name: '王五' }] };
      throw new Error(`不应出现的查询：${sql}`);
    },
  } as unknown as StorylineQueryClient;
  const index = await loadMemberOwners(db, 'ws-1', [
    { kind: 'meeting_question', id: 'q1', signalType: null },
    { kind: 'meeting_question', id: 'q2', signalType: null },
    { kind: 'meeting_signal', id: 's1', signalType: 'commitment' },
    { kind: 'meeting_signal', id: 's2', signalType: 'decision' },
    { kind: 'document', id: 'd1' },
  ]);
  expect(calls).toHaveLength(3);
  expect(calls[1][1]).toEqual(['ws-1', ['q1', 'q2']]);
  expect(calls[1][0]).toContain('q.workspace_id=$1');
  expect(calls[2][0]).toContain('v_mn_meeting');
  expect(calls[2][1]).toEqual(['ws-1', ['s1']]);
  expect(index.get(key('meeting_question', 'q1'))).toEqual({ ownerName: '赵一濛' });
  expect(index.get(key('meeting_signal', 's1'))).toEqual({ ownerName: '王五' });
});

it('loadMemberOwners：表未就绪时只做一次探测、不查数据，返回空索引，线详情照常返回', async () => {
  let queries = 0;
  const db: StorylineQueryClient = {
    query: async () => {
      queries += 1;
      return { rows: [{ ledger: true, commitments: false, meetings: true }] };
    },
  } as unknown as StorylineQueryClient;
  const index = await loadMemberOwners(db, 'ws-1', [
    { kind: 'meeting_question', id: 'q1', signalType: null },
    { kind: 'meeting_signal', id: 's1', signalType: 'commitment' },
  ]);
  // 承诺表未就绪：承诺不查；线上没有会议问题以外的成员时不发空查询
  expect(queries).toBe(2);
  expect(index.get(key('meeting_question', 'q1'))).toBeUndefined();
  expect(index.has(key('meeting_signal', 's1'))).toBe(false);
});
