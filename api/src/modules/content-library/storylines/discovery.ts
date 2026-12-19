import { boundaryNames, ownerIds } from './subjectRouting.js';
import { attachDecisionPaths } from './decisionGrowth.js';
import { agendaContexts, contextObject } from './agendaContext.js';
import { createHash } from 'node:crypto';
import { sourceKey, type AggregateLine, type Evidence } from './aggregation.js';
import { normalizedPhrase, timingReference, contextualAliases } from './continuation.js';

const generic =
  /^(?:下次|本次|今天|明天|本周|会上|相关|后续|暂时|暂无|大家|具体|其他|如何|需要|项目|关于|继续|讨论|问题|工作|方案|待定|会议|进展|安排|是否|计划|确认|什么)/;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

// 只从独立会议的原始节点抽取短语，同一个主体和同场多份分析都不能单独造线。
const phaseOnly = /^(?:第?[零一二三四五六七八九十百0-9]+(?:期|阶段|轮|批|步))+$/;
function phrases(n: Evidence) {
  let text = n.title.normalize('NFKC').slice(0, 240);
  text = text.replace(/(?:最可能错在|前提是有|成立的前提是|最可能错的地方是)/g, '。');
  for (const subject of n.subjects) text = text.replaceAll(subject, ' ');
  const explicit = /(?:议题|主题)\s*:\s*([^,。;！？?!\n]{4,36})/.exec(text);
  if (explicit) return [normalizedPhrase(explicit[1])];
  const parts = normalizedPhrase(text).split(
    /[\p{P}\p{S}]|如何|讨论|能否|是否|需要|继续|评审|下一步|关于|的|已经|计划|考虑|确认|建议|暂定|提出|正式/gu,
  );
  const out = new Set<string>();
  for (const part of parts) {
    if (part.length < 4 || generic.test(part) || phaseOnly.test(part)) continue;
    const words = [...segmenter.segment(part)].filter((w) => w.isWordLike).map((w) => w.segment);
    if (!n.project && !n.subjects.length && part.length >= 6 && part.length <= 24 && words.length >= 3)
      out.add(part);
    for (let i = 0; i < words.length; i++) {
      let label = '';
      for (const w of words.slice(i, i + 3)) {
        if (generic.test(w)) break;
        label += w;
        if (label.length >= 4 && label.length <= 14) out.add(label);
      }
    }
  }
  return [...out].filter(
    (s) => !/vs|^(?:前提是|最可能|可能错|如果|可以|必须|应该|不能|只有|领导汇报|技术能力|业务规则)/i.test(s),
  );
}
// 没有项目或主体时，短语在正文中碰巧共现不能作为独立依据。
// 允许显式议题、问题开头的业务对象和完整复现的多词标题冷启动。
function independentTopic(node: Evidence, label: string) {
  const title = normalizedPhrase(node.title);
  if (title.includes('议题:' + label) || title.includes('主题:' + label)) return true;
  if (/^(?:当前|目前|后续|发给|跑通|对方|双方|对接|跟进|尽快|下一步)/.test(label)) return false;
  const words = [...segmenter.segment(label)].filter((w) => w.isWordLike);
  if (words.length < 2 || !/\p{Script=Han}/u.test(label) || generic.test(label)) return false;
  if (
    node.kind === 'meeting_question' &&
    label.length >= 4 &&
    title.replace(/^(?:评审|讨论|关于)/, '').startsWith(label)
  )
    return true;
  return label.length >= 6 && words.length >= 3 && title.replace(/[。？！?!]+$/, '') === label;
}

const arrival = (n: Evidence) => n.ingestedAt ?? n.at ?? '';

