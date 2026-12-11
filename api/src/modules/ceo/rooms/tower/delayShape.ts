// Tower · 拖延的形状（CEO 房间标志 AI 功能 P5-3，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 核心问题：逾期不是随机的——哪一类承诺总在逾期（无日期 / 未点名 / 单点过载 / 某类项目）？根因在会上还是会后？
// 本文件只放纯函数：规则统计、结构归因、确定性发现、输入指纹。查库与 1 次模型归因在 delayShapeRun.ts。

import { createHash } from 'node:crypto';
import { daysOverdue, isOverdue } from './ledger.js';

export interface DelayCommitment {
  id: string;
  text: string;
  ownerName: string | null;
  unowned: boolean;
  status: string; // in_progress | late | at_risk | done
  dueAt: string | null;
  overdueDays: number;
  meetingId: string | null;
  meetingTitle: string;
  meetingDate: string;
  scopes: string[];
  slipped: boolean;
}

export interface DelayShapeFacts {
  commitments: DelayCommitment[];
  slippedEdges: number;
}

export interface DelayEvidence {
  meetingId: string;
  title: string;
  date: string;
  note?: string;
}

export type DelayFindingKind =
  | 'no_due_date_epidemic'
  | 'owner_bottleneck'
  | 'unassigned_responsibility'
  | 'chronic_slipped_cluster'
  | 'closure_gap';

export interface DelayFinding {
  kind: DelayFindingKind;
  severity: 'high' | 'medium' | 'low';
  text: string;
  evidence: DelayEvidence[];
}

export interface OwnerHotspot {
  owner: string;
  total: number;
  lateOrRisk: number;
  noDue: number;
  isSpeakerPlaceholder: boolean;
}

export interface ScopeHotspot {
  scope: string;
  total: number;
  lateOrRisk: number;
  noDue: number;
}

export interface DelayShapeAudit {
  totals: {
    total: number;
    open: number;
    done: number;
    late: number;
    atRisk: number;
    noDue: number;
    noDueShare: number;
    unownedOrSpeaker: number;
    unownedShare: number;
    slippedEdges: number;
  };
  rootCause: {
    inMeetingShare: number;
    postMeetingShare: number;
    verdict: 'in_meeting' | 'post_meeting' | 'mixed';
  };
  ownerHotspots: OwnerHotspot[];
  scopeHotspots: ScopeHotspot[];
  findings: DelayFinding[];
}

const SPEAKER_RE = /^(?:说话人\s*\d+|speaker\s*\d+|未知|待定|团队|大家|所有人)/i;
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function isSpeakerPlaceholder(name: string | null | undefined): boolean {
  const s = String(name ?? '').trim();
  if (!s) return true;
  return SPEAKER_RE.test(s);
}

function toEvidence(items: DelayCommitment[], max = 6): DelayEvidence[] {
  const seen = new Set<string>();
  const out: DelayEvidence[] = [];
  for (const c of items) {
    if (!c.meetingId || seen.has(c.meetingId)) continue;
    seen.add(c.meetingId);
    out.push({
      meetingId: c.meetingId,
      title: c.meetingTitle || '会议记录',
      date: c.meetingDate || '',
      note: c.text.slice(0, 80),
    });
    if (out.length >= max) break;
  }
  return out;
}

