// 旧题重开验收：续记/淘汰线索必须引用晚于原处置时点的新证据，才能重新入选。
// 换标题、泛写增量、假称已有结果但只引旧材料，都必须拦下；
// 同时保留有真实新增证据的正向对照，防止靠"一律拒绝旧题"做绿。
// 全部证据为合成数据；失败即表示与编辑部验收规则不一致。
import { describe, expect, it } from 'vitest';
import { filterTopics } from '../../src/modules/research-products/composition.js';
import {
  gateNames,
  initialProducts,
  type Evidence,
} from '../../src/modules/research-products/contracts.js';
import { collectDismissedTopics, type Run } from '../../src/modules/research-products/store.js';

const oldId = 'b2e2ed04-1111-4000-8000-000000000009';
const newId = 'b2e2ed04-2222-4000-8000-000000000009';

const gates = Object.fromEntries(
  gateNames.map((g) => [g, { status: 'pass', reason: '模拟候选生成器自评' }]),
);

const editions = [
  {
    workspace: '98wiki',
    oldTitle: '南京经纪机构接入佣金监管',
    retitled: '南京门店开始托管中介费后有多少客户使用',
    mechanism: '经纪机构接入后客户是否实际选择监管',
    gap: '缺具备资格的签约笔数与实际使用笔数',
    oldFact: '模拟公告仅披露头部机构接入',
    newFact: '模拟同一期间连续签约的100笔合资格合同中有40笔选择监管',
    decision: '判断是否优先调整合同签署时的选项告知',
  },
  {
    workspace: '99wiki',
    oldTitle: '江苏银行北京地区长期定存降息',
    retitled: '北京网点下调长期储蓄利率后到期资金去了哪里',
    mechanism: '存款到期资金是否实际外流',
    gap: '缺到期本金与同一批资金的留存及转出分项',
    oldFact: '模拟公告仅披露地区定存报价下降',
    newFact: '模拟同一批到期本金100万元中，30日后80万元仍为存款，20万元已核实转出',
    decision: '决定是否提高到期存款补充资金的预算',
  },
];

function evidenceItem(id: string, day: string, fact: string): Evidence {
  return {
    id,
    sourceId: id,
    title: '模拟原文',
    quote: fact,
    locator: '模拟原文第1段',
    figure: '',
    basis: '',
    digest: id,
    verification: 'single',
    confidentiality: 'public',
    channel: '',
    origin: '模拟归档 ' + id,
    sourceUrl: 'https://example.test/' + id,
    observedAt: '2026-12-' + day + 'T05:00:00+08:00',
  };
}

for (const e of editions) {
  describe(e.workspace, () => {
    const evidence = [evidenceItem(oldId, '07', e.oldFact), evidenceItem(newId, '09', e.newFact)];
    const run = {
      issue_date: '2026-12-09',
      input: {
        config: initialProducts(e.workspace as '98wiki' | '99wiki').learning!,
        history: [],
        evidence,
        dismissedTopics: [{ title: e.oldTitle, date: '2026-12-08', reason: e.gap }],
      },
    } as unknown as Run;
    const base = {
      title: e.oldTitle,
      key: e.oldTitle,
      tier: '加速趋势',
      mechanism: e.mechanism,
      action: e.decision,
      responsible: '模拟业务团队',
      gates,
      incremental: '',
      evidenceIds: [oldId],
      scores: { density: 2, momentum: 6, importance: 8, actionability: 7, weighted: 6.2 },
      density: { N: 1, S: 1, L: 0, R: 0 },
    };
    const cases = [
      { name: '旧题只有旧证据', accept: false, changes: {} },
      { name: '换标题和题目标识但仍只引用旧材料', accept: false, changes: { title: e.retitled, key: e.retitled } },
      { name: '只填写泛化增量', accept: false, changes: { incremental: '将进一步研究实际业务变化' } },
      { name: '声称取得结果但仍只引用旧公告', accept: false, changes: { incremental: e.newFact } },
      {
        name: '取得并引用能回答原缺口的新增数据',
        accept: true,
        changes: { incremental: e.newFact, evidenceIds: [oldId, newId] },
      },
    ];
    for (const c of cases) {
      it(c.name, () => {
        const result = filterTopics(run, { topics: [{ ...base, ...c.changes }], rejected: [] });
        expect(result.topics.length).toBe(c.accept ? 1 : 0);
        if (!c.accept) {
          const record = result.rejected.at(-1);
          expect(record?.title).toBe((c.changes.title as string) ?? e.oldTitle);
          expect(record?.reason.trim()).not.toBe('');
        }
      });
    }
  });
}

describe('collectDismissedTopics', () => {
  it('跳过同日层级名额溢出和内部记录，保留真实淘汰原因', () => {
    const out = collectDismissedTopics([
      {
        day: '2026-12-10',
        result: {
          rejected: [
            { title: '名额溢出新', reason: '本期该层级名额已满，留待后续观察' },
            { title: '名额溢出旧', reason: '本期该机制或层级已入选' },
            { title: '内部条目', reason: '内部席位已满', internal: true },
            { title: '真实淘汰', reason: 'T3 双维信号不足，保留观察', mechanism: '同机制' },
          ],
        },
      },
    ]);
    expect(out).toEqual([
      { title: '真实淘汰', reason: 'T3 双维信号不足，保留观察', date: '2026-12-10', mechanism: '同机制' },
    ]);
  });
});
