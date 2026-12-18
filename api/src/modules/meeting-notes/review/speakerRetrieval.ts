import { readIdentitySource } from './identitySource.js';
export type Person = { id: string; canonical_name: string; aliases: string[] | null };
export type Quote = {
  meetingId: string;
  title: string;
  line: number;
  text: string;
  target: boolean;
  speaker?: string;
  speakerId?: string;
};
export const key = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase();
export const names = (p: Person) => [p.canonical_name, ...(p.aliases ?? [])].filter((n) => n.length >= 2);
// 用跨会议出现频率降低口头禅的权重，保留两字业务词和更长的短语。
function grams(text: string) {
  const terms = new Set<string>();
  for (const m of text.matchAll(/(?=(\p{L}{2,3}))/gu)) {
    terms.add(m[1].slice(0, 2));
    terms.add(m[1]);
  }
  return terms;
}

// 补齐独立成行的 Markdown 发言头、带括号的视频编号及没有时间戳的署名。
export function turnsFor(
  doc: ReturnType<typeof readIdentitySource>,
  label: string,
): ReturnType<typeof readIdentitySource>['speech'] {
  const turns = doc.speech;
  // 原解析器可能识别目标账号，却把后一个复合账号当成上一段的正文。
  const parsed = new Map(turns.map((t) => [t.line, t]));
  const plain = !turns.some((t) => key(t.speaker) === key(label));
  let current = '';
  for (const [i, line] of doc.lines.entries()) {
    const raw = line.trim().replace(/^\*\*|\*\*$/g, '');
    if (!raw || raw.startsWith('<!--')) continue;
    const header =
      /^(.{1,72}?)(?:[(（]\d{1,3}:\d\d:\d\d[)）]|\s+\d{1,3}:\d\d:\d\d)\s*[:：]?\s*(.*)$/.exec(raw) ??
      (plain ? /^([^：:]{1,32})[：:]\s*(.+)$/.exec(raw) : null);
    const original = parsed.get(i + 1);
    if (header) {
      current = header[1].trim();
      if (header[2]) parsed.set(i + 1, { speaker: current, line: i + 1, text: header[2] });
      else parsed.delete(i + 1);
    } else if (original?.headerLine === i + 1 || raw.startsWith('#')) {
      current = '';
    } else if (current && (original || !parsed.has(i))) {
      parsed.set(i + 1, { speaker: current, line: i + 1, text: raw });
    }
  }
  return [...parsed.values()].sort((a, b) => a.line - b.line);
}

