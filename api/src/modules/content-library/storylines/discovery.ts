import { createHash } from 'node:crypto';
import { sourceKey, type AggregateLine, type Evidence } from './aggregation.js';
import { normalizedPhrase, timingReference } from './continuation.js';

const generic =
  /^(?:下次|本次|今天|明天|本周|会上|相关|后续|暂时|暂无|大家|具体|其他|如何|需要|项目|关于|继续|讨论|问题|工作|方案|待定|会议|进展|安排|是否|计划|确认|什么)/;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

// 只从独立会议的原始节点抽取短语，同一个主体和同场多份分析都不能单独造线。
function phrases(n: Evidence) {
  let text = n.title.normalize('NFKC').slice(0, 240);
  for (const subject of n.subjects) text = text.replaceAll(subject, ' ');
  const explicit = /(?:议题|主题)\s*:\s*([^,。;！？?!\n]{4,36})/.exec(text);
  if (explicit) return [normalizedPhrase(explicit[1])];
  const parts = normalizedPhrase(text).split(
    /[\p{P}\p{S}]|如何|讨论|能否|是否|需要|继续|评审|下一步|关于|的|已经|计划|考虑|确认|建议|暂定|提出|正式/gu,
  );
  const out = new Set<string>();
  for (const part of parts) {
    if (part.length < 4 || generic.test(part)) continue;
    const words = [...segmenter.segment(part)].filter((w) => w.isWordLike).map((w) => w.segment);
    for (let i = 0; i < words.length; i++) {
      let label = '';
      for (const w of words.slice(i, i + 3)) {
        if (generic.test(w)) break;
        label += w;
        if (label.length >= 4 && label.length <= 14) out.add(label);
      }
    }
  }
  return [...out];
}
export function discoverLines(nodes: Evidence[], subjects = new Map<string, string>()): AggregateLine[] {
  const bins = new Map<string, { label: string; members: Map<string, Evidence> }>();
  const sorted = [...nodes].sort(
    (a, b) => (a.at ?? '').localeCompare(b.at ?? '') || sourceKey(a).localeCompare(sourceKey(b)),
  );
  for (const node of sorted) {
    if (
      node.projectConflict ||
      !node.meetingId ||
      (node.kind !== 'meeting_question' && node.kind !== 'meeting_signal')
    )
      continue;
    const boundary = node.project || [...node.subjects].sort().join('|');
    for (const label of phrases(node)) {
      const k = JSON.stringify([boundary, label]);
      const bin = bins.get(k) ?? { label, members: new Map<string, Evidence>() };
      bin.members.set(sourceKey(node), node);
      bins.set(k, bin);
    }
  }
  const output: AggregateLine[] = [],
    assigned = new Set<string>();
  // 两个独立来源首次满足条件的先后顺序固定，后续高频短语不能抢走早期证据。
  const established = new Map<string, string>();
  for (const [key, bin] of bins) {
    const members = [...bin.members.values()];
    const second = members.find((n) => n.meetingId !== members[0].meetingId);
    if (second) established.set(key, second.at ?? '');
  }
  const ranked = [...bins.entries()]
    .filter(([key]) => established.has(key))
    .sort(
      ([ka, a], [kb, b]) =>
        established.get(ka)!.localeCompare(established.get(kb)!) ||
        b.label.length - a.label.length ||
        ka.localeCompare(kb),
    );
  for (const [k, bin] of ranked) {
    const items = [...bin.members.values()].filter((n) => !assigned.has(sourceKey(n)));
    if (new Set(items.map((n) => n.meetingId)).size < 2) continue;
    const key = 'auto:' + createHash('sha256').update(k).digest('hex');
    const ids = [...new Set(items.flatMap((n) => n.subjects.flatMap((s) => subjects.get(s) ?? [])))].sort();
    output.push({
      key,
      label: bin.label,
      topicId: null,
      subjects: ids,
      fixed: true,
      members: items.map((node) => ({ node, origins: [key] })),
    });
    for (const item of items) assigned.add(sourceKey(item));
  }
  for (const node of sorted) {
    if (!node.project || !node.meetingId || assigned.has(sourceKey(node))) continue;
    const topic = timingReference(node.title);
    if (!topic) continue;
    const lines = output.filter((l) => l.label.includes(topic) && l.members[0].node.project === node.project);
    if (lines.length !== 1) continue;
    const line = lines[0];
    line.members.push({ node, origins: [line.key] });
    line.subjects = [
      ...new Set([...line.subjects, ...node.subjects.flatMap((s) => subjects.get(s) ?? [])]),
    ].sort();
    assigned.add(sourceKey(node));
  }
  for (const line of output) {
    const project = line.members[0].node.projectName;
    if (project && !line.label.includes(project)) line.label = project + ' · ' + line.label;
  }
  return output;
}
