import { addressSignals, matchAddress } from './addressCandidates.js';
import type { DatabaseAdapter } from '../types.js';
import { isLikelyNonPerson, legacyNormalizeName } from '../parse/participantExtractor.js';
import { identifiableName } from './participantLane.js';
import { candidateClues, type readIdentitySource } from './identitySource.js';
import { evidenceDirectory, loadProfileEvidence, type EvidencePerson } from './profileEvidenceStore.js';
import { lineExcerpt, type EvidenceCitation, type ProfileFact } from './profileEvidence.js';

const key = (s: string) => legacyNormalizeName(s).normalize('NFKC').toLowerCase().trim();
const aliasField = /^(?:人工确认花名|已核实花名|已核实会议显示名|会议显示名)(?:（.*）)?$/u;
function recordedName(f: {field: string; value: string}) {
  if (aliasField.test(f.field)) return f.value;
  if (f.field !== '实名发言头') return '';
  const suffix = /\(([^()]+)\)$/u.exec(f.value.normalize('NFKC'))?.[1] ?? '';
  return /经理|总监|产品|运营|会议|公司|部门|代表|嘉宾|主持|负责人|总裁|工程师|^PM$/iu.test(suffix) ? '' : identifiableName(suffix);
}
const roleField = '会议所载岗位或职责';
interface Pending { id: string; raw_label: string; normalized_label: string; role?: string | null }
export interface MeetingParticipantCandidate {
  person: { id: string; canonicalName: string; aliases: string[]; role: string | null; org: string | null; personKind: string | null };
  attendanceOnly?: boolean;
  attendanceRecorded?: boolean;
  score: number; reasons: string[]; sources: EvidenceCitation[];
}

export async function rankMeetingCandidates(db: DatabaseAdapter, workspaceId: string, meeting: {
  id: string; doc: ReturnType<typeof readIdentitySource>; title: string; date: string | null;
}, pending: Pending[]) {
  const doc = meeting.doc;
  const directory = await evidenceDirectory(db, workspaceId);
  const inputs = pending.map(row => {
    const label = identifiableName(legacyNormalizeName(row.raw_label)) ? key(row.normalized_label) : '';
    const clues = candidateClues(doc, row.raw_label);
    const names = new Set([label, ...clues.map(c => key(c.value))].filter(Boolean));
    return { row, label, clues, names, signals: addressSignals(doc, row.raw_label), role: row.role?.trim() || '' };
  });
  function matchFact(input: typeof inputs[number], f: { field: string; value: string }) {
    const name = recordedName(f);
    if (name) return input.names.has(key(name));
    return [roleField, '单位', '参与项目'].includes(f.field) && !!input.role && f.value.length > 1 && input.role.includes(f.value);
  }
  const factsOf = (p: EvidencePerson) => [...p.history?.facts ?? [], ...p.live.flatMap(l => l.evidence.facts)];
  const shortlist = directory.filter(p => (!p.person_kind || p.person_kind === 'person') && identifiableName(p.canonical_name) &&
    !isLikelyNonPerson(p.canonical_name) && inputs.some(i =>
      i.signals.some(s => p.canonical_name.startsWith(s.surname)) ||
      [p.canonical_name, ...p.aliases].some(n => i.names.has(key(n))) ||
      (i.role && p.role?.includes(i.role)) || factsOf(p).some(f => recordedName(f) && matchFact(i, f))));
  const evidence = await loadProfileEvidence(db, workspaceId, shortlist);
  const result = new Map<string, MeetingParticipantCandidate[]>();
  for (const input of inputs) {
    const candidates: MeetingParticipantCandidate[] = [];
    const addressed: MeetingParticipantCandidate[] = [];
    for (const p of shortlist) {
      const facts = evidence.get(p.id)?.facts ?? [];
      const current = facts.filter(f => f.state === 'verified' && f.sources.every(c => c.meetingId !== meeting.id));
      const sources = new Map<string, EvidenceCitation>();
      const addSource = (c: EvidenceCitation) => {
        const old = sources.get(c.meetingId);
        if (!old) sources.set(c.meetingId, { ...c, excerpts: [...c.excerpts] });
        else for (const e of c.excerpts) if (!old.excerpts.some(x => x.line === e.line)) old.excerpts.push(e);
      };
      const usableField = (field: (f: {field: string; value: string}) => boolean) =>
        !factsOf(p).some(field) || current.some(field);
      const aliases = p.aliases.filter(a => usableField(f => aliasField.test(f.field) && key(f.value) === key(a)));
      const address = matchAddress(input.signals, p.canonical_name, current, meeting);
      if (address) addressed.push({ ...address, person: {id:p.id, canonicalName:p.canonical_name,
        aliases, role:p.role, org:p.org, personKind:p.person_kind} });
      const reasons: string[] = [];
      let score = 0;
      if (input.label && key(p.canonical_name) === input.label) { score = 1; reasons.push('规范名精确匹配'); }
      if (input.label && aliases.some(a => key(a) === input.label)) { score = Math.max(score, 0.95); reasons.push('别名精确匹配'); }
      const contextual = (f: ProfileFact) => !meeting.date || f.sources.some(c => c.date && c.date <= meeting.date!);
      if (input.role && p.role?.includes(input.role) && usableField(f => f.field === roleField && f.value === p.role) &&
          (!factsOf(p).some(f => f.field === roleField && f.value === p.role) ||
            current.some(f => f.field === roleField && f.value === p.role && contextual(f)))) {
        score += p.role === input.role ? 0.25 : 0.15;
        reasons.push(p.role === input.role ? '角色匹配' : '角色近似匹配');
      }
      const matches = current.filter(f => matchFact(input, f) && (recordedName(f) || contextual(f)));
      const names = [p.canonical_name, ...aliases, ...matches.map(recordedName).filter(Boolean)].map(key);
      for (const clue of input.clues.filter(c => names.includes(key(c.value)))) {
        score = Math.max(score, clue.kind === 'introduction' ? 1.15 : 0.65);
        reasons.push((clue.kind === 'introduction' ? '本场自我介绍' : '上一发言点名邀请') + '「' + clue.value + '」');
        addSource({ meetingId: meeting.id, title: meeting.title, date: meeting.date,
          excerpts: [{ line: clue.line, text: lineExcerpt(doc.lines[clue.line - 1], clue.value) }] });
      }
      for (const f of matches) {
        if (recordedName(f)) score = Math.max(score, f.field === '实名发言头' ? 0.7 : 1.05);
        reasons.push(f.field + '「' + f.value + '」');
        for (const c of f.sources) addSource(c);
      }
      // A whole department may share the same unit or project. Context breaks ties
      // only after a name, a direct handoff or a specific job already supports a candidate.
      if (score > 0 && matches.some(f => !recordedName(f))) score += 0.3;
      if (score > 0) candidates.push({ person: { id: p.id, canonicalName: p.canonical_name, aliases, role: p.role,
        org: p.org, personKind: p.person_kind }, score, reasons: [...new Set(reasons)], sources: [...sources.values()] });
    }
    // 不以同姓消除歧义，不覆盖明确的实名或自报。
    if (!candidates.length && addressed.length === 1) candidates.push(addressed[0]);
    result.set(input.row.id, candidates.sort((a,b) => b.score - a.score || a.person.canonicalName.localeCompare(b.person.canonicalName) ||
      a.person.id.localeCompare(b.person.id)).slice(0, 5));
  }
  return result;
}