export function buildDelayShape(facts: DelayShapeFacts): DelayShapeAudit {
  const all = facts.commitments;
  const total = all.length;
  const doneItems = all.filter((c) => c.status === 'done' || c.status === 'completed');
  const openItems = all.filter((c) => c.status !== 'done' && c.status !== 'completed');
  // G-T1：有截止日才算逾期（净逾期扣 7 天宽限，或被标记滑落/逾期）。无截止日一律不算。
  const isLate = (c: DelayCommitment) =>
    Boolean(c.dueAt) && (isOverdue(c.dueAt) || c.slipped || c.status === 'late');
  const lateItems = openItems.filter(isLate);
  const atRiskItems = openItems.filter((c) => c.status === 'at_risk' && !lateItems.includes(c));
  const problemItems = [...lateItems, ...atRiskItems];
  const noDueItems = openItems.filter((c) => !c.dueAt);
  const unownedItems = openItems.filter((c) => c.unowned || isSpeakerPlaceholder(c.ownerName));

  // 会上根因（无截止日或无明确具名责任人）vs 会后执行拖延（有死线、有具名责任人但仍逾期/slipped）
  const inMeetingDefects = openItems.filter((c) => !c.dueAt || c.unowned || isSpeakerPlaceholder(c.ownerName)).length;
  const postMeetingDefects = lateItems.filter((c) => !!c.dueAt && !c.unowned && !isSpeakerPlaceholder(c.ownerName)).length;
  const defectBase = inMeetingDefects + postMeetingDefects;
  const inMeetingShare = defectBase > 0 ? inMeetingDefects / defectBase : 0;
  const postMeetingShare = defectBase > 0 ? postMeetingDefects / defectBase : 0;
  const verdict: 'in_meeting' | 'post_meeting' | 'mixed' =
    inMeetingShare >= 0.65 ? 'in_meeting' : postMeetingShare >= 0.65 ? 'post_meeting' : 'mixed';

  // 按责任人聚合
  const byOwner = new Map<string, { total: number; lateOrRisk: number; noDue: number; items: DelayCommitment[]; speaker: boolean }>();
  for (const c of openItems) {
    const raw = (c.ownerName ?? '').trim();
    const label = raw || '未指派';
    const cur = byOwner.get(label) ?? { total: 0, lateOrRisk: 0, noDue: 0, items: [], speaker: c.unowned || isSpeakerPlaceholder(raw) };
    cur.total += 1;
    if (isLate(c) || c.status === 'at_risk') cur.lateOrRisk += 1;
    if (!c.dueAt) cur.noDue += 1;
    cur.items.push(c);
    byOwner.set(label, cur);
  }
  const ownerHotspots: OwnerHotspot[] = [...byOwner.entries()]
    .map(([owner, v]) => ({
      owner,
      total: v.total,
      lateOrRisk: v.lateOrRisk,
      noDue: v.noDue,
      isSpeakerPlaceholder: v.speaker,
    }))
    .sort((a, b) => b.lateOrRisk - a.lateOrRisk || b.total - a.total)
    .slice(0, 8);

  // 按项目/scope 聚合
  const byScope = new Map<string, { total: number; lateOrRisk: number; noDue: number; items: DelayCommitment[] }>();
  for (const c of openItems) {
    const scopes = c.scopes.length > 0 ? c.scopes : ['未归类项目'];
    for (const sc of scopes) {
      const cur = byScope.get(sc) ?? { total: 0, lateOrRisk: 0, noDue: 0, items: [] };
      cur.total += 1;
      if (isLate(c) || c.status === 'at_risk') cur.lateOrRisk += 1;
      if (!c.dueAt) cur.noDue += 1;
      cur.items.push(c);
      byScope.set(sc, cur);
    }
  }
  const scopeHotspots: ScopeHotspot[] = [...byScope.entries()]
    .map(([scope, v]) => ({ scope, total: v.total, lateOrRisk: v.lateOrRisk, noDue: v.noDue }))
    .sort((a, b) => b.lateOrRisk - a.lateOrRisk || b.total - a.total)
    .slice(0, 8);

  const findings: DelayFinding[] = [];
  const openCount = openItems.length;
  const noDueShare = openCount > 0 ? noDueItems.length / openCount : 0;
  const unownedShare = openCount > 0 ? unownedItems.length / openCount : 0;

  // 1. 无截止日期泛滥（会上根因）
  if (openCount > 0 && noDueShare >= 0.4) {
    findings.push({
      kind: 'no_due_date_epidemic',
      severity: noDueShare >= 0.6 ? 'high' : 'medium',
      text: `${pct(noDueShare)} 的在途承诺（${noDueItems.length}/${openCount}）没有截止日期——根因在会上：答应了事却不定死线，会后自然无从追责。`,
      evidence: toEvidence(noDueItems.slice(0, 12), 5),
    });
  }

  // 2. 单点责任人过载
  const namedOwners = ownerHotspots.filter((o) => !o.isSpeakerPlaceholder);
  const topNamed = namedOwners[0];
  if (topNamed && openCount > 0 && (topNamed.total / openCount >= 0.18 || topNamed.lateOrRisk >= 8)) {
    const share = topNamed.total / openCount;
    findings.push({
      kind: 'owner_bottleneck',
      severity: share >= 0.25 || topNamed.lateOrRisk >= 15 ? 'high' : 'medium',
      text: `「${topNamed.owner}」一人背负 ${topNamed.total} 条在途承诺（占全公司 ${pct(share)}），其中 ${topNamed.lateOrRisk} 条逾期/风险、${topNamed.noDue} 条无截止日——执行卡点高度集中在单人身上。`,
      evidence: toEvidence(byOwner.get(topNamed.owner)?.items.filter((x) => x.status === 'late' || x.status === 'at_risk' || !x.dueAt) ?? [], 5),
    });
  }

  // 3. 责任悬空 / 停留在「说话人 N」
  if (openCount > 0 && (unownedShare >= 0.08 || unownedItems.length >= 20)) {
    findings.push({
      kind: 'unassigned_responsibility',
      severity: unownedShare >= 0.15 ? 'high' : 'medium',
      text: `${unownedItems.length} 条在途承诺（${pct(unownedShare)}）没有具名责任人（空缺或停留在「说话人 1/2」），会上说了要做却没落到具体人头。`,
      evidence: toEvidence(unownedItems, 5),
    });
  }

  // 4. 明确逾期/滑坡热点聚类
  if (problemItems.length >= 5 || facts.slippedEdges >= 5) {
    const topScope = scopeHotspots.find((s) => s.scope !== '未归类项目' && s.lateOrRisk >= 2);
    const worst = [...lateItems].sort((a, b) => daysOverdue(b.dueAt) - daysOverdue(a.dueAt))[0];
    findings.push({
      kind: 'chronic_slipped_cluster',
      severity: lateItems.length >= 20 || facts.slippedEdges >= 20 ? 'high' : 'medium',
      text: `共 ${lateItems.length} 条已逾期、${atRiskItems.length} 条风险中（含 ${facts.slippedEdges} 条滑坡记录）`
        + (topScope ? `，最集中在「${topScope.scope}」（${topScope.lateOrRisk} 条逾期/风险）` : '')
        + (worst && daysOverdue(worst.dueAt) > 0 ? `；最长单条逾期 ${daysOverdue(worst.dueAt)} 天（「${worst.text.slice(0, 26)}」）。` : '。'),
      evidence: toEvidence(lateItems.sort((a, b) => daysOverdue(b.dueAt) - daysOverdue(a.dueAt)), 6),
    });
  }

  // 5. 闭环销账断层
  if (total >= 20 && doneItems.length / total < 0.05) {
    findings.push({
      kind: 'closure_gap',
      severity: 'medium',
      text: `${total} 条累计承诺中仅 ${doneItems.length} 条被标记完成（${((doneItems.length / total) * 100).toFixed(1)}%）——要么执行普遍烂尾，要么会后没人回账本销账，导致真实逾期被淹没在旧条目里。`,
      evidence: [],
    });
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  return {
    totals: {
      total,
      open: openCount,
      done: doneItems.length,
      late: lateItems.length,
      atRisk: atRiskItems.length,
      noDue: noDueItems.length,
      noDueShare,
      unownedOrSpeaker: unownedItems.length,
      unownedShare,
      slippedEdges: facts.slippedEdges,
    },
    rootCause: { inMeetingShare, postMeetingShare, verdict },
    ownerHotspots,
    scopeHotspots,
    findings,
  };
}

/** 输入指纹：承诺 id+status+dueAt 与 slipped 边数不变 → 跳过模型调用 */
export function delayShapeMemberHash(facts: DelayShapeFacts): string {
  const canon = JSON.stringify({
    c: facts.commitments.map((x) => `${x.id}:${x.status}:${x.dueAt ?? ''}`).sort(),
    s: facts.slippedEdges,
  });
  return createHash('sha256').update(canon).digest('hex');
}

// ─── 承诺漏斗（ADR-006 P6.13，协调房间主图） ───
// 与「拖延的形状」同一口径：「说话人 N / 未知 / 团队」等占位不算具名责任人；有截止日才谈逾期（7 天宽限）。
// 每一级都是上一级的子集：全部承诺 → 落到具名责任人 → 再定了截止日 → 已办结；逾期是第三级里没办结且过了宽限的。

export interface CommitmentFunnel {
  total: number;
  named: number;
  namedDue: number;
  namedDueDone: number;
  /** 第三级里已逾期（未办结、过了 7 天宽限或被标滑落/逾期） */
  namedDueLate: number;
  /** 全部承诺里已办结的（不论有没有截止日），供「仅 N 条销账」对照 */
  doneAll: number;
}

export function buildCommitmentFunnel(commitments: DelayCommitment[]): CommitmentFunnel {
  const isDone = (c: DelayCommitment) => c.status === 'done' || c.status === 'completed';
  const named = commitments.filter((c) => !c.unowned && !isSpeakerPlaceholder(c.ownerName));
  const namedDue = named.filter((c) => Boolean(c.dueAt));
  const namedDueDone = namedDue.filter(isDone);
  const namedDueLate = namedDue.filter((c) => !isDone(c) && (isOverdue(c.dueAt) || c.slipped || c.status === 'late'));
  return {
    total: commitments.length,
    named: named.length,
    namedDue: namedDue.length,
    namedDueDone: namedDueDone.length,
    namedDueLate: namedDueLate.length,
    doneAll: commitments.filter(isDone).length,
  };
}

// ─── 承诺进出（ADR-006 P6.13，替换「节奏视图」7×24 热力图：会议与截止日只有日期没有钟点） ───
// 每个时段：会上新增多少承诺；截止日落在该时段的有多少，其中已办结 / 已逾期（过 7 天宽限仍未办结）/ 其余（宽限内或未到期）。
// 只用日期，与漏斗同一份数据（拖延的形状的取数）。默认近 8 周（周一起）；近 8 周进出不足 10 条时改按月看近 8 个月。

export interface CommitmentFlowBucket {
  start: string;
  created: number;
  due: number;
  dueDone: number;
  dueLate: number;
}

export interface CommitmentFlow {
  unit: 'week' | 'month';
  buckets: CommitmentFlowBucket[];
}

const DAY = 86_400_000;
function mondayOf(day: string): string | null {
  const ms = Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const dow = (new Date(ms).getUTCDay() + 6) % 7; // 周一=0
  return new Date(ms - dow * DAY).toISOString().slice(0, 10);
}
function monthOf(day: string): string | null {
  return /^\d{4}-\d{2}/.test(day) ? `${day.slice(0, 7)}-01` : null;
}

function bucketStarts(today: string, unit: 'week' | 'month', count: number): string[] {
  if (unit === 'week') {
    const monday = mondayOf(today);
    if (!monday) return [];
    const ms = Date.parse(`${monday}T00:00:00Z`);
    return Array.from({ length: count }, (_, i) => new Date(ms - (count - 1 - i) * 7 * DAY).toISOString().slice(0, 10));
  }
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - (count - 1 - i), 1));
    return d.toISOString().slice(0, 10);
  });
}

