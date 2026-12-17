import { meetingHeading, type MeetingClue } from './subjectGrowth.js';
import { tokenized } from './projectAgenda.js';

type Scope = { id: string; name: string; kind: string; status: string; description?: string | null };
type Binding = { meetingId: string; scopeId: string };
type Evidence = { id: string; strong: boolean; sources: string[]; term: string };
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const negative = /仅提及|举例|比如|例如|备选|不涉及|并非|不参与|不属于|无关|不归属|排除|不含|不包括/;
const generic =
  /^(项目|产品|合作|工作|规划|服务|管理|建设|落地|上线|方案|系统|平台|业务|数据|标准|公司|报告|会议|进度|推进|其他|支持|对外|基础|设施)$/;
function terms(text: string) {
  return new Set(
    [...segmenter.segment(norm(text))]
      .filter(
        (w) =>
          w.isWordLike && /^(?:\p{Script=Han}{2,12}|[a-z]{3,16})$/u.test(w.segment) && !generic.test(w.segment),
      )
      .map((w) => w.segment),
  );
}
function body(m: MeetingClue) {
  const heading = norm(meetingHeading(m.title));
  const text = norm(m.text);
  return (text.startsWith(heading) ? text.slice(heading.length) : text).replace(/[\p{P}\s]/gu, '');
}
function day(m: MeetingClue) {
  const d = m.date?.slice(0, 10);
  return d && /^\d{4}-\d\d-\d\d$/.test(d) ? d : undefined;
}

// 每次从可见的非自动绑定重算，移除历史证据后自然失效。词项不能独立充当项目别名。
export function projectMemory(meetings: MeetingClue[], history: Binding[], scopes: Scope[]) {
  const bound = new Map<string, Set<string>>();
  for (const b of history) {
    if (!bound.has(b.meetingId)) bound.set(b.meetingId, new Set());
    bound.get(b.meetingId)!.add(b.scopeId);
  }
  const examples = meetings.filter((m) => bound.has(m.id) && day(m));
  const projects = scopes.filter((s) => s.kind === 'project');
  const vocabulary = projects.flatMap((s) => {
    const name = norm(s.name);
    if (s.status !== 'active' || name.length < 2 || generic.test(name) || negative.test(s.description ?? ''))
      return [];
    const keys = terms(s.description ?? '');
    for (const key of norm(s.description ?? '')
      .split(/[(),、;:/。\n]/)
      .map((t) => t.trim()))
      if (/^\p{Script=Han}{2,12}$/u.test(key) && !generic.test(key)) keys.add(key);
    const declared = new Set(keys);
    for (const x of examples)
      if (bound.get(x.id)!.has(s.id)) for (const key of terms(meetingHeading(x.title))) keys.add(key);
    return [...keys]
      .filter((key) => !name.includes(key) && !key.includes(name))
      .map((key) => ({ scope: s, name, key, declared: declared.has(key) }));
  });
  const counts = new Map<string, Map<string, number>>();
  function repeated(m: MeetingClue, key: string) {
    if (!counts.has(m.id)) counts.set(m.id, new Map());
    const cache = counts.get(m.id)!;
    if (!cache.has(key)) {
      const heading = norm(meetingHeading(m.title));
      const clauses = new Set(
        norm(m.text)
          .split(/[。!?;\n]/)
          .map((t) => t.trim())
          .filter((t) => t.includes(key) && t !== heading && t !== key),
      );
      cache.set(
        key,
        [...clauses].some((t) => /不涉及|并非|不参与|不属于|无关|不归属|排除|不含|不包括/.test(t))
          ? 0
          : [...clauses].filter((t) => !negative.test(t) && tokenized(t).has(key)).length,
      );
    }
    return cache.get(key)! >= 2;
  }
  return (m: MeetingClue): Evidence | 'ambiguous' | undefined => {
    const date = day(m);
    if (!date || !examples.length || bound.has(m.id) || negative.test(m.title)) return;
    const title = tokenized(norm(meetingHeading(m.title)));
    const candidates = new Map<string, Evidence>();
    for (const { scope, name, key, declared } of vocabulary) {
      if (!title.has(key) && (!declared || !title.has(name))) continue;
      if (!repeated(m, key) || !repeated(m, name)) continue;
      const rows = examples.filter((x) => day(x)! < date && repeated(x, key) && repeated(x, name));
      const supporting = rows.filter(
        (x) => bound.get(x.id)!.has(scope.id) && (declared || terms(meetingHeading(x.title)).has(key)),
      );
      if (!supporting.length) continue;
      const competing =
        rows.some((x) => [...bound.get(x.id)!].some((id) => id !== scope.id)) ||
        projects.some((s) => s.id !== scope.id && (title.has(norm(s.name)) || norm(s.name) === name));
      const titles = new Set(supporting.map((x) => norm(meetingHeading(x.title))).filter(Boolean));
      const strong =
        !competing &&
        new Set(supporting.map(day)).size >= 2 &&
        titles.size >= 2 &&
        new Set(supporting.map(body).filter(Boolean)).size >= 2;
      if (!candidates.get(scope.id)?.strong)
        candidates.set(scope.id, { id: scope.id, strong, term: key, sources: supporting.map((x) => x.id).sort() });
    }
    return candidates.size > 1 ? 'ambiguous' : [...candidates.values()][0];
  };
}
