import type { DatabaseAdapter } from '../types.js';
import { readIdentitySource } from './identitySource.js';
import { givenNameOf, looksLikeFullName, pinyinKey, surnameOf } from '../parse/nameNormalize.js';
import type { SpeakerClue } from './speakerClues.js';
import { key, type turnsFor } from './speakerRetrieval.js';

type Turns = ReturnType<typeof turnsFor>;
const titleAtStart =
  /^(?:好的?那?|那|了解|谢谢|明白|请问)?([\u4e00-\u9fa5](?:总|老师))(?=[，,。！？\s]|你|您|不好意思|这个|这种|我|$)/;
export const titleOf = (s: string) => {
  const title = titleAtStart.exec(s.trim())?.[1];
  return title && surnameOf(title[0]) ? title : undefined;
};
const roman = (s: string) => pinyinKey(s).replace(/\s/g, '').toLowerCase();

export function signedAccount(label: string) {
  const account = /^([\u4e00-\u9fa5]{2,4})(?:\(([\u4e00-\u9fa5]{2,4})\))?$/.exec(key(label));
  const full = account?.[1] ?? '';
  const addresses =
    looksLikeFullName(full) &&
    !/(?:总|老师|经理|会议室|团队|公司|主任|先生|女士|专家|主持人|发言人|用户|代表|同学|办公室|例会|助理|总监|教授)$/.test(
      full,
    )
      ? [full, givenNameOf(full), account?.[2]].filter((n): n is string => !!n && n.length >= 2)
      : [];
  return { full, addresses, hasAlias: !!account?.[2] };
}

