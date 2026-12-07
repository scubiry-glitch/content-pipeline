// api/src/modules/ceo/planning/generator.ts
// 纯确定性每日焦点（3–5 条）与每周复盘草稿生成器（ADR-006 P3.1，零 LLM，支持 memberHash 与 dependsOnIds）

import { buildViewMeta, type ViewMetaRowLike } from '../../../kernel/contracts/index.js';
import { BASIS_CHANGED_NOTICE, computeMemberHash, type VersionedRef } from '../l4/incremental.js';
import type {
  ConfidentialityLevel,
  DailyFocusItem,
  PlanningBundle,
  PlanningDependencyRef,
  PlanningLedgerInput,
  WeeklyReviewDraft,
} from './types.js';

const CONF_ORDER: Record<ConfidentialityLevel, number> = {
  public: 0,
  internal: 1,
  secret: 2,
};

export function normalizeConfidentiality(v: string | null | undefined): ConfidentialityLevel {
  if (v === 'public' || v === 'internal' || v === 'secret') return v;
  return 'internal';
}

export function maxConfidentiality(levels: Iterable<ConfidentialityLevel>): ConfidentialityLevel {
  let best: ConfidentialityLevel = 'public';
  let found = false;
  for (const lv of levels) {
    found = true;
    if (CONF_ORDER[lv] > CONF_ORDER[best]) best = lv;
  }
  return found ? best : 'internal';
}

function toMs(v: string | Date | null | undefined): number | null {
  if (!v) return null;
  const ms = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

function weekBoundsIso(nowIso: string): { weekStart: string; weekEnd: string } {
  const d = new Date(nowIso);
  const utcDay = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = (utcDay + 6) % 7;
  const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon));
  const sun = new Date(mon.getTime() + 6 * 86_400_000);
  return {
    weekStart: mon.toISOString().slice(0, 10),
    weekEnd: sun.toISOString().slice(0, 10),
  };
}

/**
 * 完全由账本数据（承诺 / 决策 / 假设 / 注意力）生成每日焦点（最多 5 条）与每周复盘草稿。
 * 输出附带确定性 memberHash 与结构化 dependsOnIds，便于增量跳过和前提失效标记。
 */