function flowFor(commitments: DelayCommitment[], today: string, unit: 'week' | 'month', count: number): CommitmentFlowBucket[] {
  const keyOf = unit === 'week' ? mondayOf : monthOf;
  const slots = new Map(bucketStarts(today, unit, count).map((start) => [start, { start, created: 0, due: 0, dueDone: 0, dueLate: 0 }]));
  const isDone = (c: DelayCommitment) => c.status === 'done' || c.status === 'completed';
  const nowMs = Date.parse(`${today.slice(0, 10)}T12:00:00Z`);
  for (const c of commitments) {
    const ck = c.meetingDate ? keyOf(c.meetingDate) : null;
    const cb = ck ? slots.get(ck) : undefined;
    if (cb) cb.created += 1;
    const dk = c.dueAt ? keyOf(c.dueAt) : null;
    const db = dk ? slots.get(dk) : undefined;
    if (db) {
      db.due += 1;
      if (isDone(c)) db.dueDone += 1;
      else if (c.slipped || c.status === 'late' || isOverdue(c.dueAt, nowMs)) db.dueLate += 1;
    }
  }
  return [...slots.values()];
}

export const FLOW_MIN_EVENTS = 10;

export function buildCommitmentFlow(commitments: DelayCommitment[], today: string, count = 8): CommitmentFlow {
  const weekly = flowFor(commitments, today, 'week', count);
  const events = weekly.reduce((n, b) => n + b.created + b.due, 0);
  if (events >= FLOW_MIN_EVENTS) return { unit: 'week', buckets: weekly };
  return { unit: 'month', buckets: flowFor(commitments, today, 'month', count) };
}

