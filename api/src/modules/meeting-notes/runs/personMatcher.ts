// runs/personMatcher.ts — 人名 → mn_people 的分层匹配（纯函数，无 IO）
//
//   L0 本场绑定   : 本场已确认的标签（说话人2 → 某人）
//   L1 exact      : canonical / 别名（NFKC + 大小写无关）；多人共用 → 参会人消歧，否则 ambiguous
//   L2 honorific  : 剥称谓。全名+称谓（田一总）直接绑；仅姓（王总/老王）、名+称谓（一帆总）只在本场参会人里唯一时绑
//   L3 pinyin     : 同音（ASR 错字）。三字及以上名工作区唯一即绑；二字名需是本场参会人
//   L4 fuzzy      : 近音（l/n、in/ing、zh/z）或同姓字形差 1 —— 永远只给候选，不自动绑
//
// 称呼记录（callSign）：人工确认「某称呼 → 某人」时，随人记下称呼和当时的单位（如 胡总 / 零售部）。
// 它不单独触发自动绑定；作用是 (1) 本场有多个同姓参会人时按「稿里提到过的单位」区分，
// (2) 否则排在该称呼候选的最前面，供复核页一键确认。
//
// 「宁可送人工，也不绑错」：只有唯一命中才自动绑定，其余带候选返回。
import {
  normalizeName, matchKey, parseNameExpression, stripHonorific, isCjkName,
  pinyinKey, fuzzyPinyinKey, editDistance, surnameOf, givenNameOf, looksLikeFullName, cleanAlias,
  splitMixedScript, romanizedKeys, isSpeakerPlaceholder,
} from '../parse/nameNormalize.js';

export interface MatcherMember {
  id: string;
  canonicalName: string;
  aliases: string[];
  personKind?: string | null;
  /** 人工确认过的称呼（胡总 / 一帆总）及当时的单位 */
  callSigns?: CallSign[];
}

export interface CallSign { label: string; unit?: string | null }

export type MatchTier =
  | 'meeting_binding' | 'exact' | 'honorific' | 'given' | 'pinyin' | 'fuzzy'
  | 'call_sign' | 'ambiguous' | 'placeholder' | 'compound' | 'ignored' | 'none';

export interface MatchCandidate { id: string; name: string; tier: MatchTier; score: number }

export interface MatchResult {
  personId: string | null;
  tier: MatchTier;
  score: number;
  normalized: string;
  candidates: MatchCandidate[];
}

export interface MatchContext {
  /** 本场参会人（已知出现在本场的 mn_people.id） */
  attendeeIds?: Set<string>;
  /** 本场标签绑定：matchKey(label) → personId */
  meetingBindings?: Map<string, string>;
  /** 工作区忽略名单：matchKey(name) */
  ignored?: Set<string>;
  /** 对这个名字已被人工驳回的候选 id */
  rejected?: Set<string>;
  /** 本场原文里出现过的单位（用于区分同称呼的不同人）；未提供时视为不清楚 */
  unitsInDoc?: Set<string>;
}

/** 模糊层只考虑这些分类（role/topic/section/metadata/placeholder 只允许精确命中） */
const FUZZY_KINDS = new Set<string | null>([null, 'person', 'unclear']);

export const AUTO_SCORE: Record<string, number> = {
  meeting_binding: 1, exact: 1, honorific: 0.9, given: 0.85, call_sign: 0.8, pinyin: 0.8, fuzzy: 0.55,
};