export function discoverLines(
  nodes: Evidence[],
  subjects = new Map<string, string>(),
  positions = new Map<string, number>(),
): AggregateLine[] {
  const projects = new Map<string, Evidence[]>();
  for (const n of new Map(nodes.map((n) => [sourceKey(n), n])).values()) {
    if (n.projectConflict || !n.meetingId) continue;
    const project = n.project || '';
    if (!projects.has(project)) projects.set(project, []);
    projects.get(project)!.push(n);
  }
  const output: AggregateLine[] = [];
  for (const project of [...projects.keys()].sort()) {
    const sorted = projects
      .get(project)!
      .sort(
        (a, b) =>
          (positions.get(a.meetingId!) ?? 0) - (positions.get(b.meetingId!) ?? 0) ||
          arrival(a).localeCompare(arrival(b)) ||
          a.meetingId!.localeCompare(b.meetingId!) ||
          sourceKey(a).localeCompare(sourceKey(b)),
      );
    const lines: AggregateLine[] = [];
    const assigned = new Set<string>();
    const tokenCache = new Map<string, Set<string>>();
    const phraseCache = new Map<Evidence, string[]>();
    // 按可见来源重建。无项目时只在跨会关系的端点到齐后增加一次分段，
    // 避免后到的同名短语抢走已有决策，也不在每个背景会议重跑整库。
    const arrivals = new Map(sorted.map((n, i) => [n.meetingId, i]));
    const endpoints = new Map(
      sorted
        .filter((n) => n.kind === 'meeting_signal' && n.signalType === 'decision')
        .map((n) => [n.id, arrivals.get(n.meetingId)!]),
    );
    const cuts = new Set<number>([sorted.length - 1]);
    if (project) for (const end of arrivals.values()) cuts.add(end);
    for (const n of sorted) {
      if (!n.predecessors?.length) continue;
      let end = arrivals.get(n.meetingId)!;
      for (const parent of n.predecessors) end = Math.max(end, endpoints.get(parent.id) ?? sorted.length);
      if (end < sorted.length) cuts.add(end);
    }
    for (const i of [...cuts].sort((a, b) => a - b)) {
      const prefix = sorted.slice(0, i + 1);
      extendLines(prefix, subjects, lines, assigned, tokenCache, phraseCache, positions);
      attachDecisionPaths(prefix, lines, assigned, subjects);
    }
    attachReferences(sorted, subjects, lines, assigned);
    output.push(...lines);
  }
  for (const line of output) {
    const project = line.members[0].node.projectName;
    if (project && !line.label.includes(project)) line.label = project + ' · ' + line.label;
  }
  return output;
}

