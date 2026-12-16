// Offline controls, independent of workspace labels.
import { classifyClients } from '../../src/modules/meeting-notes/scope/clientHierarchy.js';
import { hierarchyReport } from './meeting-hierarchy.js';
import { localEvidenceJudge } from './scope-judgment.js';
const examples = [
  ['云石物流', '向云石物流交付装卸计划', '明天我们会把装卸计划发给云石物流。', true],
  ['星桥银行', '在星桥银行安装门禁系统', '星桥银行这套门禁系统定了，由我们装。', true],
  ['临江电力', '与临江电力对接变电设备检修', '临江电力答应周五配合检修变电设备。', true],
  ['南川食品', '南川食品本周提交配料清单', '周三南川食品会提交配料清单。', true],
  ['银行', '为银行客户更新对账模块', '我们决定为银行客户上线新的对账模块。', true],
  ['企业', '本季度向签约企业提供供应链培训', '第一批签约企业下周就接受供应链培训。', true],
  ['星桥银行', '本周安装新的门禁系统', '上次星桥银行的门禁系统是其他团队装的。', false],
  ['临江电力', '检修变电设备', '临江电力这次不参加变电设备检修。', false],
  ['云石物流', '安排货车进场', '货车经过云石物流门前时注意转弯。', false],
  ['南川食品', '核对食品配料清单', '南川食品的清单只能当参考。', false],
  ['公司', '公司按期完成测绘报告', '我们公司一定要把测绘报告做完。', false],
  ['银行', '完成贷款业务培训', '能否去银行做贷款业务培训还没定。', false],
] as const;
const root = process.argv[2];
if (!root) throw Error('offline model directory required');
async function main() {
  const result = await localEvidenceJudge(
    root,
    examples.map(([目标, 行动, 原话]) => ({
      目标,
      层级: 目标.length === 2 ? '业务类别' : '具体机构',
      行动,
      原话,
    })),
    'client',
  );
  if (result.length !== examples.length) throw Error('invalid case count');
  const counts = { accepted: 0, missed: 0, falsePositive: 0, rejected: 0 };
  result.forEach(
    (v, i) =>
      counts[
        examples[i][3] ? (v === 'Y' ? 'accepted' : 'missed') : v === 'Y' ? 'falsePositive' : 'rejected'
      ]++,
  );
  // Confirm the final gate on the same examples. The first counter is kept
  // separately so that a category false positive is still visible.
  const names = [...new Set(examples.map((e) => e[0] as string))];
  const scopes = names.map((name) => ({ id: name, kind: 'client' as const, name, status: 'active' }));
  const parents = new Map<string, string>();
  for (const name of names.filter((n) => n.length === 2)) {
    const id = '示范' + name;
    scopes.push({ id, name: id, kind: 'client', status: 'active' });
    parents.set(id, name);
  }
  const docs = examples.map(([name, action, text], i) => ({
    id: String(i),
    workspace: 'w',
    when: '1',
    title: name + '交付会议',
    goals: [],
    text,
    nodes: [{ key: 'c' + i, kind: 'mn.commitment', sourceText: action, text: action }],
    links: new Set<string>(),
  }));
  const tree = await classifyClients('w', docs, scopes, parents, new Set(), [], (xs) =>
    localEvidenceJudge(root, xs, 'client'),
  );
  const audit = hierarchyReport(
    tree,
    [],
    [],
    new Set(),
    docs.map((d) => d.id),
    (sample, links) => ({
      covered: links.length,
      wrong: links.filter(
        (l) =>
          !examples[Number(l.meeting)][3] ||
          examples[Number(l.meeting)][0] !== l.scope ||
          l.scope.length === 2,
      ).length,
    }),
  );
  console.log(JSON.stringify({ judge: counts, concrete: audit.after, category: audit.parent.unknown }));
  if (audit.after.wrong || !audit.after.covered || !counts.accepted) process.exitCode = 1;
}
void main();
