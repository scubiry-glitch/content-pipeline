// Compass · 言行对账（CEO 房间标志 AI 功能 P5-1，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 「说」= 你定义的战略主线（ceo_strategic_lines：main / branch / drift）
// 「做」= 近 N 周的会议，由模型逐场归到某条主线（或「不属于任何主线」）
// 「翻案」= 被你否掉的方案（mn_counterfactuals），后来有会议以 L2 validates 关系支持它
//
// 本文件只放纯函数：解析模型归类结果、确定性统计与发现、输入指纹。查库与调用模型在 sayDoRun.ts。

import { createHash } from 'node:crypto';

export type LineKind = 'main' | 'branch' | 'drift' | string;

export interface SayDoLine { id: string; name: string; kind: LineKind; description: string }
export interface SayDoMeeting { id: string; title: string; date: string; scopes: string[]; durationMin?: number | null }
export interface MeetingRef { meetingId: string; title: string; date: string; quote?: string }
export interface Overturned {
  counterfactualId: string;
  rejectedPath: string;
  rejectedIn: MeetingRef;
  supportedIn: MeetingRef;
  quote: string | null;
  status: string;
}

export interface SayDoFacts {
  windowWeeks: number;
  lines: SayDoLine[];
  meetings: SayDoMeeting[];
  overturned: Overturned[];
}

export type FindingKind = 'main_starved' | 'unmapped_hotspot' | 'drift_heavy' | 'overturned';
export interface SayDoFinding {
  kind: FindingKind;
  severity: 'high' | 'medium' | 'low';
  text: string;
  lineIds: string[];
  evidence: MeetingRef[];
}

export interface SayDoHotspot {
  name: string;
  meetings: number;
  evidence: MeetingRef[];
}

export interface SayDoAudit {
  windowWeeks: number;
  totals: { meetings: number; mapped: number; mainShare: number; unmappedShare: number };
  lines: Array<{ id: string; name: string; kind: LineKind; meetings: number; share: number; minutes?: number; timedMeetings?: number }>;
  findings: SayDoFinding[];
  overturned: Overturned[];
  /** 未归入任何战略线、但高频开会的项目热点（供罗盘一键“升为主线”） */
  hotspots?: SayDoHotspot[];
}

/** 模型输出 {"a":[[会议序号(1 起), 主线序号(1 起，0=不属于任何主线)], ...]} → meetingId → lineId | null */
export function parseAssignments(text: string, facts: Pick<SayDoFacts, 'lines' | 'meetings'>): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const s = String(text ?? '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return out;
  let obj: any;
  try { obj = JSON.parse(s.slice(i, j + 1)); } catch { return out; }
  const pairs = Array.isArray(obj?.a) ? obj.a : [];
  for (const p of pairs) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const mi = Number(p[0]);
    const li = Number(p[1]);
    if (!Number.isInteger(mi) || mi < 1 || mi > facts.meetings.length) continue;
    if (!Number.isInteger(li) || li < 0 || li > facts.lines.length) continue;
    const mid = facts.meetings[mi - 1].id;
    if (out.has(mid)) continue;
    out.set(mid, li === 0 ? null : facts.lines[li - 1].id);
  }
  return out;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const ref = (m: SayDoMeeting): MeetingRef => ({ meetingId: m.id, title: m.title, date: m.date });
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