function extendLines(
  sorted: Evidence[],
  subjects: Map<string, string>,
  output: AggregateLine[],
  assigned: Set<string>,
  tokenCache: Map<string, Set<string>>,
  phraseCache: Map<Evidence, string[]>,
  positions: Map<string, number>,
) {
  const bins = new Map<string, { label: string; members: Map<string, Evidence> }>();
  const agendaTerms = agendaTopics(sorted, tokenCache);
  const contexts = agendaContexts(sorted);
  const aliases = contextualAliases(sorted);
  const fallback = new Set<string>();
  // 项目内边界相同。先按词收集引用，只为跨会复现的词构建复合键和成员索引。
  const project = sorted[0]?.project;
  const projectTerms = new Map<string, Evidence[]>();
  for (const node of sorted) {
    if (
      node.projectConflict ||
      !node.meetingId ||
      (node.kind !== 'meeting_question' && node.kind !== 'meeting_signal')
    )
      continue;
    if (!phraseCache.has(node)) phraseCache.set(node, phrases(node));
    const boundary = node.project || [...boundaryNames(node,subjects)].sort().join('|');
    const alias = aliases.get(node)?.label;
    for (let label of [
      ...phraseCache.get(node)!,
      ...(agendaTerms.get(node) ?? []),
      ...(alias ? [alias] : []),
    ]) {
      if (phaseOnly.test(label)) continue;
      if (project) {
        const members = projectTerms.get(label);
        if (members) members.push(node);
        else projectTerms.set(label, [node]);
        continue;
      }
      const weak = !boundary && !independentTopic(node, label);
      const context = contexts.get(node.meetingId);
      if (weak && (!context || node.decision || !contextObject(label, context))) continue;
      if (weak && context && label.endsWith(context[0]) && node.title.includes(label + context.slice(1))) {
        label += context.slice(1);
      }
      const k = weak ? JSON.stringify(['agenda', context, label]) : JSON.stringify([boundary, label]);
      if (weak) fallback.add(k);
      const bin = bins.get(k) ?? { label, members: new Map<string, Evidence>() };
      bin.members.set(sourceKey(node), node);
      bins.set(k, bin);
    }
  }
  for (const [label, nodes] of projectTerms) {
    if (!nodes.some((n) => n.meetingId !== nodes[0].meetingId)) continue;
    bins.set(JSON.stringify([project, label]), {
      label,
      members: new Map(nodes.map((n) => [sourceKey(n), n])),
    });
  }
  // 多主体节点只在另一场有唯一的单主体同题证据时借用边界。先收集再加入，禁止链式传播。
  const additions: Array<[{ members: Map<string, Evidence> }, Evidence]> = [];
  for (const { label, members } of project ? [] : bins.values()) {
    for (const node of members.values()) {
      if (node.subjects.length < 2 || label.length < 4) continue;
      const keys = boundaryNames(node, subjects);
      const targets = keys.filter((subject) => {
        const anchor = bins.get(JSON.stringify([subject, label]));
        return (
          anchor &&
          [...anchor.members.values()].some(
            (other) => other.meetingId !== node.meetingId && other.subjects.length === 1,
          )
        );
      });
      if (targets.length !== 1 || keys.some((key,i) => key !== targets[0] && node.title.includes(node.identity?.refs[i].name ?? node.subjects[i])))
        continue;
      additions.push([bins.get(JSON.stringify([targets[0], label]))!, node]);
    }
  }
  for (const [bin, node] of additions) bin.members.set(sourceKey(node), node);
  const existing = new Map(output.map((l) => [l.key, l]));
  // 两个独立来源首次满足条件的先后顺序固定，后续高频短语不能抢走早期证据。
  const established = new Map<string, string>();
  for (const [key, bin] of bins) {
    const members = [...bin.members.values()];
    const second = members.find((n) => n.meetingId !== members[0].meetingId);
    if (second) {
      const position = positions.get(second.meetingId!);
      established.set(key, position === undefined ? arrival(second) : String(position).padStart(16, '0'));
    }
  }
  const ranked = [...bins.entries()]
    .filter(([key]) => established.has(key))
    .sort(
      ([ka, a], [kb, b]) =>
        Number(fallback.has(ka)) - Number(fallback.has(kb)) ||
        established.get(ka)!.localeCompare(established.get(kb)!) ||
        Number(a.label.includes(' · ')) - Number(b.label.includes(' · ')) ||
        b.label.length - a.label.length ||
        ka.localeCompare(kb),
    );
  for (const [k, bin] of ranked) {
    const items = [...bin.members.values()].filter((n) => {
      if (assigned.has(sourceKey(n))) return false;
      const alias = aliases.get(n);
      if (alias?.label !== bin.label) return true;
      // 佐证节点已归到其他线时，不允许仅剩的别名自行成线。
      return alias.anchors.some(
        (a) =>
          bin.members.has(sourceKey(a)) &&
          (!assigned.has(sourceKey(a)) ||
            output.some((l) => l.label === bin.label && l.members.some((m) => m.node === a))),
      );
    });
    if (!items.length) continue;
    const key = 'auto:' + createHash('sha256').update(k).digest('hex');
    const ids = [...new Set(items.flatMap((n) => ownerIds(n, subjects)))].sort();
    const line = existing.get(key);
    if (line) {
      line.members.push(...items.map((node) => ({ node, origins: [key] })));
      line.subjects = [...new Set([...line.subjects, ...ids])].sort();
    } else {
      if (new Set(items.map((n) => n.meetingId)).size < 2) continue;
      output.push({
        key,
        label: bin.label,
        topicId: null,
        subjects: ids,
        fixed: true,
        members: items.map((node) => ({ node, origins: [key] })),
      });
    }
    for (const item of items) assigned.add(sourceKey(item));
  }
  attachDecisions(sorted, output, assigned);
}

