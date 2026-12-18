import type { readIdentitySource } from './identitySource.js';
import { lineExcerpt, type ProfileFact } from './profileEvidence.js';
import { key, turnsFor } from './speakerRetrieval.js';
import { looksLikeFullName, surnameOf } from '../parse/nameNormalize.js';

type Doc = ReturnType<typeof readIdentitySource>;
type Turn = Doc['speech'][number];
type Signal = { surname: string; title: string; absent?: Turn; pairs: [Turn, Turn][] };
const unavailable = /(?:还在开会|还没来|不在场|还没上线|暂时不在)/;
const normalize = (s: string) => s.replace(/长$/, '');

export function addressSignals(doc: Doc, label: string): Signal[] {
  if (!/^(?:[a-z][a-z._\d-]*|\d{2,5}[-－].+|.*会议室.*|(?:发言人|说话人)\s*\d+)$/i.test(label)) return [];
  const turns = turnsFor(doc, label);
  const signals = new Map<string, Signal>();
  const absent = new Map<string, Turn>();
  for (let i = 0; i < turns.length; i++) {
    const reply = turns[i];
    if (key(reply.speaker) !== key(label)) continue;
    const away =
      /([\u4e00-\u9fa5](?:处长?|局长?|科长?|主任|经理|总))(?=还在开会|还没来|不在场|还没上线|暂时不在)/.exec(
        reply.text,
      );
    if (away) {
      absent.set(normalize(away[1]), reply);
      continue;
    }
    const call = turns[i - 1];
    if (
      !call ||
      key(call.speaker) === key(label) ||
      reply.line - call.line > 5 ||
      unavailable.test(reply.text) ||
      reply.text.trim().length < 4
    )
      continue;
    const hit =
      /(?:谢谢|感谢|(?:^|[，。！？,!?\s])(?:那|诶那|好{1,4})?)([\u4e00-\u9fa5](?:处长?|局长?|科长?|主任|经理|总))(?=[，。！？,!?\s]|您|你|那行|$)/.exec(
        call.text,
      );
    if (!hit || !surnameOf(hit[1][0])) continue;
    const title = normalize(hit[1]);
    const earlier = absent.get(title);
    const after = call.text.slice(call.text.indexOf(hit[1]) + hit[1].length);
    if (!earlier && !/^(?:那行[，,]那)?[您你]/.test(after)) continue;
    const signal = signals.get(title) ?? { surname: title[0], title, pairs: [] as [Turn, Turn][] };
    if (earlier && earlier !== signal.absent) {
      signal.pairs = [];
      signal.absent = earlier;
    }
    signal.pairs.push([call, reply]);
    signals.set(title, signal);
  }
  return [...signals.values()].filter((s) => s.absent || s.pairs.length >= 2);
}

export function matchAddress(
  signals: Signal[],
  name: string,
  facts: ProfileFact[],
  meeting: { id: string; title: string; date: string | null; doc: Doc },
) {
  if (!looksLikeFullName(name) || /总|老师|主任|经理|处长|局长/.test(name)) return;
  const signal = signals.find((s) => surnameOf(name) === s.surname);
  if (!signal || signals.some((s) => s.surname !== signal.surname)) return;
  const { absent, pairs, title } = signal;
  const { doc } = meeting;
  const time = (t: Turn) =>
    doc.lines[(t.headerLine ?? t.line) - 1]?.match(/\d{1,3}:\d\d:\d\d/)?.[0] ?? '第' + t.line + '行';
  for (const fact of facts) {
    if (
      fact.state !== 'verified' ||
      !fact.sources.length ||
      fact.sources.some(
        (s) => s.meetingId === meeting.id || !s.date || !meeting.date || s.date > meeting.date,
      )
    )
      continue;
    const role =
      !title.endsWith('总') && fact.field === '会议所载岗位或职责' && fact.value.includes(title.slice(1));
    const org = fact.field === '单位' && title.endsWith('总') && !absent;
    if (!role && !org) continue;
    const term = org ? fact.value.replace(/集团$|有限公司$/, '') : fact.value.slice(0, 2);
    if (term.length < 2) continue;
    const context = doc.lines.find(
      (line) => line.includes(term) && (org || /管理|部门|主管|申报|推荐|项目/.test(line)),
    );
    if (!context) continue;
    const lines = [...(absent ? [absent] : []), ...pairs.slice(-3).flat()];
    const excerpts = lines.map((t) => ({ line: t.line, text: lineExcerpt(doc.lines[t.line - 1], title) }));
    const contextLine = doc.lines.indexOf(context) + 1;
    if (!lines.some((t) => t.line === contextLine))
      excerpts.push({ line: contextLine, text: lineExcerpt(context, term) });
    const reasons = [
      absent
        ? time(absent) +
          ' 称对方尚未到场，' +
          time(pairs[0][1]) +
          ' 回应“' +
          title +
          '”，疑似换人，仅登记参会'
        : pairs.length + ' 次被称为“' + title + '”后接话',
    ];
    reasons.push('往期已核实' + (org ? '单位' : '职务') + '为' + fact.value + '，本场也提及“' + term + '”');
    return {
      attendanceOnly: !!absent,
      score: absent ? 0.5 : 0.65,
      reasons,
      sources: [
        {
          meetingId: meeting.id,
          title: meeting.title,
          date: meeting.date,
          excerpts: excerpts.sort((a, b) => a.line - b.line),
        },
        ...fact.sources,
      ],
    };
  }
}
