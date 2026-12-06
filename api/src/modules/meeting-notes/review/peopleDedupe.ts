// review/peopleDedupe.ts — 花名册离线去重：在同一工作区内找疑似同一人的 mn_people 对（纯函数）
//
// 复用 personMatcher 的分层：把每个人的标准名当作「新出现的名字」，去匹配除自己以外的花名册。
//   auto=true  只给高置信：标准名/别名完全一致（含 NFKC、空格、大小写变体）、全名+称谓（田一总→田一）
//   auto=false 进候选队列等人工 / LLM：同音、名+称谓、仅姓称谓、近音近形
// 两人在同一场会议都有发言记录（speech_quality）→ 很可能是两个人，一律降为候选。
import { parseNameExpression, matchKey, normalizeName, isSpeakerPlaceholder } from '../parse/nameNormalize.js';
import { buildMatchIndex, matchPerson, AUTO_SCORE, type MatchTier } from '../runs/personMatcher.js';

export interface DedupePerson {
  id: string;
  canonicalName: string;
  aliases: string[];
  personKind: string | null;
  workspaceId: string | null;
  /** 事实表引用数，用于挑选保留哪一条 */
  refs: number;
  /** 有发言记录的会议 id */
  speakerMeetings: string[];
  createdAt?: string;
}

export interface DedupePair {
  a: string;
  b: string;
  target: string;
  source: string;
  tier: MatchTier;
  score: number;
  auto: boolean;
  workspaceId: string | null;
  evidence: { targetName: string; sourceName: string; via?: 'canonical' | 'alias' | 'core'; coPresent?: string[] };
}

const ELIGIBLE_KINDS = new Set<string | null>([null, 'person', 'unclear']);

export function pairKey(a: string, b: string): string {
  return a < b ? `${a}+${b}` : `${b}+${a}`;
}

function eligible(p: DedupePerson): boolean {
  if (!ELIGIBLE_KINDS.has(p.personKind ?? null)) return false;
  return parseNameExpression(p.canonicalName).kind === 'single';
}

/**
 * 能否自动合并：名字本身是「干净的单人名」，或「名字 + 恰好一个说话人占位」（易萌、说话人2 = 易萌就是说话人2）。
 * 带角色/机构注释（宁波银行/招商银行/…）或多个占位（说话人6、@Damon、说话人3 = 群体发言）的行只进候选。
 */
export function autoMergeableName(name: string): boolean {
  const e = parseNameExpression(name);
  if (e.kind !== 'single' || e.note) return false;
  const parts = normalizeName(name).split(/\s*[、,，;；/／]\s*/).filter(Boolean);
  if (parts.length === 1) return true;
  return parts.length === 2 && parts.filter((x) => isSpeakerPlaceholder(x)).length === 1;
}

function preferTarget(x: DedupePerson, y: DedupePerson): DedupePerson {
  const rank = (p: DedupePerson) => [p.refs, p.personKind === 'person' ? 1 : 0, p.aliases.length];
  const rx = rank(x), ry = rank(y);
  for (let i = 0; i < rx.length; i++) if (rx[i] !== ry[i]) return rx[i] > ry[i] ? x : y;
  const cx = x.createdAt ?? '', cy = y.createdAt ?? '';
  if (cx !== cy) return cx < cy ? x : y;
  return x.id < y.id ? x : y;
}

export function findDuplicatePairs(people: DedupePerson[], opts: { notSame?: Set<string> } = {}): DedupePair[] {
  const out = new Map<string, DedupePair>();
  const byWs = new Map<string, DedupePerson[]>();
  for (const p of people) {
    if (!eligible(p)) continue;
    const k = p.workspaceId ?? '∅';
    (byWs.get(k) ?? byWs.set(k, []).get(k)!).push(p);
  }

  for (const group of byWs.values()) {
    if (group.length < 2) continue;
    const byId = new Map(group.map((p) => [p.id, p]));
    const idx = buildMatchIndex(group.map((p) => ({ id: p.id, canonicalName: p.canonicalName, aliases: p.aliases, personKind: p.personKind })));

    for (const p of group) {
      const r = matchPerson(idx, p.canonicalName, { rejected: new Set([p.id]) });
      const hits: Array<{ id: string; tier: MatchTier; score: number; bound: boolean }> = [];
      if (r.personId) hits.push({ id: r.personId, tier: r.tier, score: r.score, bound: true });
      for (const c of r.candidates) {
        hits.push({ id: c.id, tier: c.tier, score: c.score, bound: r.tier === 'ambiguous' && c.tier === 'exact' });
      }

      for (const h of hits) {
        const q = byId.get(h.id);
        if (!q || q.id === p.id) continue;
        const key = pairKey(p.id, q.id);
        if (opts.notSame?.has(key)) continue;

        const sameCanonical = matchKey(normalizeName(p.canonicalName)) === matchKey(normalizeName(q.canonicalName));
        let target: DedupePerson, source: DedupePerson;
        if (h.tier === 'exact' && sameCanonical) {
          target = preferTarget(p, q);
          source = target === p ? q : p;
        } else {
          target = q;
          source = p;
        }
        const coPresent = p.speakerMeetings.filter((m) => q.speakerMeetings.includes(m));
        const autoTier = h.bound && (h.tier === 'exact' || h.tier === 'honorific');
        const pair: DedupePair = {
          a: p.id < q.id ? p.id : q.id,
          b: p.id < q.id ? q.id : p.id,
          target: target.id,
          source: source.id,
          tier: h.tier,
          score: h.bound ? (AUTO_SCORE[h.tier] ?? h.score) : h.score,
          auto: autoTier && coPresent.length === 0 && autoMergeableName(p.canonicalName) && autoMergeableName(q.canonicalName),
          workspaceId: p.workspaceId,
          evidence: {
            targetName: target.canonicalName,
            sourceName: source.canonicalName,
            via: h.tier === 'exact' ? (sameCanonical ? 'canonical' : 'alias') : h.tier === 'honorific' ? 'core' : undefined,
            ...(coPresent.length ? { coPresent } : {}),
          },
        };
        const cur = out.get(key);
        if (!cur || Number(pair.auto) > Number(cur.auto) || (pair.auto === cur.auto && pair.score > cur.score)) out.set(key, pair);
      }
    }
  }
  return [...out.values()].sort((x, y) => Number(y.auto) - Number(x.auto) || y.score - x.score);
}