// 间接引用必须按当前全部候选复核唯一性。后续出现冲突时不能沿用旧推断。
function attachReferences(
  sorted: Evidence[],
  subjects: Map<string, string>,
  output: AggregateLine[],
  assigned: Set<string>,
) {
  for (const node of sorted) {
    if (!node.project || node.projectConflict || !node.meetingId || assigned.has(sourceKey(node))) continue;
    const topic = timingReference(node.title);
    if (!topic) continue;
    const lines = output.filter((l) => l.label.includes(topic) && l.members[0].node.project === node.project);
    if (lines.length !== 1) continue;
    const line = lines[0];
    line.members.push({ node, origins: [line.key] });
    line.subjects = [
      ...new Set([...line.subjects, ...ownerIds(node, subjects)]),
    ].sort();
    assigned.add(sourceKey(node));
  }
  // 只用原有决策建立索引，补接结果不能再作为下一次推断的依据。
  const periods = (text: string) => new Set(normalizedPhrase(text).match(/t\+\d+(?![\d.])/g) ?? []);
  const anchors = new Map<string, Set<AggregateLine>>();
  const keyFor = (n: Evidence, term: string) => JSON.stringify([n.project, n.meetingId, n.agendaId, term]);
  for (const line of output)
    for (const { node } of line.members) {
      if (!node.agendaId || node.kind !== 'meeting_signal' || node.signalType !== 'decision') continue;
      for (const term of periods(node.title)) {
        const k = keyFor(node, term);
        if (!anchors.has(k)) anchors.set(k, new Set());
        anchors.get(k)!.add(line);
      }
    }
  for (const node of sorted) {
    if (
      !node.project ||
      !node.meetingId ||
      node.projectConflict ||
      node.decision ||
      assigned.has(sourceKey(node))
    )
      continue;
    if (
      node.kind !== 'meeting_question' &&
      !(node.kind === 'meeting_signal' && ['decision', 'commitment'].includes(node.signalType))
    )
      continue;
    const terms = periods(node.title);
    if (!node.agendaId || terms.size < 2) continue;
    const targets = new Set([...terms].flatMap((t) => [...(anchors.get(keyFor(node, t)) ?? [])]));
    if (targets.size !== 1) continue;
    const [line] = targets;
    line.members.push({ node, origins: [line.key] });
    assigned.add(sourceKey(node));
  }
  attachDecisions(sorted, output, assigned);
}

function attachDecisions(sorted: Evidence[], output: AggregateLine[], assigned: Set<string>) {
  const decisions = new Map<string, AggregateLine>();
  for (const line of output)
    for (const { node } of line.members) {
      if (node.kind === 'meeting_signal' && node.signalType === 'decision')
        decisions.set(node.meetingId + ':' + node.id, line);
    }
  for (const node of sorted) {
    if (!node.decision || node.projectConflict || assigned.has(sourceKey(node))) continue;
    const line = decisions.get(node.meetingId + ':' + node.decision);
    if (!line || line.members[0].node.project !== node.project) continue;
    line.members.push({ node, origins: [line.key] });
    assigned.add(sourceKey(node));
  }
}