// ─── 漏斗按会议月份拆开（ADR-006 P6.15）───
// 每条承诺只落进一个去向（互斥、加总 = 该月总数），按「卡在哪一级」归类：
// 已办结（不论有没有截止日）→ 没落到具名责任人 → 有人但没截止日 → 有截止日已逾期 → 有截止日未逾期（宽限内或未到期）。

export interface FunnelCohort {
  /** YYYY-MM-01；'earlier' = 更早或会议日期缺失 */
  month: string;
  total: number;
  done: number;
  unowned: number;
  noDue: number;
  late: number;
  open: number;
}

export function buildFunnelCohorts(commitments: DelayCommitment[], today: string, months = 6): FunnelCohort[] {
  const starts = bucketStarts(today, 'month', months);
  const empty = (month: string): FunnelCohort => ({ month, total: 0, done: 0, unowned: 0, noDue: 0, late: 0, open: 0 });
  const slots = new Map<string, FunnelCohort>([['earlier', empty('earlier')], ...starts.map((m) => [m, empty(m)] as const)]);
  const nowMs = Date.parse(`${today.slice(0, 10)}T12:00:00Z`);
  for (const c of commitments) {
    const mk = c.meetingDate ? monthOf(c.meetingDate) : null;
    const slot = (mk && slots.get(mk)) || slots.get('earlier')!;
    slot.total += 1;
    if (c.status === 'done' || c.status === 'completed') slot.done += 1;
    else if (c.unowned || isSpeakerPlaceholder(c.ownerName)) slot.unowned += 1;
    else if (!c.dueAt) slot.noDue += 1;
    else if (c.slipped || c.status === 'late' || isOverdue(c.dueAt, nowMs)) slot.late += 1;
    else slot.open += 1;
  }
  const earlier = slots.get('earlier')!;
  slots.delete('earlier');
  return earlier.total > 0 ? [earlier, ...slots.values()] : [...slots.values()];
}

