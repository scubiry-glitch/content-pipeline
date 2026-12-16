// A mention can receive a historical link. Only a named speech header proves attendance.
import { looksLikeFullName, matchKey, normalizeName, pinyinKey, stripHonorific } from '../parse/nameNormalize.js';
import { candidateClues, readIdentitySource } from '../review/identitySource.js';
import { buildMatchIndex, matchPerson, type MatcherMember } from '../runs/personMatcher.js';
import { audit } from '../runs/staged/attendance.js';

interface Review {
  raw: string;
  status: string;
  personId?: string | null;
  observedHash?: string;
  rejected?: string[];
}
export type VisiblePerson =
  | string
  | null
  | {
      id?: string;
      name?: string;
      rawLabel?: string;
      confirmedPersonId?: string | null;
      identityStatus?: string;
      role?: string;
    };
export interface RosterMeeting {
  id: string;
  content: string;
  canonicalId?: string;
  participants: Review[];
  mentions: Review[];
  overrides?: Record<string, string>;
  visible?: VisiblePerson[];
  attendanceReasons?: string[];
  references?: string[];
}
export interface RosterProof {
  meetingId: string;
  raw: string;
  lines: number[];
  hash: string;
  locked?: boolean;
}
export interface RosterProposal {
  name: string;
  action: 'create' | 'bind' | 'review';
  reason: 'repeated' | 'attested' | 'exact' | 'ambiguous' | 'insufficient' | 'channel';
  meetings: number;
  personId?: string;
  canonicalName?: string;
  evidence: RosterProof[];
  mentions: RosterProof[];
}

const roleOrDevice =
  /公司|团队|平台|老师|总监|总裁|经理|总理|董事|主任|员工|代表|银行|中心|集团|项目|部门|工作|产品|业务|研发|运营|嘉宾|主持|用户|客户|领导|专家|会议|发言|说话|办公室|接待室|洽谈室|书屋|海峡|同学|书记|助理|主管|技术|法务|机构|研究院|管理|总$|局$|组$|处$|方$|部$|厅$|长$|师$|哥$|姐$/u;
const account = /^([\p{Script=Han}]{2,4}|[a-zA-Z]{2,20})(?:\(([\p{L}\d._-]{1,24})\))?(?:@([\p{L}\d·]{2,32}))?$/u;

// Only accept a positive, numbered, one-to-one attestation. A name in the map
// still needs its own speech header; never assign all of "speaker 1" to it.
function attestations(lines: string[]) {
  const names = new Map<string, number>();
  const ids = new Set<string>();
  for (const [i, original] of lines.slice(0, 12).entries()) {
    const line = original.normalize('NFKC').trim();
    const m = /^(?:>\s*)?(?:发言人|说话人)对照(?:表)?\(([^()]{1,40}确认)\)\s*:\s*([^。]+)/u.exec(line);
    if (!m || /未|待|不|需|否|疑|取消|请|建议|假设|无|错误|撤|作废|拒绝|[?？]/u.test(m[1])) continue;
    for (const item of m[2].split(/[、,;]/)) {
      const entry = /^\s*(\d+)\s*=\s*([\p{Script=Han}]{2,4})(?:\([^()]*\))?\s*$/u.exec(item);
      if (!entry || ids.has(entry[1]) || names.has(entry[2])) return new Map<string, number>();
      names.set(entry[2], i + 1);
      ids.add(entry[1]);
    }
  }
  return names.size >= 2 ? names : new Map<string, number>();
}

function readSpeakers(content: string) {
  const doc = readIdentitySource(content);
  const headers = new Map<string, Set<number>>();
  const add = (label: string, line: number) => {
    if (!headers.has(label)) headers.set(label, new Set());
    headers.get(label)!.add(line);
  };
  for (const [i, row] of doc.speech.entries()) {
    if (!row.headerLine) continue;
    const next = doc.speech[i + 1];
    const continuation = next && !next.headerLine && next.speaker === row.speaker && !next.text.includes('@');
    if (/[\p{L}\d]/u.test(row.text) || (continuation && /[\p{L}\d]/u.test(next.text))) {
      add(row.speaker, row.headerLine);
    }
  }
  // The general parser does not retain an @organisation suffix.
  doc.lines.forEach((line, i) => {
    const m = /^\s*([^\s:：@]{2,36}@[\p{L}\d·]{2,32})\s*[(（]\d{1,3}:[0-5]\d:[0-5]\d[)）]\s*[:：].*[\p{L}\d]/u.exec(
      line,
    );
    if (m) add(m[1], i + 1);
  });
  return { doc, headers, attested: attestations(doc.lines) };
}

