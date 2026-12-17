// Synthetic role and topic-switch controls. No meeting source or database.
import { dialogueRoles } from '../../src/modules/meeting-notes/scope/dialogueRoles.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { localEvidenceJudge } from './scope-judgment.js';
const cases = [
  ['A', '青峰水务', '青峰水务要求补交泵站图纸', '我周五会把泵站图纸补交过去'],
  ['A', '北湾港务', '北湾港务委托我们检测码头', '下周给他们交码头检测报告'],
  ['B', '青峰水务', '青峰水务已承诺负责泵站试压', '他们明天下午开始泵站试压'],
  ['B', '云舟检测', '这次委托云舟检测检验吊桥', '他们周三就会开始吊桥检测'],
  ['C', '金河改造', '金河改造项目的验收还有什么工作', '这个项目还要补交验收清单'],
  ['C', '龙湾二期', '龙湾二期项目正式启动', '这个项目周三开始基坑开挖'],
  ['D', '北湾港务', '北湾港务是我们去年的客户', '这次我们负责给南山煤矿做验收'],
  ['D', '云舟检测', '云舟检测的报告只用作案例', '我们负责完成厂区检验报告'],
  ['D', '青峰水务', '青峰水务没有参与本次交付', '安排小李明天提交图纸'],
  ['D', '金河改造', '金河改造只是一个参考项目', '明天开工的是北河改造项目'],
  ['D', '龙湾二期', '龙湾二期已经取消了', '帮新港一期把基坑挖好'],
  ['D', '云舟检测', '云舟检测明天签收报告', '说到招聘周四安排三场面试'],
];
async function main() {
  const root = process.argv[2];
  if (!root) throw Error('offline model required');
  const inputs = cases.map(([role, name, context, quote], i) => {
    const id = String(i);
    const lines = [context, quote, '接下来讨论其他工作', '明天中午安排公车年检'];
    const text = lines.join('\n\n');
    const turns = buildStage0({ content: text }).turns;
    const nodes = [1, 3].map((k) => ({
      key: id + '-' + k,
      kind: 'mn.commitment',
      text: lines[k],
      quote: lines[k],
      sourceText: lines[k],
      originalAction: true,
    }));
    const doc = {
      id,
      workspace: 'w',
      when: '2',
      text,
      title: '',
      goals: [],
      nodes,
      links: new Set<string>(),
    };
    const anchors = nodes.map((n) => ({
      workspace: 'w',
      meeting: id,
      key: n.key,
      turns: [turns.find((t) => t.text.includes(n.quote))!.n],
    }));
    const kind =
      role === 'C' || ['金河改造', '龙湾二期'].includes(name) ? ('project' as const) : ('client' as const);
    return { doc, anchors, claim: { workspaceId: 'w', meetingId: id, name, kind, sourceId: id } };
  });
  const r = await dialogueRoles(
    'w',
    inputs.map((t) => t.doc),
    inputs.flatMap((t) => t.anchors),
    inputs.map((t) => t.claim),
    [],
    (xs, m) => localEvidenceJudge(root, xs, m),
  );
  const report = (verified: boolean) => {
    const links = r.links.filter((l) => !verified || l.verified);
    const expected = (m: string) => cases[Number(m)][0];
    return {
      positive: cases.filter((x) => x[0] !== 'D').length,
      correct: links.filter((l) => expected(l.meeting) === l.role).length,
      reversed: links.filter((l) => expected(l.meeting) !== 'D' && expected(l.meeting) !== l.role).length,
      negative: cases.filter((x) => x[0] === 'D').length,
      falseAccept: links.filter((l) => expected(l.meeting) === 'D').length,
    };
  };
  console.log(JSON.stringify({ windows: r.windows, initial: report(false), checked: report(true) }));
}
main().catch(() => {
  console.error('dialogue controls failed');
  process.exitCode = 1;
});