export function buildSayDoAudit(facts: SayDoFacts, assignments: Map<string, string | null>): SayDoAudit {
  const total = facts.meetings.length;
  const byLine = new Map<string, SayDoMeeting[]>();
  const unmapped: SayDoMeeting[] = [];
  for (const m of facts.meetings) {
    const lid = assignments.get(m.id);
    if (lid) {
      const arr = byLine.get(lid) ?? [];
      arr.push(m);
      byLine.set(lid, arr);
    } else {
      unmapped.push(m);
    }
  }
  const share = (n: number) => (total > 0 ? n / total : 0);
  const lines = facts.lines.map((l) => {
    const meetings = byLine.get(l.id) ?? [];
    const durations = meetings.map(m => m.durationMin).filter((n): n is number => n != null && Number.isFinite(n) && n > 0);
    return { id: l.id, name: l.name, kind: l.kind, meetings: meetings.length, share: share(meetings.length),
      timedMeetings: durations.length, minutes: durations.reduce((sum, n) => sum + n, 0) };
  });
  const sumKind = (k: string) => lines.filter((l) => l.kind === k).reduce((a, l) => a + l.meetings, 0);
  const mainMeetings = sumKind('main');
  const driftMeetings = sumKind('drift');
  const findings: SayDoFinding[] = [];

  // 1. 主线零投入 / 投入极少
  const mains = lines.filter((l) => l.kind === 'main');
  const starved = mains.filter((l) => l.meetings === 0);
  const thin = mains.filter((l) => l.meetings > 0 && l.share < 0.03);
  if (total > 0 && (starved.length > 0 || thin.length > 0)) {
    const parts: string[] = [];
    if (starved.length) parts.push(`${starved.length} 条主线近 ${facts.windowWeeks} 周没有一场会：${starved.map((l) => `「${l.name}」`).join('、')}`);
    if (thin.length) parts.push(`${thin.map((l) => `「${l.name}」`).join('、')} 只占不到 3% 的会`);
    findings.push({
      kind: 'main_starved', severity: starved.length > 0 ? 'high' : 'medium',
      text: `你说它们是主线，但${parts.join('；')}。`,
      lineIds: [...starved, ...thin].map((l) => l.id), evidence: [],
    });
  }

  // 2. 不在战略里的热点（按项目聚类）
  const unmappedShare = share(unmapped.length);
  const byScope = new Map<string, SayDoMeeting[]>();
  for (const m of unmapped) for (const s of m.scopes) byScope.set(s, [...(byScope.get(s) ?? []), m]);
  const sortedScopes = [...byScope.entries()].sort((a, b) => b[1].length - a[1].length);
  const hotspots: SayDoHotspot[] = sortedScopes
    .filter(([, ms]) => ms.length >= 2)
    .slice(0, 6)
    .map(([name, ms]) => ({
      name,
      meetings: ms.length,
      evidence: ms.slice(0, 6).map(ref),
    }));
  if (total > 0 && unmappedShare >= 0.25) {
    const top = sortedScopes[0];
    const cluster = top && top[1].length >= 2 ? top : null;
    findings.push({
      kind: 'unmapped_hotspot', severity: unmappedShare >= 0.4 ? 'high' : 'medium',
      text: `${pct(unmappedShare)} 的会（${unmapped.length}/${total}）不属于任何战略线`
        + (cluster ? `，其中 ${cluster[1].length} 场集中在「${cluster[0]}」——它没有出现在你的战略里。` : '。'),
      lineIds: [],
      evidence: (cluster ? cluster[1] : unmapped).slice(0, 6).map(ref),
    });
  }

  // 3. 漂移线压过主线
  if (driftMeetings > 0 && driftMeetings > mainMeetings) {
    const drifts = lines.filter((l) => l.kind === 'drift' && l.meetings > 0).sort((a, b) => b.meetings - a.meetings);
    findings.push({
      kind: 'drift_heavy', severity: 'medium',
      text: `漂移线占了 ${driftMeetings} 场会，超过全部主线加起来的 ${mainMeetings} 场：${drifts.slice(0, 3).map((l) => `「${l.name}」${l.meetings} 场`).join('、')}。`,
      lineIds: drifts.map((l) => l.id),
      evidence: drifts.flatMap((l) => byLine.get(l.id) ?? []).slice(0, 6).map(ref),
    });
  }

  // 4. 被否方案翻案
  if (facts.overturned.length > 0) {
    const first = facts.overturned[0];
    const confirmedList = facts.overturned.filter((o) => o.status === 'active');
    const confirmed = confirmedList.length;
    // 决策被修订是正常沿革：单个已确认翻案只算 medium；≥2 个已确认，或支持它的会议本身就在主线上，才 high（D-R3）
    const mainLineIds = new Set(facts.lines.filter((l) => l.kind === 'main').map((l) => l.id));
    const touchesMain = confirmedList.some((o) => {
      const lid = assignments.get(o.supportedIn.meetingId);
      return lid != null && mainLineIds.has(lid);
    });
    findings.push({
      kind: 'overturned', severity: confirmed >= 2 || (confirmed >= 1 && touchesMain) ? 'high' : 'medium',
      text: `${facts.overturned.length} 个被你否掉的方案，后来有会议证据支持它（${confirmed} 个已确认，其余待复核）。例如「${first.rejectedPath}」（${first.rejectedIn.date} 否掉，${first.supportedIn.date} 出现支持）。`,
      lineIds: [],
      evidence: facts.overturned.slice(0, 6).map((o) => ({ ...o.supportedIn, quote: o.quote ?? undefined })),
    });
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return {
    windowWeeks: facts.windowWeeks,
    totals: { meetings: total, mapped: total - unmapped.length, mainShare: share(mainMeetings), unmappedShare },
    lines: lines.sort((a, b) => b.meetings - a.meetings),
    findings,
    overturned: facts.overturned,
    hotspots,
  };
}

/** 输入指纹：主线（id+kind）、会议 id、翻案 id 不变 → 跳过模型调用 */
export function sayDoMemberHash(facts: SayDoFacts): string {
  const canon = JSON.stringify({
    l: facts.lines.map((l) => `${l.id}:${l.kind}`).sort(),
    m: facts.meetings.map((m) => [m.id, m.durationMin ?? null].join(':')).sort(),
    o: facts.overturned.map((o) => o.counterfactualId).sort(),
    w: facts.windowWeeks,
  });
  return createHash('sha256').update(canon).digest('hex');
}