interface Group {
  evidence: RosterProof[];
  mentions: RosterProof[];
  accounts: Set<string>;
  units: Set<string>;
  attested: boolean;
  pending: boolean;
}

function realName(label: string) {
  return (
    /^[\p{Script=Han}]{2,4}$/u.test(label) &&
    looksLikeFullName(label) &&
    stripHonorific(label).form === 'none' &&
    !roleOrDevice.test(label)
  );
}

function labelKey(label: string) {
  return matchKey(account.exec(label.normalize('NFKC'))?.[1] ?? label);
}

export function visibleLabel(person: VisiblePerson) {
  return typeof person === 'string' ? person : String(person?.rawLabel || person?.name || '');
}

function blocked(m: RosterMeeting, key: string, owner: string | undefined, hash: string) {
  if (Object.entries(m.overrides ?? {}).some(([l, id]) => labelKey(l) === key && id !== owner)) return true;
  if (
    m.participants.some(
      (p) =>
        labelKey(p.raw) === key &&
        (p.status === 'rejected' ||
          (p.observedHash && p.observedHash !== hash) ||
          (p.personId && p.personId !== owner) ||
          (p.status === 'confirmed' && !p.personId)),
    )
  )
    return true;
  if (
    m.mentions.some(
      (p) =>
        labelKey(p.raw) === key &&
        (p.rejected?.length || (p.status === 'resolved' && !p.personId) || (p.personId && p.personId !== owner)),
    )
  )
    return true;
  return m.visible?.some((v) => {
    if (!v || typeof v === 'string' || labelKey(visibleLabel(v)) !== key) return false;
    const id = v.confirmedPersonId || (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v.id ?? '') && v.id);
    return (id && id !== owner) || (v.identityStatus && (!id || v.identityStatus === 'rejected'));
  });
}