export interface MatchIndex {
  members: Map<string, MatcherMember>;
  byKey: Map<string, Set<string>>;
  byHonCore: Map<string, Set<string>>;
  bySurname: Map<string, Set<string>>;
  byGiven: Map<string, Set<string>>;
  byPinyin: Map<string, Set<string>>;
  byFuzzyPinyin: Map<string, Set<string>>;
  /** 只记了名（无姓）的成员名拼音：一濛 → yi meng */
  byGivenOnlyPinyin: Map<string, Set<string>>;
  /** 罗马化紧凑键：肖锦琨 ↔ Ken Jinkun Xiao */
  byRomanized: Map<string, Set<string>>;
  /** 派生名精确键（低于标准名/别名） */
  byDerived: Map<string, Set<string>>;
  /** 称呼记录：matchKey(称呼) → 成员 id */
  byCallSign: Map<string, Set<string>>;
  /** 称呼记录里各成员的单位：`${称呼键}\u0000${成员id}` → 单位（'' 表示未记单位） */
  callSignUnits: Map<string, Set<string>>;
  fuzzyNames: Array<{ id: string; name: string }>;
}

function add(map: Map<string, Set<string>>, k: string | null | undefined, id: string) {
  if (!k) return;
  let s = map.get(k);
  if (!s) map.set(k, (s = new Set()));
  s.add(id);
}

export function memberNames(m: MatcherMember): string[] {
  const out = new Set<string>();
  const c = normalizeName(m.canonicalName);
  if (c) out.add(c);
  for (const a of m.aliases ?? []) {
    const ca = cleanAlias(a);
    if (ca) out.add(ca);
  }
  return [...out];
}

/** 派生名（低优先级）：陈建刚-大成律所 → 陈建刚；孙正刚Marc → 孙正刚。含「说话人」等占位成分的条目不派生 */
export function derivedNames(m: MatcherMember): string[] {
  const out = new Set<string>();
  const own = new Set(memberNames(m).map(matchKey));
  for (const n of memberNames(m)) {
    if (isSpeakerPlaceholder(n)) continue;
    const e = parseNameExpression(n);
    if (e.kind === 'single' && e.names[0] && !own.has(matchKey(e.names[0]))) out.add(e.names[0]);
    const mix = splitMixedScript(n);
    if (mix && !own.has(matchKey(mix.cjk))) out.add(mix.cjk);
  }
  return [...out];
}

export function buildMatchIndex(members: MatcherMember[]): MatchIndex {
  const idx: MatchIndex = {
    members: new Map(), byKey: new Map(), byHonCore: new Map(), bySurname: new Map(),
    byGiven: new Map(), byPinyin: new Map(), byFuzzyPinyin: new Map(),
    byGivenOnlyPinyin: new Map(), byRomanized: new Map(), byDerived: new Map(), fuzzyNames: [],
    byCallSign: new Map(), callSignUnits: new Map(),
  };
  for (const m of members) idx_add(idx, m);
  return idx;
}

/** 标签是「姓 + 称谓」「名 + 称谓」或两字以内的名时，返回它的匹配键；全名、占位、其他表达返回 null */
export function callSignKeyOf(raw: string): string | null {
  const n = normalizeName(raw ?? '');
  if (!n || isSpeakerPlaceholder(n)) return null;
  const h = stripHonorific(n);
  if (h.form === 'surname' || h.form === 'given') return matchKey(n);
  if (h.form === 'none' && isCjkName(n) && n.length === 2 && !looksLikeFullName(n)) return matchKey(n);
  return null;
}

