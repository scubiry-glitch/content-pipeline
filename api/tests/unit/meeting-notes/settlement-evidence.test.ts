import { it, expect } from 'vitest';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
const scope = {
  id: 'a',
  kind: 'project' as const,
  status: 'active',
  name: '渠道清算',
  description: '资金管理、分账、收款和结算',
};
function run(title: string, text: string, agenda: string[] = [], scopes = [scope], project?: string) {
  const row = {
    id: 'm',
    date: null,
    title,
    text,
    names: project ? [{ kind: 'project' as const, name: project }] : [],
  };
  return planTags([row], [], scopes, [], new Map([['m', agenda]]))
    .filter((t) => t.kind === 'project')
    .map((t) => t.id);
}
const commission =
  '与代理商合作。合同合作已确认。签约提成按季核对。渠道提成要公示。代理提成按量算。按贡献支付佣金。';
const advance = '合作方式已定。渠道合作谈判。流动资金需求明确。资金缺口待核对。公司先垫付资金。自有资金按月归还。';
const share =
  '合作条款待定。双方合作开展。已申请资金。资金安排待定。资金到账后付款。利润分成按期走。投资人参与分成。合作方如何分成。';
it('业务标题或议程与正文独立印证渠道分佣、垫款或资金调拨', () => {
  expect(run('渠道分佣复盘', commission)).toEqual(['a']);
  expect(run('经销商沟通', advance, ['首批垫款方案'])).toEqual(['a']);
  expect(run('跨区调拨讨论', share)).toEqual(['a']);
});
it('弱证据、内部人事、否定、外部项目和竞争分组不触发', () => {
  expect(run('周会', commission)).toEqual([]);
  expect(run('内部薪酬分佣', commission)).toEqual([]);
  expect(run('渠道分佣', commission + '不涉及分账。')).toEqual([]);
  expect(run('资金调拨', '资金周转。'.repeat(10))).toEqual([]);
  expect(run('预算核对', advance, ['例如垫款'])).toEqual([]);
  expect(run('分佣核对', commission + '项目：星河项目')).toEqual([]);
  expect(run('分佣核对', commission, [], [scope, { ...scope, id: 'b', name: '代收' }])).toEqual([]);
  expect(run('分佣核对', commission, [], [{ ...scope, description: '资金预算' }])).toEqual([]);
  expect(run('分佣核对', commission + '远方项目发起。远方项目验收。', [], [scope], '远方项目')).toEqual([]);
});
it('项目改名后仍能从说明识别，明确其他归属、纯举例和非资金调拨不得补接', () => {
  const renamed = { ...scope, name: '联营计划', description: '伙伴分润与资金清算' };
  expect(run('渠道佣金分配', commission, [], [renamed])).toEqual(['a']);
  expect(run('门店分佣', commission + '归属远山项目。', [], [renamed], '远山项目')).toEqual([]);
  expect(run('物资调拨', share, [], [renamed])).toEqual([]);
  expect(run('临时调剂', share + '本次不涉及调剂。', [], [renamed])).toEqual([]);
  expect(run('代垫评审', advance, ['备选垫资'], [renamed])).toEqual([]);
  expect(run('分佣方案', commission, [], [{ ...renamed, status: 'archived' }])).toEqual([]);
});
