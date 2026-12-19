import type { Angle } from './angles.js';
import { withdrawn, complete } from './changes.js';
import { digest } from './issues.js';
import type { Track } from './perspectives.js';

type Fact = Track['facts'][number];
type Row = { t: Track; f: Fact; text: string };
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const size = <T>(rows: T[], key: (r: T) => string) => new Set(rows.map(key)).size;

// Retrieve phrases from Stage agenda names. Names alone are never evidence.
function phrases(s: string) {
  const result = new Set<string>();
  let words: string[] = [];
  for (const w of segmenter.segment(s.slice(0, 80))) {
    if (w.segment === '者' && words.length) {
      words[words.length - 1] += '者';
      result.add(words.at(-1)!);
      continue;
    }
    if (!w.isWordLike || w.segment.length < 2 || /\d/u.test(w.segment)) {
      words = [];
      continue;
    }
    words.push(w.segment);
    words = words.slice(-3);
    for (let i = 0; i < words.length; i++) {
      const term = words.slice(i).join('');
      if (term.length >= 2 && term.length <= 14) result.add(term);
    }
  }
  return result;
}

export function lastingAngles(
  ws: string,
  scope: string | null,
  tracks: Track[],
  requested = new Set<string>(),
) {
  const owners = new Map<string, Set<string>>();
  const projects = new Map<string, Row[]>();
  for (const t of tracks) {
    if (t.archived) continue;
    for (const f of t.facts) {
      const keys = owners.get(f.id) ?? new Set<string>();
      keys.add(t.key);
      owners.set(f.id, keys);
      if (
        !f.project ||
        f.project.startsWith('pending:') ||
        !f.family ||
        !f.meetingId ||
        !Number.isSafeInteger(f.turn) ||
        !f.turn ||
        f.turn < 1 ||
        withdrawn(f) ||
        complete(f) ||
        f.state === 'superseded' ||
        !['decision', 'question', 'commitment'].includes(f.kind)
      )
        continue;
      const rows = projects.get(f.project) ?? [];
      rows.push({ t, f, text: normalized(f.text) });
      projects.set(f.project, rows);
    }
  }
  // Use the visible corpus clock so an archived replay and its current snapshot agree.
  let latest = 0;
  for (const rows of projects.values())
    for (const { f } of rows)
      if (owners.get(f.id)?.size === 1) latest = Math.max(latest, Date.parse(f.at ?? '') || 0);
  const found: { angle: Angle; recent: boolean; facts: Set<string> }[] = [];
  for (const [project, raw] of projects) {
    const rows = raw
      .filter((r) => owners.get(r.f.id)?.size === 1)
      .sort((a, b) => (b.f.at ?? '').localeCompare(a.f.at ?? '') || a.f.id.localeCompare(b.f.id));
    const objects = new Map<string, Row[]>();
    for (const row of rows) {
      if (!row.f.agenda) continue;
      const agenda = [...phrases(row.f.agenda)].map(normalized);
      const terms = new Set([...phrases(row.f.text)].map(normalized));
      for (const a of agenda) {
        for (const b of agenda) {
          if (a > b) continue;
          if (!terms.has(a) && !terms.has(b)) continue;
          if (a !== b && (a.includes(b) || b.includes(a))) continue;
          if (a === b && (a.length < 3 || /^[a-z]+$/.test(a))) continue;
          const pair = [...new Set([a, b])].sort().join('|');
          const list = objects.get(pair) ?? [];
          if (list.at(-1) !== row) list.push(row);
          objects.set(pair, list);
        }
      }
    }
    for (const [pair, rowsForPair] of objects) {
      if (rowsForPair.length < 2 && !requested.size) continue;
      const tokens = pair.split('|');
      const id = digest(['business-angle-v1', ws, scope, project, pair]);
      const seen = new Set<string>();
      // An object established in separate agendas can also occur under another agenda.
      const established = size(rowsForPair, (r) => r.f.family) >= 2;
      const pool =
        established && tokens.length === 1 ? rows.filter((r) => r.text.includes(pair)) : rowsForPair;
      const evidence = pool.filter(({ text }) => !seen.has(text) && seen.add(text));
      const meetings = size(evidence, (r) => r.f.family),
        count = size(evidence, (r) => r.t.key);
      const projectName = evidence[0].f.projectName;
      const recommended =
        established &&
        tokens.every((token) => evidence.some((r) => r.text.includes(token))) &&
        meetings >= 2 &&
        evidence.length >= 3 &&
        count >= 2 &&
        !tokens.includes(normalized(projectName ?? '')) &&
        evidence.some((r) => r.f.kind !== 'question');
      if (!recommended && !requested.has(id)) continue;
      const source = rowsForPair[0].f.agenda!.normalize('NFKC').replace(/\s+/gu, '');
      const order = [...tokens].sort((a, b) => normalized(source).indexOf(a) - normalized(source).indexOf(b));
      const term = order
        .map(
          (t) =>
            source.slice(normalized(source).indexOf(t), normalized(source).indexOf(t) + t.length).trim() || t,
        )
        .join(normalized(source).includes(order.join('')) ? '' : '与');
      const meetingsByFamily = new Map(
        [...new Set(evidence.map((r) => r.f.family))].map((name, i) => [name, i + 1]),
      );
      const matches = evidence.map(({ t, f }) => ({
        session: meetingsByFamily.get(f.family),
        agenda: f.agenda,
        factKind: f.kind,
        key: t.key,
        label: t.label,
        from: f.id,
        text: f.text,
        at: f.at,
        citation: { meetingId: f.meetingId, turn: f.turn! },
      }));
      const title = [projectName, term].filter(Boolean).join(' · ');
      const angle: Angle = {
        id,
        kind: 'business',
        asOf: latest,
        title,
        count,
        meetings,
        matches,
        recommended,
        version: digest([title, matches, meetings]),
      };
      const recent = latest - (Date.parse(matches[0].at ?? '') || 0) <= 30 * 86400000;
      found.push({ angle, recent, facts: new Set(matches.map((m) => m.from)) });
    }
  }
  const result: Angle[] = [];
  const used: Set<string>[] = [];
  let active = 0,
    old = 0;
  // Prioritise independent meetings, then distinct supporting facts. Never let a large line dominate.
  for (const item of found.sort(
    (a, b) =>
      Number(b.recent) - Number(a.recent) ||
      b.angle.meetings! - a.angle.meetings! ||
      b.facts.size - a.facts.size ||
      b.angle.count - a.angle.count ||
      b.angle.title.length - a.angle.title.length ||
      a.angle.id.localeCompare(b.angle.id),
  )) {
    const { angle, facts } = item;
    const duplicate =
      result.some((x) => (x.recommended || x.historical) && x.title === angle.title) ||
      used.some(
        (prev) => [...facts].filter((id) => prev.has(id)).length >= 0.55 * Math.min(prev.size, facts.size),
      );
    const historical = !item.recent;
    if (angle.recommended && !duplicate && (historical ? old : active) < 8) {
      used.push(facts);
      if (historical) {
        old++;
        angle.historical = true;
        angle.recommended = false;
      } else active++;
    } else if (requested.has(angle.id)) angle.recommended = false;
    else continue;
    result.push(angle);
  }
  return result;
}