// ─── 承诺日历（ADR-006 P6.15，承诺进出改成「星期 × 周」热力图，接近原节奏视图的样子但只用日期）───
// 每天：会上新增几条；截止日落在这天的几条，其中已办结 / 已逾期。默认近 26 周（周一起，到本周日）。

export interface CommitmentCalendarDay {
  date: string;
  created: number;
  due: number;
  dueDone: number;
  dueLate: number;
}

export interface CommitmentCalendar {
  start: string;
  today: string;
  days: CommitmentCalendarDay[];
}

export function buildCommitmentCalendar(commitments: DelayCommitment[], today: string, weeks = 26): CommitmentCalendar {
  const monday = mondayOf(today) ?? today.slice(0, 10);
  const startMs = Date.parse(`${monday}T00:00:00Z`) - (weeks - 1) * 7 * DAY;
  const days = Array.from({ length: weeks * 7 }, (_, i) => ({
    date: new Date(startMs + i * DAY).toISOString().slice(0, 10),
    created: 0,
    due: 0,
    dueDone: 0,
    dueLate: 0,
  }));
  const byDate = new Map(days.map((d) => [d.date, d]));
  const nowMs = Date.parse(`${today.slice(0, 10)}T12:00:00Z`);
  for (const c of commitments) {
    const cd = c.meetingDate ? byDate.get(c.meetingDate.slice(0, 10)) : undefined;
    if (cd) cd.created += 1;
    const dd = c.dueAt ? byDate.get(c.dueAt.slice(0, 10)) : undefined;
    if (dd) {
      dd.due += 1;
      if (c.status === 'done' || c.status === 'completed') dd.dueDone += 1;
      else if (c.slipped || c.status === 'late' || isOverdue(c.dueAt, nowMs)) dd.dueLate += 1;
    }
  }
  return { start: days[0].date, today: today.slice(0, 10), days };
}
