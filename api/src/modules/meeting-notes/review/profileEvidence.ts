import { sourceHash, type BindingEvidence } from './identitySource.js';

interface Anchor { date?: string | null; meetingId: string; sourceHash: string; lines: number[] }
interface HistoricFact { field: string; value: string; evidence: Anchor[] }
interface HistoricMeeting { meetingId: string; labels: string[]; locations: Anchor[] }
export interface History { facts?: HistoricFact[]; confirmedMeetings?: HistoricMeeting[] }
export interface LiveEvidence { meetingId: string; id: string; label: string; evidence: BindingEvidence }
export interface EvidenceAsset {
  id: string; title: string; date: string | null; content: string;
  bindings: Array<{ id: string; label: string; personId: string | null; status: string }>;
}
export interface EvidenceCitation {
  meetingId: string; title: string; date: string | null; excerpts: Array<{ line: number; text: string }>;
}
export interface ProfileFact {
  field: string; value: string; state: 'verified' | 'needs_review'; sources: EvidenceCitation[];
}
export interface ProfileEvidence {
  facts: ProfileFact[];
  attendance: Array<{ meetingId: string; title: string; labels: string[]; sources: EvidenceCitation[] }>;
}

export function lineExcerpt(line: string, focus = '') {
  const text = line.trim();
  if (text.length <= 320) return text;
  const from = Math.max(0, text.indexOf(focus) - 90);
  return (from ? '…' : '') + text.slice(from, from + 320) + (from + 320 < text.length ? '…' : '');
}

/** Show a single sourced value on the card. Conflicting dated claims remain visible in the evidence list. */
export function profileFields(base: {role: string | null; org: string | null; aliases: string[]}, facts: ProfileFact[]) {
  const known = facts.filter(f => f.state === 'verified');
  function field(name: string, existing: string | null) {
    const values = new Set(known.filter(f => f.field === name).map(f => f.value));
    if (existing && (!facts.some(f => f.field === name && f.value === existing) || values.has(existing))) return existing;
    return values.size === 1 ? [...values][0] : null;
  }
  const aliases = facts.filter(f => ['已核实花名', '人工确认花名'].includes(f.field));
  const active = aliases.filter(f => f.state === 'verified').map(f => f.value);
  return { role: field('会议所载岗位或职责', base.role), org: field('单位', base.org),
    aliases: [...new Set([...base.aliases.filter(a => !aliases.some(f => f.value === a) || active.includes(a)), ...active])] };
}

export function prepareSources(assets: EvidenceAsset[]) {
  return new Map(assets.map(a => [a.id, {
    ...a, hash: sourceHash(a.content), lines: a.content.split(/\r\n?|\n/u),
  }]));
}

function distinctLabels(meeting: HistoricMeeting | undefined, asset: EvidenceAsset, personId: string) {
  const current = asset.bindings.filter(b => b.personId === personId && b.status === 'confirmed');
  return !meeting || meeting.labels.every(label => current.some(b => b.label === label));
}

export function projectProfileEvidence(personId: string, history: History | null, live: LiveEvidence[],
  assets: EvidenceAsset[] | ReturnType<typeof prepareSources>, withAttendance = true): ProfileEvidence {
  const docs = Array.isArray(assets) ? prepareSources(assets) : assets;
  const historical = new Map((history?.confirmedMeetings ?? []).map(m => [m.meetingId, m]));
  const result: ProfileEvidence = { facts: [], attendance: [] };
  function cite(ref: Anchor, focus = '', historicalBinding = true): EvidenceCitation | null {
    const doc = docs.get(ref.meetingId);
    if (!doc || ref.sourceHash !== doc.hash || (historicalBinding && !distinctLabels(historical.get(doc.id), doc, personId))) return null;
    if (!Array.isArray(ref.lines) || !ref.lines.every(n => Number.isInteger(n) && n > 0 && doc.lines[n - 1]?.trim())) return null;
    return { meetingId: doc.id, title: doc.title, date: ref.date ?? doc.date, excerpts: ref.lines.map(n =>
      ({ line: n, text: lineExcerpt(doc.lines[n - 1], focus) })) };
  }
  function add(field: string, value: string, refs: Anchor[], historicalBinding = true) {
    if (!field || !value || !refs?.length || refs.some(ref => !docs.has(ref.meetingId))) return;
    const citations = refs.map(ref => cite(ref, value, historicalBinding));
    const sources = citations.filter((c): c is EvidenceCitation => !!c && c.excerpts.length > 0);
    result.facts.push({ field, value, sources, state: sources.length === refs.length ? 'verified' : 'needs_review' });
  }
  for (const fact of history?.facts ?? []) add(fact.field, fact.value, fact.evidence);
  for (const row of live) {
    const doc = docs.get(row.meetingId);
    if (row.evidence.personId !== personId ||
        !doc?.bindings.some(b => b.id === row.id && b.personId === personId && b.status === 'confirmed')) continue;
    for (const fact of row.evidence.facts) {
      add(fact.field, fact.value, [{ meetingId: row.meetingId, sourceHash: row.evidence.sourceHash, lines: fact.lines }], false);
    }
  }
  if (withAttendance) {
    for (const doc of docs.values()) {
      const labels = doc.bindings.filter(b => b.status === 'confirmed' && b.personId === personId).map(b => b.label);
      if (!labels.length) continue;
      const meeting = historical.get(doc.id);
      const sources = (distinctLabels(meeting, doc, personId) ? meeting?.locations ?? [] : [])
        .map(ref => cite(ref)).filter((c): c is EvidenceCitation => !!c && c.excerpts.length > 0);
      for (const row of live.filter(l => l.meetingId === doc.id && l.evidence.personId === personId && labels.includes(l.label))) {
        if (!row.evidence.lines?.length) continue;
        const source = cite({ meetingId: doc.id, sourceHash: row.evidence.sourceHash, lines: row.evidence.lines }, '', false);
        if (source && !sources.some(s => s.meetingId === source.meetingId)) sources.push(source);
      }
      result.attendance.push({ meetingId: doc.id, title: doc.title, labels, sources });
    }
    result.attendance.sort((a,b) => a.title.localeCompare(b.title) || a.meetingId.localeCompare(b.meetingId));
  }
  return result;
}
