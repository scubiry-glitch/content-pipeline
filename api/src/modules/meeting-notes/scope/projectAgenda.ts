import type { SuggestDb } from './suggestRepository.js';
import { meetingHeading, type MeetingClue } from './subjectGrowth.js';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const negative = /仅提及|举例|比如|例如|备选|不涉及|并非|不参与|不属于|无关|不归属|排除/;
const generic =
  /^(项目|产品|业务|会议|公司|工作|问题|方案|管理|评估|系统|数据|计划|分析|讨论|安排|进度|合作|后续|流程|服务|平台|运营|技术)$/;

// 议程项由同一次提取产生，只作一场会的佐证。它们不能独立创建新项目。
export function agendaProject(m: MeetingClue, titles: string[], names: string[]) {
  if (titles.length < 2 || negative.test(m.title)) return;
  const heading = norm(meetingHeading(m.title));
  const agendas = [
    ...new Set(
      titles
        .map(norm)
        .map((t) => t.replace(/\s+/g, ' '))
        .filter(Boolean),
    ),
  ];
  const tokenized = (title: string) => {
    const bounds = new Set([...segmenter.segment(title)].map((w) => w.index));
    bounds.add(title.length);
    return {
      has: (key: string) => {
        for (let at = title.indexOf(key); at >= 0; at = title.indexOf(key, at + 1)) {
          if (bounds.has(at) && bounds.has(at + key.length)) return true;
        }
        return false;
      },
    };
  };
  const rows = agendas.map((t) => ({ t, words: tokenized(t) }));
  const headingWords = tokenized(heading);
  const candidates = [];
  for (const name of names) {
    const key = norm(name);
    if (key.length < 2 || generic.test(key)) continue;
    const hits = rows.filter(({ words, t }) => words.has(key) && !negative.test(t));
    if (hits.length < 2) continue;
    const leads = new Set(
      hits
        .filter(({ t }) => t.startsWith(key))
        .map(({ t }) => t.slice(key.length).replace(/[\p{P}\s\d]/gu, ''))
        .filter(Boolean),
    );
    const clauses = [
      ...new Set(
        norm(m.text)
          .split(/[。！？；;\n]/)
          .map((t) => t.trim())
          .filter((t) => t.includes(key)),
      ),
    ];
    const strong =
      leads.size >= 2 &&
      (hits.length * 2 > agendas.length || headingWords.has(key)) &&
      clauses.filter((t) => !negative.test(t) && tokenized(t).has(key)).length >= 2 &&
      !clauses.some((t) => /不涉及|不参与|不属于|不归属/.test(t));
    candidates.push({ name, strong });
  }
  if (candidates.length > 1) return 'ambiguous' as const;
  return candidates[0];
}

export async function readProjectAgendas(db: SuggestDb, ws: string, meetings: MeetingClue[]) {
  const result = new Map<string, string[]>();
  if (!meetings.length) return result;
  const ready = await db.query(
    "SELECT count(*)=3 AS ready FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('mn_agenda_items') AND NOT attisdropped AND attname IN ('meeting_id','workspace_id','title')",
  );
  if (!ready.rows[0]?.ready) return result;
  const { rows } = await db.query(
    `SELECT meeting_id::text AS id,title FROM mn_agenda_items
 WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[]) ORDER BY meeting_id,title`,
    [ws, meetings.map((m) => m.id)],
  );
  for (const { id, title } of rows) {
    if (!result.has(id)) result.set(id, []);
    result.get(id)!.push(title);
  }
  return result;
}