export function collectQuotes(
  meetingId: string,
  doc: ReturnType<typeof readIdentitySource>,
  label: string,
  history: { id: string; title: string; content: string; speakers: Record<string, string> }[],
  people: Person[],
  keywords: string[] = [],
  speakers: Record<string, string> = {},
  evidenceLines: number[] = [],
) {
  const turns = turnsFor(doc, label).filter((t) => t.text.trim() && !t.text.trim().startsWith('<!--'));
  const target = turns.flatMap((s, i) => (key(s.speaker) === key(label) ? [i] : []));
  const known = people.flatMap(names);
  const priority = (i: number) =>
    (turns[i - 1]?.speaker !== turns[i].speaker && known.some((n) => turns[i - 1]?.text.includes(n)) ? 200 : 0) +
    (/我叫|我是[^，。]{1,5}[，。]|你来讲|你来说/.test(turns[i].text) ? 180 : 0) +
    Math.min(90, turns[i].text.length) +
    (/我负责|我是|我叫|上次|之前|我们团队|我来|我跟|我提/.test(turns[i].text) ? 90 : 0) +
    (/老师|总|请|哥|姐|介绍/.test(turns[i - 1]?.text ?? '') ? 60 : 0);
  const focus = target.sort((a, b) => priority(b) - priority(a)).slice(0, 14);
  const anchors = turns.flatMap((t, i) => (evidenceLines.includes(t.line) ? [i] : [])).slice(0, 12);
  const indexes = [...new Set([...anchors, ...focus.flatMap((i) => [i - 2, i - 1, i, i + 1, i + 2])])]
    .filter((i) => turns[i])
    .sort((a, b) => a - b);
  const quotes: Quote[] = indexes.map((i) => ({
    meetingId,
    title: '本场',
    speaker: turns[i].speaker,
    speakerId: key(turns[i].speaker) === key(label) ? undefined : speakers[turns[i].speaker],
    line: turns[i].line,
    text: doc.lines[turns[i].line - 1].slice(0, 220),
    target: key(turns[i].speaker) === key(label),
  }));
  if (!quotes.length) return [];
  if (!history.length && !Object.keys(speakers).length) return quotes;
  const topics = grams(target.map((i) => turns[i].text).join(' '));
  const context = grams(turns.map((s) => s.text).join(' '));
  const frequency = new Map<string, number>();
  for (const h of history)
    for (const term of grams(h.content)) {
      if (context.has(term)) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    }
  const related: { score: number; quote: Quote }[] = [];
  for (const h of history) {
    const src = readIdentitySource(h.content);
    const byLine = new Map(turnsFor(src, src.speech[0]?.speaker ?? label).map((s) => [s.line, s.speaker]));
    src.lines.forEach((line, i) => {
      if (!line.trim() || line.startsWith('<!--')) return;
      const speakerId = h.speakers[byLine.get(i + 1) ?? ''];
      const text = line.slice(0, 220);
      const mentioned = known.some((n) => text.includes(n));
      // 没有档案时也保留可用于跨场核对的任务交接、点名和自报。
      if (!speakerId && !mentioned && !/负责|对接|分工|安排|我叫|我是|交给|老师|同学|请.{1,8}来/.test(text))
        return;
      let score = keywords.reduce(
        (sum, term) => sum + (text.includes(term) ? Math.min(term.length, 8) * 3 : 0),
        0,
      );
      for (const term of grams(text)) {
        const count = frequency.get(term);
        if (!count) continue;
        const weight = Math.log((history.length + 1) / count);
        score += weight * (topics.has(term) ? 1 : 0.18) * (term.length === 3 ? 1.6 : 1);
      }
      if (score < 1) return;
      const assignment = /负责|对接|碰一下|确认|安排|分工|一起搞/.test(text);
      if (assignment) score *= mentioned ? 4 : 2;
      related.push({
        score,
        quote: { meetingId: h.id, title: h.title, line: i + 1, text, target: false, speakerId },
      });
    });
  }
  // 换房或换设备后编号会变。只取与目标共享具体短语的已确认发言，最多每人一条。
  const present = new Set(quotes.map((q) => q.speakerId));
  const comparisons = turns
    .flatMap((t) => {
      const speakerId = speakers[t.speaker];
      if (!speakerId || present.has(speakerId) || key(t.speaker) === key(label)) return [];
      const text = doc.lines[t.line - 1].slice(0, 220);
      const matches = [...grams(t.text.slice(0, 220))].filter((term) => term.length === 3 && topics.has(term));
      if (matches.length < 2) return [];
      const score = matches.reduce((v, term) => v + 1 / (1 + (frequency.get(term) ?? 0)), 0);
      return [
        {
          speakerId,
          score,
          quote: { meetingId, title: '本场', line: t.line, speaker: t.speaker, speakerId, text, target: false },
        },
      ];
    })
    .sort((a, b) => b.score - a.score);
  for (const { speakerId, quote } of comparisons) {
    if (present.has(speakerId)) continue;
    present.add(speakerId);
    quotes.push(quote);
    if (quotes.length >= indexes.length + 4) break;
  }
  const seen = new Set(quotes.map((q) => q.text));
  // 先覆盖不同的已确认发言人，再用高相关片段补齐，保持总预算不变。
  const ranked = related.sort((a, b) => b.score - a.score);
  const covered = new Set<string>();
  const distinct = ranked
    .filter(({ quote: q }) => {
      if (!q.speakerId || covered.has(q.speakerId) || seen.has(q.text)) return false;
      covered.add(q.speakerId);
      return true;
    })
    .slice(0, 8);
  for (const { quote } of [...ranked.slice(0, 4), ...distinct, ...ranked]) {
    if (seen.has(quote.text)) continue;
    seen.add(quote.text);
    if (quotes.filter((q) => q.meetingId === quote.meetingId).length >= 5) continue;
    quotes.push(quote);
    if (quotes.length >= indexes.length + 14) break;
  }
  return quotes;
}

// 每个来源只取最高分，避免重复提及压过点名与自报。排序只影响检索，不代替复核。
export function rankPeople(
  people: Person[],
  quotes: Quote[],
  supports: (q: Quote, p: Person) => boolean,
  meetingId: string,
) {
  return people
    .flatMap((p) => {
      const scores = new Map<string, number>();
      quotes.forEach((q, i) => {
        if (!supports(q, p)) return;
        const direct = names(p).some((n) => q.text.includes('我是' + n) || q.text.includes('我叫' + n));
        const called = !q.target && quotes[i + 1]?.target && names(p).some((n) => q.text.includes(n));
        const confirmed = q.speakerId === p.id;
        let score = confirmed ? 3 : 2;
        if (q.meetingId === meetingId) {
          score = confirmed ? 4 : 1;
          if (called) score = 14;
          if (q.target && direct) score = 30;
        }
        scores.set(q.meetingId, Math.max(scores.get(q.meetingId) ?? 0, score));
      });
      if (!scores.size) return [];
      const local = scores.get(meetingId) ?? 0;
      scores.delete(meetingId);
      const history = [...scores.values()].reduce((sum, n) => sum + n, 0);
      return [{ p, score: local + Math.min(6, history) }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 40)
    .map(({ p }) => p);
}