export function generatePlanningFromLedger(
  input: PlanningLedgerInput,
): Omit<PlanningBundle, 'cached' | 'dirty'> {
  const nowMs = Date.parse(input.nowIso);
  const sevenDaysMs = 7 * 86_400_000;
  const changedSet = new Set((input.basisChangedIds ?? []).map(String));

  // 1. 构造确定性 memberHash 输入节点集合
  const hashNodes: VersionedRef[] = [];
  for (const c of input.commitments) {
    hashNodes.push({
      id: `mn.commitment:${c.id}`,
      version: `${c.state}:${c.progress ?? ''}:${c.overdue_days ?? ''}:${c.due_at ? String(c.due_at) : ''}:${normalizeConfidentiality(c.confidentiality)}`,
      status: c.state,
    });
  }
  for (const d of input.decisions) {
    hashNodes.push({
      id: `mn.decision:${d.id}`,
      version: `${d.is_current !== false ? '1' : '0'}:${d.needs_review ? '1' : '0'}:${d.review_reason ?? ''}:${normalizeConfidentiality(d.confidentiality)}`,
      status: d.is_current === false ? 'superseded' : d.needs_review ? 'needs_review' : 'active',
    });
  }
  for (const a of input.assumptions) {
    hashNodes.push({
      id: `mn.assumption:${a.id}`,
      version: `${a.state ?? ''}:${a.grade ?? ''}:${(a.affected_decisions ?? []).length}:${normalizeConfidentiality(a.confidentiality)}`,
      status: a.state ?? 'unverified',
    });
  }
  for (const at of input.attention) {
    hashNodes.push({
      id: `ceo.attention:${at.project_id ?? at.project_name ?? 'unknown'}`,
      version: `${Number(at.hours ?? 0)}:${at.kind ?? ''}`,
    });
  }
  const memberHash = computeMemberHash({ nodes: hashNodes });

  // 2. 分类账本信号
  const scorecard = { total: 0, done: 0, onTrack: 0, atRisk: 0, slipped: 0, cancelled: 0 };
  const overdueCommitments: typeof input.commitments = [];
  const dueSoonCommitments: typeof input.commitments = [];

  for (const c of input.commitments) {
    scorecard.total += 1;
    if (c.state === 'done') scorecard.done += 1;
    else if (c.state === 'on_track') scorecard.onTrack += 1;
    else if (c.state === 'at_risk') scorecard.atRisk += 1;
    else if (c.state === 'slipped') scorecard.slipped += 1;
    else if (c.state === 'cancelled') scorecard.cancelled += 1;

    if (c.state === 'done' || c.state === 'cancelled') continue;
    const dueMs = toMs(c.due_at);
    const isOverdue = c.state === 'slipped' || (c.overdue_days != null && Number(c.overdue_days) > 0) || (dueMs != null && dueMs < nowMs);
    if (isOverdue) {
      overdueCommitments.push(c);
    } else if (c.state === 'at_risk' || (dueMs != null && dueMs <= nowMs + sevenDaysMs)) {
      dueSoonCommitments.push(c);
    }
  }

  overdueCommitments.sort((a, b) => Number(b.overdue_days ?? 0) - Number(a.overdue_days ?? 0) || a.id.localeCompare(b.id));
  dueSoonCommitments.sort((a, b) => (toMs(a.due_at) ?? Infinity) - (toMs(b.due_at) ?? Infinity) || a.id.localeCompare(b.id));

  const falsifiedAssumptions = input.assumptions
    .filter((a) => a.state === 'falsified')
    .sort((a, b) => (b.affected_decisions?.length ?? 0) - (a.affected_decisions?.length ?? 0) || a.id.localeCompare(b.id));

  const decisionChanges = input.decisions
    .filter((d) => d.is_current === false || Boolean(d.needs_review))
    .sort((a, b) => Number(b.is_current === false) - Number(a.is_current === false) || a.id.localeCompare(b.id));

  // 3. 注意力分布聚合（来自 Tower ceo_attention_alloc）
  const attMap = new Map<string, { projectId: string | null; projectName: string; hours: number }>();
  let totalHours = 0;
  for (const row of input.attention) {
    const hrs = Number(row.hours ?? 0);
    if (!Number.isFinite(hrs) || hrs <= 0) continue;
    totalHours += hrs;
    const key = row.project_id ?? row.project_name ?? 'unassigned';
    const cur = attMap.get(key) ?? {
      projectId: row.project_id ?? null,
      projectName: row.project_name || '未归属项目',
      hours: 0,
    };
    cur.hours += hrs;
    attMap.set(key, cur);
  }
  const attentionSummary = [...attMap.values()]
    .sort((a, b) => b.hours - a.hours || a.projectName.localeCompare(b.projectName))
    .map((x) => ({
      projectId: x.projectId,
      projectName: x.projectName,
      hours: Math.round(x.hours * 10) / 10,
      sharePct: totalHours > 0 ? Math.round((x.hours / totalHours) * 100) : 0,
    }));

  // 4. 组装每日焦点（3–5 条优先队列，绝不编造空项）
  const focusCandidates: Array<Omit<DailyFocusItem, 'rank'>> = [];

  const buildItem = (
    item: Omit<DailyFocusItem, 'rank' | 'confidentiality' | 'dependsOnIds' | 'basisChanged' | 'basisNotice'>,
    deps: PlanningDependencyRef[],
  ): Omit<DailyFocusItem, 'rank'> => {
    const depIds = [...new Set(deps.map((d) => d.id))];
    const basisChanged = depIds.some((id) => changedSet.has(id));
    return {
      ...item,
      confidentiality: maxConfidentiality(deps.map((d) => d.confidentiality)),
      dependsOnIds: depIds,
      dependencies: deps,
      basisChanged,
      basisNotice: basisChanged ? BASIS_CHANGED_NOTICE : null,
    };
  };

  for (const c of overdueCommitments.slice(0, 2)) {
    const conf = normalizeConfidentiality(c.confidentiality);
    const daysTxt = c.overdue_days != null && Number(c.overdue_days) > 0 ? `已逾期 ${c.overdue_days} 天` : '已脱轨';
    focusCandidates.push(
      buildItem(
        {
          id: `focus-cmt-${c.id}`,
          priority: 'P0',
          category: 'overdue_commitment',
          title: `跟进逾期承诺：${c.text.slice(0, 64)}`,
          rationale: `负责人 ${c.owner_name || '未绑定'} · ${daysTxt}`,
          actionHint: c.unowned ? '先绑定责任人并重设交付节点' : '对齐阻塞点并明确新截止日或显式取消',
          dependencies: [],
        },
        [{ type: 'mn.commitment', id: c.id, label: c.text, meetingId: c.meeting_id ?? null, personId: c.person_id ?? null, confidentiality: conf }],
      ),
    );
  }

  for (const a of falsifiedAssumptions.slice(0, 2)) {
    const conf = normalizeConfidentiality(a.confidentiality);
    const affectedCount = a.affected_decisions?.length ?? 0;
    focusCandidates.push(
      buildItem(
        {
          id: `focus-asm-${a.id}`,
          priority: 'P0',
          category: 'falsified_assumption',
          title: `前提已被证伪：${a.text.slice(0, 64)}`,
          rationale: affectedCount > 0 ? `影响 ${affectedCount} 项在效决议，需尽快重审` : '原前提不再成立，需确认是否调整路线',
          actionHint: '核查受影响决议并决定是否推翻或补充替代假设',
          dependencies: [],
        },
        [{ type: 'mn.assumption', id: a.id, label: a.text, meetingId: a.meeting_id ?? null, personId: null, confidentiality: conf }],
      ),
    );
  }

  for (const d of decisionChanges.slice(0, 2)) {
    const conf = normalizeConfidentiality(d.confidentiality);
    const isSuperseded = d.is_current === false;
    focusCandidates.push(
      buildItem(
        {
          id: `focus-dec-${d.id}`,
          priority: 'P1',
          category: 'decision_review',
          title: `${isSuperseded ? '决议已变更' : '决议待复核'}：${d.title.slice(0, 64)}`,
          rationale: d.review_reason ? `触发原因：${d.review_reason}` : isSuperseded ? '已被新决议替代，请同步关联执行人' : '存在弱证据或上游变更',
          actionHint: '确认下游承诺是否已按最新决议同步调整',
          dependencies: [],
        },
        [{ type: 'mn.decision', id: d.id, label: d.title, meetingId: d.meeting_id ?? null, personId: d.proposer_person_id ?? null, confidentiality: conf }],
      ),
    );
  }

  for (const c of dueSoonCommitments.slice(0, 2)) {
    const conf = normalizeConfidentiality(c.confidentiality);
    focusCandidates.push(
      buildItem(
        {
          id: `focus-due-${c.id}`,
          priority: 'P1',
          category: 'due_soon_commitment',
          title: `临近到期承诺：${c.text.slice(0, 64)}`,
          rationale: `负责人 ${c.owner_name || '未绑定'}${c.due_at ? ` · 截止 ${String(c.due_at).slice(0, 10)}` : ' · 标记有风险'}`,
          actionHint: '提前确认交付物完整度，避免滑入逾期',
          dependencies: [],
        },
        [{ type: 'mn.commitment', id: c.id, label: c.text, meetingId: c.meeting_id ?? null, personId: c.person_id ?? null, confidentiality: conf }],
      ),
    );
  }

  if (attentionSummary.length > 0 && attentionSummary[0].sharePct >= 50 && focusCandidates.length < 5) {
    const top = attentionSummary[0];
    focusCandidates.push({
      id: `focus-att-${top.projectId ?? 'top'}`,
      priority: 'P2',
      category: 'attention_gap',
      title: `校准精力分配：「${top.projectName}」占比 ${top.sharePct}%`,
      rationale: `本周已投入 ${top.hours} 小时（总计 ${Math.round(totalHours * 10) / 10} 小时），检查是否挤压其他高优议题`,
      actionHint: '核对 Tower 注意力账本，决定下周是否重新平衡投入',
      confidentiality: 'internal',
      dependsOnIds: [],
      dependencies: [],
      basisChanged: false,
      basisNotice: null,
    });
  }

  const dailyFocus: DailyFocusItem[] = focusCandidates.slice(0, 5).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  // 5. 生成每周复盘草稿（含 Markdown 便于一键外发/导出）
  const { weekStart, weekEnd } = weekBoundsIso(input.nowIso);
  const formattedDecChanges = decisionChanges.slice(0, 10).map((d) => ({
    id: d.id,
    title: d.title,
    status: (d.is_current === false ? 'superseded' : 'needs_review') as 'superseded' | 'needs_review',
    reason: d.review_reason ?? null,
    meetingId: d.meeting_id ?? null,
    confidentiality: normalizeConfidentiality(d.confidentiality),
  }));
  const formattedFalsified = falsifiedAssumptions.slice(0, 10).map((a) => ({
    id: a.id,
    text: a.text,
    affectedDecisionCount: a.affected_decisions?.length ?? 0,
    meetingId: a.meeting_id ?? null,
    confidentiality: normalizeConfidentiality(a.confidentiality),
  }));

  const weeklyDeps = [
    ...new Set([
      ...dailyFocus.flatMap((f) => f.dependsOnIds),
      ...formattedDecChanges.map((d) => d.id),
      ...formattedFalsified.map((a) => a.id),
    ]),
  ].sort();

  const weeklyBasisChanged = weeklyDeps.some((id) => changedSet.has(id));
  const weeklyConf = maxConfidentiality([
    ...dailyFocus.map((f) => f.confidentiality),
    ...formattedDecChanges.map((d) => d.confidentiality),
    ...formattedFalsified.map((a) => a.confidentiality),
  ]);

  const headline =
    overdueCommitments.length > 0 || falsifiedAssumptions.length > 0
      ? `本周核心信号：${overdueCommitments.length} 项逾期承诺、${falsifiedAssumptions.length} 条证伪假设、${formattedDecChanges.length} 项待复核/变更决议`
      : scorecard.total > 0
        ? `本周账本整体平稳：承诺 ${scorecard.done}/${scorecard.total} 已兑现，无逾期阻塞`
        : '本周尚无新增账本信号，等待会议解析入库';

  const nextWeekFocus = dailyFocus.slice(0, 3).map((f) => `[${f.priority}] ${f.title}`);

  const mdLines: string[] = [
    `# 每周复盘草稿（${weekStart} ~ ${weekEnd}）`,
    '',
    `> ${headline}`,
    '',
    '## 一、承诺兑现盘点',
    `- 总计 ${scorecard.total} 条：已兑现 ${scorecard.done} · 进行中 ${scorecard.onTrack} · 有风险 ${scorecard.atRisk} · 已逾期 ${scorecard.slipped} · 已取消 ${scorecard.cancelled}`,
    '',
    '## 二、今日 / 下周重点焦点',
    ...(dailyFocus.length > 0
      ? dailyFocus.map((f) => `${f.rank}. **[${f.priority}] ${f.title}** — ${f.rationale}`)
      : ['- 暂无高优焦点项']),
  ];
  if (formattedFalsified.length > 0) {
    mdLines.push('', '## 三、被证伪的前提假设', ...formattedFalsified.map((a) => `- ${a.text}（影响 ${a.affectedDecisionCount} 项决议）`));
  }
  if (formattedDecChanges.length > 0) {
    mdLines.push('', '## 四、决策变更与待复核', ...formattedDecChanges.map((d) => `- [${d.status}] ${d.title}${d.reason ? `（${d.reason}）` : ''}`));
  }
  if (attentionSummary.length > 0) {
    mdLines.push('', '## 五、注意力投入分布', ...attentionSummary.map((a) => `- ${a.projectName}：${a.hours}h (${a.sharePct}%)`));
  }

  const weeklyReview: WeeklyReviewDraft = {
    weekStart,
    weekEnd,
    headline,
    commitmentScorecard: scorecard,
    decisionChanges: formattedDecChanges,
    falsifiedAssumptions: formattedFalsified,
    attentionSummary,
    nextWeekFocus,
    markdown: mdLines.join('\n'),
    confidentiality: weeklyConf,
    dependsOnIds: weeklyDeps,
    basisChanged: weeklyBasisChanged,
    basisNotice: weeklyBasisChanged ? BASIS_CHANGED_NOTICE : null,
  };

  const allRows: ViewMetaRowLike[] = [...input.commitments, ...input.decisions, ...input.assumptions];
  const meta = buildViewMeta(allRows);
  const highestConfidentiality = maxConfidentiality([
    weeklyReview.confidentiality,
    ...dailyFocus.map((f) => f.confidentiality),
  ]);

  return {
    axis: 'planning-daily-weekly',
    generatedAt: input.nowIso,
    memberHash,
    basisChanged: weeklyBasisChanged || dailyFocus.some((f) => f.basisChanged),
    basisChangedIds: [...changedSet].filter((id) => weeklyDeps.includes(id)),
    highestConfidentiality,
    dailyFocus,
    weeklyReview,
    dependsOnIds: weeklyDeps,
    meta,
  };
}