export function idx_add(idx: MatchIndex, m: MatcherMember): void {
  idx.members.set(m.id, m);
  for (const c of m.callSigns ?? []) {
    const k = matchKey(c.label ?? '');
    if (!k) continue;
    add(idx.byCallSign, k, m.id);
    const uk = `${k}\u0000${m.id}`;
    let units = idx.callSignUnits.get(uk);
    if (!units) idx.callSignUnits.set(uk, (units = new Set()));
    if (c.unit) units.add(c.unit);
  }
  const fuzzyOk = FUZZY_KINDS.has(m.personKind ?? null);
  for (const d of derivedNames(m)) add(idx.byDerived, matchKey(d), m.id);
  for (const name of [...memberNames(m), ...derivedNames(m)]) {
    const derived = !memberNames(m).includes(name);
    if (!derived) add(idx.byKey, matchKey(name), m.id);
    if (!fuzzyOk) continue;
    const h = stripHonorific(name);
    if (h.form === 'full' || h.form === 'given') add(idx.byHonCore, matchKey(h.core), m.id);
    const base = h.form === 'full' ? h.core : name;
    if (looksLikeFullName(base)) {
      add(idx.bySurname, surnameOf(base), m.id);
      add(idx.byGiven, givenNameOf(base), m.id);
    }
    if (isCjkName(base) && base.length >= 2) {
      add(idx.byPinyin, pinyinKey(base), m.id);
      add(idx.byFuzzyPinyin, fuzzyPinyinKey(base), m.id);
      idx.fuzzyNames.push({ id: m.id, name: base });
      if (!looksLikeFullName(base) && base.length <= 3) add(idx.byGivenOnlyPinyin, pinyinKey(base), m.id);
    }
    for (const rk of romanizedKeys(base)) add(idx.byRomanized, rk, m.id);
  }
}

/** 本场有多个候选人共用同一个称呼时，用称呼记录里的单位区分；稿里没提供单位信息则不区分 */
function matchCallSign(idx: MatchIndex, name: string, ctx: MatchContext, col: Collector): string | null {
  const key = matchKey(name);
  const ids = live(idx.byCallSign.get(key), ctx);
  if (!ids.length) return null;
  const unitsOf = (id: string) => {
    const u = idx.callSignUnits.get(`${key}\u0000${id}`);
    return u && u.size ? [...u] : [''];
  };
  const mentioned = (id: string) => ctx.unitsInDoc ? unitsOf(id).some((u) => !u || ctx.unitsInDoc!.has(u)) : true;
  const eligible = ids.filter(mentioned);
  const att = inAttendees(eligible, ctx);
  // 自动绑定仍只认本场参会人；称呼记录只负责在多个参会人之间按单位选出一个
  if (att.length === 1 && inAttendees(ids, ctx).length > 1) return att[0];
  for (const id of eligible) col.addAll([id], 'call_sign', 0.65);
  return null;
}

class Collector {
  private best = new Map<string, MatchCandidate>();
  constructor(private idx: MatchIndex, private ctx: MatchContext) {}
  addAll(ids: Iterable<string> | undefined, tier: MatchTier, score: number) {
    if (!ids) return;
    for (const id of ids) {
      if (this.ctx.rejected?.has(id)) continue;
      const cur = this.best.get(id);
      if (!cur || cur.score < score) {
        this.best.set(id, { id, name: this.idx.members.get(id)?.canonicalName ?? id, tier, score });
      }
    }
  }
  list(keepOrder = false): MatchCandidate[] {
    const att = this.ctx.attendeeIds;
    if (keepOrder) return [...this.best.values()].slice(0, 5);
    return [...this.best.values()]
      .sort((a, b) => Number(att?.has(b.id) ?? 0) - Number(att?.has(a.id) ?? 0) || b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, 5);
  }
}

function live(ids: Set<string> | undefined, ctx: MatchContext): string[] {
  return ids ? [...ids].filter((id) => !ctx.rejected?.has(id)) : [];
}

function inAttendees(ids: string[], ctx: MatchContext): string[] {
  return ctx.attendeeIds ? ids.filter((id) => ctx.attendeeIds!.has(id)) : [];
}

function hit(personId: string, tier: MatchTier, normalized: string, score = AUTO_SCORE[tier] ?? 1): MatchResult {
  return { personId, tier, score, normalized, candidates: [] };
}