export function planRoster(
  meetings: RosterMeeting[],
  people: Array<MatcherMember & { org?: string | null }>,
  ignored: string[],
): RosterProposal[] {
  const index = buildMatchIndex(people);
  const orgs = new Map(people.map((p) => [p.id, p.org]));
  const skip = new Set(ignored.map(matchKey));
  const groups = new Map<string, Group>();
  const channels = new Map<string, RosterProof[]>();
  const excluded = new Set<string>();
  const conflicts = new Set<string>();
  const hashes = new Map<string, string>();
  // Same-recording mappings and identical copies are transitive.
  const parent = new Map<string, string>();
  function root(k: string): string {
    while (parent.has(k)) k = parent.get(k)!;
    return k;
  }
  function join(a: string, b: string) {
    const x = root(a),
      y = root(b);
    if (x !== y) parent.set(x, y);
  }
  for (const m of meetings) {
    const { doc, headers, attested } = readSpeakers(m.content);
    hashes.set(m.id, doc.hash);
    join(m.id, doc.hash);
    if (m.canonicalId) join(m.id, m.canonicalId);
    const stamp = /原文[：:]\s*(20\d{12})(?!\d)/u.exec(doc.lines.slice(0, 3).join('\n'))?.[1];
    if (stamp) join(m.id, stamp);
    const shared =
      m.attendanceReasons?.includes('single_account_dialogue') ||
      (headers.size === 1 &&
        audit(m.content, [], [{ label: [...headers.keys()][0], chars: 0 }]).includes('single_account_dialogue'));
    const local = new Map<string, Set<string>>();
    for (const [raw, lines] of headers) {
      const parsed = account.exec(raw.normalize('NFKC'));
      if (!parsed || roleOrDevice.test(parsed[1]) || (parsed[2] && roleOrDevice.test(parsed[2]))) continue;
      const [, name, nick, org] = parsed;
      const key = matchKey(name);
      if (skip.has(key) || skip.has(matchKey(raw))) continue;
      if (!realName(name) && !index.byKey.has(key) && !/^[a-z]{2,20}$/i.test(name)) continue;
      const participant = m.participants.find((p) => matchKey(p.raw) === matchKey(raw));
      const owners = index.byKey.get(key);
      const owner = owners?.size === 1 ? [...owners][0] : undefined;
      if (blocked(m, key, owner, doc.hash) || (participant && participant.raw !== raw)) {
        conflicts.add(key);
        excluded.add(m.id + ':' + key);
        continue;
      }
      const locked =
        participant?.status === 'confirmed' || Object.keys(m.overrides ?? {}).some((l) => labelKey(l) === key);
      const differentIntro = candidateClues(doc, raw).some(
        (c) =>
          c.kind === 'introduction' &&
          realName(c.value) &&
          matchKey(c.value) !== key &&
          (!owner || !index.byKey.get(matchKey(c.value))?.has(owner)),
      );
      if (shared || differentIntro) {
        excluded.add(m.id + ':' + key);
        if (!locked && !m.mentions.some((p) => p.status === 'resolved' && labelKey(p.raw) === key)) {
          if (!channels.has(key)) channels.set(key, []);
          channels.get(key)!.push({ meetingId: m.id, raw, lines: [...lines].slice(0, 3), hash: doc.hash });
        }
        continue;
      }
      if (!local.has(key)) local.set(key, new Set());
      local.get(key)!.add(raw);
      if (local.get(key)!.size > 1) conflicts.add(key);
      if (!groups.has(key))
        groups.set(key, {
          evidence: [],
          mentions: [],
          accounts: new Set(),
          units: new Set(),
          attested: false,
          pending: false,
        });
      const group = groups.get(key)!;
      if (nick) group.accounts.add(matchKey(nick));
      if (org) group.units.add(org);
      const attestation = attested.get(name);
      if (attestation) group.attested = true;
      group.evidence.push({
        meetingId: m.id,
        raw,
        hash: doc.hash,
        locked,
        lines: [...(attestation ? [attestation] : []), ...[...lines].slice(0, 3)],
      });
      if (!locked) group.pending = true;
    }
  }

  for (const m of meetings) {
    const names = new Set(m.mentions.filter((p) => p.status === 'pending').map((p) => p.raw));
    for (const raw of m.references ?? []) names.add(raw);
    for (const raw of names) {
      const key = matchKey(raw),
        group = groups.get(key);
      if (!group || excluded.has(m.id + ':' + key)) continue;
      const ids = index.byKey.get(key);
      const owner = ids?.size === 1 ? [...ids][0] : undefined;
      if (blocked(m, key, owner, hashes.get(m.id)!)) continue;
      const exact = normalizeName(raw);
      if (raw !== exact || !account.test(exact) || !m.content.includes(exact)) continue;
      const location = m.content.slice(0, m.content.indexOf(exact)).split(/\r\n?|\n/u).length;
      group.mentions.push({ meetingId: m.id, raw, lines: [location], hash: hashes.get(m.id)! });
      group.pending = true;
    }
  }

  const proposals: RosterProposal[] = [];
  const sounds = new Map<string, string>();
  for (const key of groups.keys()) {
    const sound = pinyinKey(key),
      other = sounds.get(sound);
    if (sound && other) {
      conflicts.add(key);
      conflicts.add(other);
    }
    sounds.set(sound, key);
  }
  for (const [key, group] of groups) {
    if (!group.pending) continue;
    const { evidence, mentions, attested, accounts, units } = group;
    const name = account.exec(evidence[0].raw.normalize('NFKC'))![1];
    const count = new Set(evidence.map((e) => root(e.meetingId))).size;
    const ids = index.byKey.get(key);
    const owner = ids?.size === 1 ? index.members.get([...ids][0]) : undefined;
    const org = owner && orgs.get(owner.id);
    const knownAccounts = new Set(
      (owner?.aliases ?? []).flatMap((alias) => {
        const identity = account.exec(alias.normalize('NFKC'));
        return identity?.[2] && matchKey(identity[1]) === key ? [matchKey(identity[2])] : [];
      }),
    );
    const matched = matchPerson(index, name);
    const clash =
      conflicts.has(key) ||
      accounts.size > 1 ||
      units.size > 1 ||
      (org && units.size && !units.has(org)) ||
      (knownAccounts.size && [...accounts].some((a) => !knownAccounts.has(a))) ||
      [...(index.byPinyin.get(pinyinKey(key)) ?? [])].some((id) => id !== owner?.id) ||
      [...accounts].some((a) => [...(index.byKey.get(a) ?? [])].some((id) => id !== owner?.id)) ||
      (ids && (!owner || owner.personKind !== 'person')) ||
      (!owner && (matched.personId || matched.candidates.length));
    const strong = realName(name) && (attested || count >= 2);
    const action = clash ? 'review' : owner ? 'bind' : strong ? 'create' : 'review';
    const reason = clash
      ? 'ambiguous'
      : owner
        ? 'exact'
        : !strong
          ? 'insufficient'
          : attested
            ? 'attested'
            : 'repeated';
    proposals.push({
      name,
      action,
      reason,
      meetings: count,
      personId: owner?.id,
      canonicalName: owner?.canonicalName,
      evidence,
      mentions,
    });
  }
  for (const evidence of channels.values()) {
    const name = account.exec(evidence[0].raw.normalize('NFKC'))![1];
    proposals.push({
      name,
      action: 'review',
      reason: 'channel',
      evidence,
      mentions: [],
      meetings: new Set(evidence.map((e) => root(e.meetingId))).size,
    });
  }
  return proposals;
}