// 不把同一设备或账号下的所有说话人合并。每个候选都附原话，供人复核。
export function dialogueClues(turns: Turns, label: string): SpeakerClue[] {
  const result: SpeakerClue[] = [];
  const target = key(label);
  const add = (name: string, reason: string, indices: number[], address = name) => {
    if (!name || result.some((c) => c.name === name)) return;
    const quotes = [...new Set(indices)]
      .sort((a, b) => a - b)
      .map((i) => {
        const t = turns[i];
        const at = Math.max(0, t.text.indexOf(address) - 40);
        return { line: t.line, text: t.text.slice(at, at + 220), target: key(t.speaker) === target };
      });
    if (quotes.some((q) => q.target) && quotes.some((q) => !q.target && q.text.includes(address)))
      result.push({ kind: 'dialogue', name, reason, quotes });
  };
  const calls = new Map<string, number[]>();
  const room = label.match(/^(.+)-视频中发言人-\d+$/)?.[1];
  // 全名只从个人账号读取，原话中的简称仅用于交叉核对。
  const { full, addresses } = signedAccount(label);
  for (let i = 1; i < turns.length; i++) {
    const reply = turns[i],
      call = turns[i - 1];
    if (key(reply.speaker) !== target || key(call.speaker) === target || reply.line - call.line > 5) continue;
    if (/^(?:好的?[，, ]*|嗯[，, ]*)?我(?:随时|在|可以|方便|来|说|负责|这边)/.test(reply.text.trim())) {
      const address = addresses.find((n) =>
        new RegExp(`(?:^|[，。！？,!?\\s])${n}[，, ]*(?:你|您|在吗|在的时候|方便吗|有空吗)`).test(call.text),
      );
      if (address) add(full, `账号姓名与点名“${address}”后的本人应答相符`, [i - 1, i], address);
    }
    if (addresses.length && call.text.startsWith(full)) {
      const action = /^[^，。！？,!?]{0,8}(问|确认|联系|核对|提交|安排)了吗[？?]/.exec(call.text.slice(full.length))?.[1];
      const answer = reply.text.slice(0, 24);
      const at = action ? answer.indexOf(action + '了') : -1;
      if (at >= 0 && !/他|她|代答|转述|不清楚|不知道/.test(answer.slice(0, at)))
        add(full, '全名提问后，该账号紧接着回答了同一事项', [i - 1, i]);
    }
    const title = titleOf(call.text);
    if (title) {
      const list = calls.get(title) ?? [];
      list.push(i);
      calls.set(title, list);
      if (titleOf(reply.text) && titleOf(reply.text) !== title)
        add(title, '双方相互称呼，需核对具体姓名', [i - 1, i]);
      else if (label.startsWith(title[0]) && /[?？]/.test(call.text))
        add(title, '称呼与账号姓氏一致，随后回答提问', [i - 1, i]);
    }
    const given = /(?:^|[，。！？,!?])([\u4e00-\u9fa5]{2,3})[，,]?你(?:说吧|来说|讲一下|先说)/.exec(
      call.text,
    )?.[1];
    if (given && reply.text.length >= 5 && !/^(?:要不|还是|然后|那个|现在|不然|可以|好的)$/.test(given))
      add(given, '被请发言后接话，保留转写用字', [i - 1, i]);
    const presenter = /(?:先请|有请|请)([\u4e00-\u9fa5]{2,3})老师.{0,12}(?:讲|说|介绍|分享)/.exec(call.text)?.[1];
    if (presenter && looksLikeFullName(presenter) && reply.text.length >= 6) {
      for (let j = i - 2; j >= Math.max(0, i - 25); j--) {
        if (turns[j].speaker !== call.speaker) continue;
        const intro = turns[j].text;
        if (!/邀请|请到/.test(intro)) continue;
        const announced = [...intro.matchAll(/([\u4e00-\u9fa5]{2,3})老师(?=.{0,24}(?:介绍|分享|讲解))/g)]
          .map((m) => m[1].slice(m[1].indexOf(presenter[0])))
          .find((n) => n[0] === presenter[0] && looksLikeFullName(n));
        if (!announced) continue;
        add(announced, announced === presenter ? '开场介绍与交接一致' : '开场介绍与交接用字不同，请核对讲解人', [
          j,
          i - 1,
          i,
        ]);
        break;
      }
      add(presenter, '主持人邀请讲解后接话，可能有转写误差', [i - 1, i]);
    }
    const pairFirst = /([\u4e00-\u9fa5]{2})[和、][\u4e00-\u9fa5]{2}(?:你们|两位)/.exec(call.text)?.[1];
    if (
      pairFirst &&
      turns[i + 1] &&
      turns[i + 1].speaker !== reply.speaker &&
      turns[i + 1].speaker !== call.speaker &&
      /我也|也没有|我这边/.test(turns[i + 1].text) &&
      /我这边|没有/.test(reply.text)
    )
      add(pairFirst, '两人被一起点名后按顺序回应，顺序和用字都需核对', [i - 1, i, i + 1]);
    if (/^[a-z]{4,24}$/i.test(label)) {
      for (const j of [i - 1, i - 2]) {
        const question = turns[j];
        if (!question || key(question.speaker) === target || reply.line - question.line > 7) continue;
        const pair = /([\u4e00-\u9fa5]{2})[和、]([\u4e00-\u9fa5]{2})(?:你们|两位)/.exec(question.text);
        if (!pair) continue;
        for (const name of pair.slice(1)) {
          if (roman(name) && target.endsWith(roman(name)))
            add(name, '联合点名后回应，称呼与账号拼音末尾吻合', [j, i]);
        }
      }
    }
  }
  for (const [title, indices] of calls) {
    if (indices.length >= 2 && !turns.some((t) => key(t.speaker) === target && titleOf(t.text) === title))
      add(
        title,
        '多次在该称呼之后接话，姓氏不足以确定全名',
        indices.slice(0, 2).flatMap((i) => [i - 1, i]),
      );
  }
  if (room && !result.length) {
    const end = turns.findIndex(
      (t) =>
        key(t.speaker) === target &&
        /会议结束|结束会议|先到这里/.test(t.text) &&
        /会议号|下一场|下个会/.test(t.text),
    );
    const time = turns[end]?.text.match(/\d{1,2}点/)?.[0];
    if (time) {
      const start = turns.findIndex(
        (t, j) =>
          j > 0 &&
          j < end &&
          key(t.speaker) === key(room) &&
          /开始|议题/.test(t.text) &&
          t.text.includes(time) &&
          titleOf(turns[j - 1].text),
      );
      if (start > 0 && titleOf(turns[start].text)) {
        const title = titleOf(turns[start - 1].text)!;
        if (
          title !== titleOf(turns[start].text) &&
          !turns.some((t) => key(t.speaker) === target && t.text.includes(title))
        )
          add(title, '开场和收尾均安排同一时间的下一场会议，可能是同一主持人，也可能换人', [
            start - 1,
            start,
            end,
          ]);
      }
    }
  }
  return result;
}