export function matchPerson(idx: MatchIndex, raw: string, ctx: MatchContext = {}): MatchResult {
  const normalized = normalizeName(raw ?? '');
  const miss = (tier: MatchTier, candidates: MatchCandidate[] = []): MatchResult =>
    ({ personId: null, tier, score: 0, normalized, candidates });
  if (!normalized) return miss('none');

  const key = matchKey(normalized);
  const bound = ctx.meetingBindings?.get(key);
  if (bound) return hit(bound, 'meeting_binding', normalized);
  if (ctx.ignored?.has(key)) return miss('ignored');

  const expr = parseNameExpression(normalized);
  // L1a 整串精确：花名册里已有同名条目（含历史上按描述性标签建的行）时直接命中。
  // 裸占位（说话人1 / 未具名发言者）除外 —— 不同会议的「说话人1」不是同一个人，只能走本场绑定。
  const bare = expr.kind === 'placeholder' && !/→|->|=>/.test(normalized);
  if (!bare) {
    const whole = live(idx.byKey.get(key), ctx);
    if (whole.length === 1) return hit(whole[0], 'exact', normalized);
    if (whole.length > 1) {
      const att = inAttendees(whole, ctx);
      if (att.length === 1) return hit(att[0], 'exact', normalized, 0.95);
    }
  }
  if (expr.kind === 'placeholder') return miss('placeholder');
  if (expr.kind === 'empty') return miss('none');
  if (expr.kind === 'compound') {
    const col = new Collector(idx, ctx);
    for (const part of expr.names) {
      const r = matchPerson(idx, part, ctx);
      if (r.personId) col.addAll([r.personId], r.tier, r.score);
      else if (r.candidates[0]) col.addAll([r.candidates[0].id], r.candidates[0].tier, r.candidates[0].score * 0.9);
    }
    return miss('compound', col.list(true));
  }

  const name = expr.names[0];
  const nkey = matchKey(name);
  if (nkey !== key) {
    const b2 = ctx.meetingBindings?.get(nkey);
    if (b2) return hit(b2, 'meeting_binding', normalized);
    if (ctx.ignored?.has(nkey)) return miss('ignored');
  }
  const col = new Collector(idx, ctx);

  // L1 exact
  const exact = live(idx.byKey.get(nkey), ctx);
  if (exact.length === 1) return hit(exact[0], 'exact', normalized);
  if (exact.length > 1) {
    const att = inAttendees(exact, ctx);
    if (att.length === 1) return hit(att[0], 'exact', normalized, 0.95);
    col.addAll(exact, 'exact', 0.9);
    return miss('ambiguous', col.list());
  }

  // L1b 中英混写：孙正刚Marc → 孙正刚
  const mix = splitMixedScript(name);
  if (mix) {
    const ids = live(idx.byKey.get(matchKey(mix.cjk)), ctx);
    if (ids.length === 1) return hit(ids[0], 'exact', normalized, 0.95);
    col.addAll(ids, 'exact', 0.8);
  }

  // L1c 派生名：成员「陈建刚-大成律所」被叫「陈建刚」。唯一且是已审核真人才自动，否则候选
  const derived = live(idx.byDerived.get(nkey), ctx);
  if (derived.length) {
    const persons = derived.filter((id) => idx.members.get(id)?.personKind === 'person');
    if (derived.length === 1 && persons.length === 1) return hit(persons[0], 'exact', normalized, 0.9);
    const att = inAttendees(persons, ctx);
    if (att.length === 1) return hit(att[0], 'exact', normalized, 0.9);
    col.addAll(derived, 'exact', 0.75);
  }

  // L2 honorific / given
  const h = stripHonorific(name);

  // L2-pre 称呼记录：见文件头。只在「称呼」这一层介入，不越过精确匹配。
  const callSignHit = matchCallSign(idx, name, ctx, col);
  if (callSignHit) return hit(callSignHit, 'call_sign', normalized, AUTO_SCORE.call_sign);

  if (h.form === 'full') {
    const ids = [...new Set([...live(idx.byKey.get(matchKey(h.core)), ctx), ...live(idx.byHonCore.get(matchKey(h.core)), ctx)])];
    if (ids.length === 1) return hit(ids[0], 'honorific', normalized);
    const att = inAttendees(ids, ctx);
    if (att.length === 1) return hit(att[0], 'honorific', normalized);
    col.addAll(ids, 'honorific', 0.7);
  } else if (h.form === 'surname') {
    const ids = live(idx.bySurname.get(h.core), ctx);
    const att = inAttendees(ids, ctx);
    if (att.length === 1) return hit(att[0], 'honorific', normalized, 0.85);
    col.addAll(ids, 'honorific', 0.5);
  } else if (h.form === 'given') {
    const exactCore = live(idx.byKey.get(matchKey(h.core)), ctx);
    // 单字名（浩哥 → 浩）太弱，只给候选
    if (exactCore.length === 1 && h.core.length >= 2) return hit(exactCore[0], 'honorific', normalized);
    const ids = [...new Set([...exactCore, ...live(idx.byGiven.get(h.core), ctx), ...live(idx.byHonCore.get(matchKey(h.core)), ctx)])];
    const att = inAttendees(ids, ctx);
    if (att.length === 1) return hit(att[0], 'given', normalized);
    col.addAll(ids, 'given', 0.6);
  } else if (isCjkName(name) && name.length === 2 && !looksLikeFullName(name)) {
    // 只叫名（一帆 → 王一帆）
    const ids = live(idx.byGiven.get(name), ctx);
    const att = inAttendees(ids, ctx);
    if (att.length === 1) return hit(att[0], 'given', normalized);
    col.addAll(ids, 'given', 0.6);
  }

  // L3 pinyin（同音）；名+称谓（一蒙总）用剥掉称谓后的名比
  const base = h.form === 'full' || (h.form === 'given' && h.core.length >= 2) ? h.core : name;

  // L3a 罗马化：Ken Jinkun Xiao ↔ 肖锦琨
  const roman = [...new Set(romanizedKeys(base).flatMap((k) => live(idx.byRomanized.get(k), ctx)))];
  if (roman.length) {
    const att = inAttendees(roman, ctx);
    if (att.length === 1) return hit(att[0], 'pinyin', normalized);
    col.addAll(roman, 'pinyin', 0.7);
  }

  // L3b 只记了名的人被叫全名：张一萌 → 一濛
  if (looksLikeFullName(base)) {
    const g = givenNameOf(base);
    if (g && g.length >= 2) {
      const ids = live(idx.byGivenOnlyPinyin.get(pinyinKey(g)), ctx);
      // 字面相同（张一萌 / 一萌）且在本场唯一才自动；仅同音（张玮珈 / 伟佳）只给候选
      const same = ids.filter((id) => memberNames(idx.members.get(id)!).some((n) => n === g));
      const att = inAttendees(same, ctx);
      if (att.length === 1) return hit(att[0], 'given', normalized);
      col.addAll(ids, 'given', 0.6);
    }
  }

  if (isCjkName(base) && base.length >= 2) {
    const ids = live(idx.byPinyin.get(pinyinKey(base)), ctx);
    const att = inAttendees(ids, ctx);
    if (att.length === 1) return hit(att[0], 'pinyin', normalized);
    if (ids.length === 1 && base.length >= 3 && (!ctx.attendeeIds || ctx.attendeeIds.size === 0 || att.length === 1)) {
      return hit(ids[0], 'pinyin', normalized);
    }
    col.addAll(ids, 'pinyin', 0.7);

    // L4 fuzzy：近音 / 同姓字形差 1（仅候选）
    col.addAll(live(idx.byFuzzyPinyin.get(fuzzyPinyinKey(base)), ctx), 'fuzzy', 0.55);
    if (base.length >= 3) {
      const sn = surnameOf(base);
      for (const f of idx.fuzzyNames) {
        if (f.name.length >= 3 && Math.abs(f.name.length - base.length) <= 1 && sn && surnameOf(f.name) === sn && editDistance(f.name, base) === 1) {
          col.addAll([f.id], 'fuzzy', 0.5);
        }
      }
    }
  }

  const cands = col.list();
  return miss('none', cands);
}
