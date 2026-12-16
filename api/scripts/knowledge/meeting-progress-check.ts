// Local model controls use invented project identities and no workspace data.
import { projectProgress, selectProgress } from '../../src/modules/meeting-notes/scope/projectProgress.js';
import { localEvidenceJudge } from './scope-judgment.js';
const examples = [
  ['北渠改造', '北渠改造本周迁移排水管线', '北渠改造的排水管线周五迁移，现场已经排期。', true],
  ['云杉交付', '云杉交付完成装箱清单', '云杉交付的装箱清单必须在周末前交给验收组。', true],
  ['红谷试点', '红谷试点下周上线巡检系统', '刚定下来，红谷试点的巡检系统下周上线。', true],
  ['星桥二期', '星桥二期安排安全验收', '星桥二期的安全验收已经安排到周二了。', true],
  ['红谷试点', '红谷试点上线巡检系统', '红谷试点的巡检系统能否上线还没决定。', false],
  ['云杉交付', '云杉交付更新装箱清单', '云杉交付的装箱清单只是用来参考的。', false],
  ['星桥二期', '星桥二期安排安全验收', '星桥二期的安全验收是去年的事了，当时由别的组负责。', false],
  ['北渠改造', '北渠改造本周迁移排水管线', '这次迁移排水管线的工作和北渠改造无关。', false],
  ['红谷试点', '红谷试点完成系统上线', '别的项目完成系统上线时碰到过红谷试点的负责人。', false],
  ['星桥二期', '星桥二期更新验收清单', '星桥二期以前用过这份验收清单，我们也许能用。', false],
] as const;
async function main() {
  const root = process.argv[2];
  if (!root) throw Error('offline model directory required');
  const catalog = [...new Set(examples.map(([name]) => name))].map((name, i) => ({
    id: String(i),
    kind: 'project' as const,
    createdAt: '1',
    name,
    status: 'active',
  }));
  const docs = examples.map(([name, action, text], i) => ({
    workspace: 'w',
    id: String(i),
    title: name + '进度核对',
    goals: [],
    when: '2',
    text,
    links: new Set<string>(),
    nodes: [{ key: 'n' + i, kind: 'mn.commitment', text: action, sourceText: action }],
  }));
  const rows = await projectProgress('w', docs, catalog, new Set(), [], (xs, mode) =>
    localEvidenceJudge(root, xs, mode),
  );
  const selected = selectProgress(rows, true);
  const correct = selected.filter(
    (r) => examples[+r.meeting][3] && catalog[+r.scope].name === examples[+r.meeting][0],
  ).length;
  const falsePositive = selected.length - correct;
  console.log(
    JSON.stringify({
      positive: examples.filter((t) => t[3]).length,
      negative: examples.filter((t) => !t[3]).length,
      submitted: rows.filter((r) => r.options).length,
      advance: rows.filter((r) => r.advances).length,
      correct,
      falsePositive,
    }),
  );
  if (correct !== examples.filter((t) => t[3]).length || falsePositive) process.exitCode = 1;
}
void main();