// 只有议程明确提到的业务对象，才允许用短词跨会接续。排除通用阶段、人员和动作。
function agendaTopics(nodes: Evidence[], cache: Map<string, Set<string>>) {
  const stop =
    /^(?:基础|人员|整理|信息|内容|体验|业务|设计|流程|方案|系统|安排|操作|功能|工作|一期|二期|三期|合作|方式|客户|用户|企业|沟通|渠道|关系|处理|规则|平台|团队|费用|资金|情况|模式|周期|确认|市场|数据|进展|实施|范围|问题|时间|项目|支持|服务|管理|计划|评估|需求|策略|线上|线下|转化|承担|产品|开发|运营|商家|商户|会议|准备|内部|公司|汇报|能力|技术|标准|政府|银行|主体|试点|路径|通道|选择|确定|落地|讨论|阶段|分析|培训|行业|上线|现有|保证|收入|改造|模式|主体|线下|选择|承担|沟通|维护|一期|新增|是否|审核|咨询|商家|公寓|推进)$/;
  const tokens = (text: string) => {
    if (!cache.has(text))
      cache.set(
        text,
        new Set(
          [...segmenter.segment(normalizedPhrase(text))]
            .map((t) => t.segment)
            .filter((t) => /^[\p{Script=Han}]{2,8}$/u.test(t) && !generic.test(t) && !stop.test(t)),
        ),
      );
    return cache.get(text)!;
  };
  const byProject = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (!n.project || !n.agenda || n.projectConflict) continue;
    const terms = byProject.get(n.project) ?? new Set<string>();
    for (const term of tokens(n.agenda))
      if (!n.subjects.includes(term) && !n.projectName?.includes(term)) terms.add(term);
    byProject.set(n.project, terms);
  }
  const frequency = new Map<string, Set<string>>();
  const counts = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (!n.project || !n.meetingId) continue;
    if (!counts.has(n.project)) counts.set(n.project, new Set());
    counts.get(n.project)!.add(n.meetingId);
    for (const term of tokens(n.title)) {
      const key = n.project + ':' + term;
      if (!frequency.has(key)) frequency.set(key, new Set());
      frequency.get(key)!.add(n.meetingId);
    }
  }
  const result = new Map<Evidence, string[]>();
  for (const n of nodes) {
    if (!n.project || !n.meetingId) continue;
    const terms = byProject.get(n.project) ?? new Set<string>();
    const projectMeetings = counts.get(n.project)!;
    const distinctive = (t: string) =>
      !n.subjects.some((name) => name.includes(t)) &&
      terms.has(t) &&
      (frequency.get(n.project + ':' + t)?.size ?? 0) <= Math.max(3, projectMeetings.size * 0.45);
    const direct = [...tokens(n.title)].filter(distinctive);
    const agenda = n.agenda ? [...tokens(n.agenda)].filter(distinctive) : [];
    if (
      agenda.includes('退款') &&
      /全款退(?!房|租|货)|部分退(?!房|租|货)/.test(n.title) &&
      !direct.includes('退款')
    )
      direct.push('退款');
    const overlap = direct.filter((t) => agenda.includes(t));
    // 只有单主题议程可为省略对象的决策补词。问题、行动需正文印证。
    const single =
      n.kind === 'meeting_signal' &&
      n.signalType === 'decision' &&
      n.agenda &&
      !/[与及和、，,或/；;]/.test(n.agenda);
    const choices = overlap.length ? overlap : direct.length ? direct : single ? agenda : [];

    const labels = choices.length === 1 ? [choices[0]] : [];
    if (
      n.kind === 'meeting_question' ||
      (n.kind === 'meeting_signal' && ['decision', 'commitment'].includes(n.signalType))
    ) {
      const words = [...tokens(n.title)].filter(
        (w) =>
          !n.subjects.includes(w) &&
          !n.projectName?.includes(w) &&
          (frequency.get(n.project + ':' + w)?.size ?? 0) >= 2 &&
          !/^(?:可以|是否|什么|怎么|一起|通过|能否|没有|还是|进一步|实际|具体|作为|解决|进行|目前|部分|另外|重新|形成|直接|全部|已经|采用|提供|实现|存在|考虑|需要|一个|可能|前提|足够|明确|包括|确定)$/.test(
            w,
          ),
      );
      if (words.length <= 6)
        for (let i = 0; i < words.length; i++)
          for (const w of words.slice(i + 1)) {
            labels.push([words[i], w].sort().join(' · '));
          }
    }
    result.set(n, labels);
  }
  return result;
}