type Related = { id: string; title: string; content: string };
export function matchSignedSpeaker(clue: SpeakerClue, meetings: Related[]) {
  if (clue.kind !== 'dialogue' || !/^.(?:总|老师)$/.test(clue.name)) return;
  const terms = new Set(
    clue.quotes
      .filter((q) => q.target)
      .flatMap((q) => [...q.text.matchAll(/(?=([\u4e00-\u9fa5]{4}))/g)].map((m) => m[1]))
      .filter((t) => !/[我你他这那的了是有个们就以要会能什么一]/.test(t)),
  );
  if (!terms.size) return;
  const hits = new Map<
    string,
    { name: string; meetingId: string; title: string; line: number; text: string; term: string }
  >();
  for (const m of meetings) {
    for (const t of readIdentitySource(m.content).speech) {
      const name = t.speaker.trim();
      if (
        !name.startsWith(clue.name[0]) ||
        !looksLikeFullName(name) ||
        /(?:总|老师|经理|主任|先生|女士)$/.test(name)
      )
        continue;
      const term = [...terms].find((s) => t.text.includes(s));
      if (!term) continue;
      const start = Math.max(0, t.text.indexOf(term) - 40);
      if (!hits.has(name))
        hits.set(name, {
          name,
          meetingId: m.id,
          title: m.title,
          line: t.line,
          text: t.text.slice(start, start + 160),
          term,
        });
    }
  }
  return hits.size === 1 ? [...hits.values()][0] : undefined;
}

// 只找同一天且共用至少两个账号的另一场；相同逐字稿只取一份。
export async function attachRelatedSpeakers(
  db: DatabaseAdapter,
  workspaceId: string,
  meetingId: string,
  clues: SpeakerClue[],
) {
  const titles = clues.filter((c) => c.kind === 'dialogue' && /^.(?:总|老师)$/.test(c.name));
  if (!titles.length) return;
  const related = await db.query(
    `SELECT DISTINCT ON (md5(a.content)) a.id,a.title,left(a.content,90000) AS content
 FROM assets a JOIN assets current_meeting ON current_meeting.id=$2 AND current_meeting.workspace_id=$1
 WHERE a.workspace_id=$1 AND a.id<>$2 AND a.type='meeting_minutes' AND NOT a.is_deleted
 AND a.content<>current_meeting.content AND left(a.metadata->>'occurred_at',10)=left(current_meeting.metadata->>'occurred_at',10)
 AND left(a.metadata->>'occurred_at',10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 AND (SELECT count(DISTINCT x.raw_label) FROM mn_meeting_participants x
 JOIN mn_meeting_participants y ON y.meeting_id=$2 AND y.raw_label=x.raw_label
 WHERE x.meeting_id=a.id AND x.status<>'rejected' AND y.status<>'rejected'
 AND x.raw_label !~ '^(说话人|发言人|speaker)')>=2
 ORDER BY md5(a.content),a.id LIMIT 8`,
    [workspaceId, meetingId],
  );
  for (const clue of titles) clue.related = matchSignedSpeaker(clue, related.rows);
}
