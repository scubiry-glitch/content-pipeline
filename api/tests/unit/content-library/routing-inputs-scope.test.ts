import { expect, it } from 'vitest';
import { loadRoutingInputs } from '../../../src/modules/content-library/storylines/routingInputs.js';

const configRow = {
  external_id: 'r1',
  data: { subjectsAny: ['保租房'], matchAny: [], priority: 90 },
  topic_id: 't1',
  label: '保租房进展',
  subject_id: 's1',
  subject: '保租房',
};

function fakeDb(questions: unknown[], aliases: Array<{ alias: string; name: string }> = []) {
  return {
    query: async (sql: string) => {
      if (sql.includes('FROM content_dashboard_config')) return { rows: [configRow] };
      if (sql.includes('kernel_registry_aliases')) return { rows: [{id:'s1',name:'保租房',alias:'保租房'},...aliases.map(a=>({...a,id:a.name==='保租房'?'s1':'s2'}))] };
      if (sql.includes('FROM workspaces')) return { rows: [{ enabled: false }] };
      if (sql.includes('FROM v_question_ledger')) return { rows: questions };
      throw new Error('unexpected query: ' + sql);
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

const question = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: '租金定价怎么定',
  meeting: '周会',
  at: '2026-01-01T00:00:00.000Z',
  scopes: [],
  ...over,
});

const subjectsOf = async (db: unknown, id: string) =>
  (await loadRoutingInputs(db as never, 'ws', null, ['meeting_question'])).candidates.find((c) => c.id === id)!.subjects;

it('问题标题与会议名都不含主体名时，用所属主题 scope 名称补出主体', async () => {
  const db = fakeDb([question('q1', { scopes: ['保租房'] }), question('q2')]);
  expect(await subjectsOf(db, 'q1')).toEqual(['保租房']);
  expect(await subjectsOf(db, 'q2')).toEqual([]);
});

it('scope 名称命中已确认别名时归到规范主体名', async () => {
  const db = fakeDb([question('q1', { scopes: ['南京保租房'] })], [{ alias: '南京保租房', name: '保租房' }]);
  expect(await subjectsOf(db, 'q1')).toEqual(['保租房']);
});

it('scope 名称命中歧义别名时不补主体，留在复核队列', async () => {
  const db = fakeDb([question('q1', { scopes: ['集团'] })], [
    { alias: '集团', name: '保租房' },
    { alias: '集团', name: '银行' },
  ]);
  expect(await subjectsOf(db, 'q1')).toEqual([]);
});

it('scope 名称子查询只取项目与相关方：旧主题容器（kind=topic）不参与主体补全', async () => {
  const seen: string[] = [];
  const inner = fakeDb([]);
  const db = {
    query: async (sql: string) => {
      seen.push(sql);
      return inner.query(sql);
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  await loadRoutingInputs(db as never, 'ws', null, ['meeting_question']);
  const sql = seen.find((s) => s.includes('FROM v_question_ledger'));
  expect(sql).toMatch(/FROM mn_scopes s[^;]*s\.kind\s+IN\s*\(\s*'project'\s*,\s*'client'\s*\)/);
});

it('不回归：标题里本来就有主体名的问题照常解析；scopes 缺失或非数组不报错', async () => {
  const db = fakeDb([
    question('q1', { title: '保租房租金定价怎么定' }),
    question('q2', { scopes: null }),
    question('q3', { scopes: '保租房' }),
  ]);
  expect(await subjectsOf(db, 'q1')).toEqual(['保租房']);
  expect(await subjectsOf(db, 'q2')).toEqual([]);
  expect(await subjectsOf(db, 'q3')).toEqual([]);
});
