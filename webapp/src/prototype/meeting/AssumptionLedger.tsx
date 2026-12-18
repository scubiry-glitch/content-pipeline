import { LedgerHistory } from '../../shared/LedgerHistory';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, MockBadge, MonoMeta } from './_atoms';
import { AxisLoadingSkeleton } from './_axisShared';
import { useForceMock } from './_mockToggle';
import { P, pickPerson } from './_fixtures';
import { sourceParticipant } from './_participantRefs';
import { useIsMobile } from '../../shared/useIsMobile';
import { meetingDetailLink } from '../../shared/appLinks';
import { localDay } from '../../apps/meeting/calendarDay';
import { meetingNotesApi } from '../../api/meetingNotes';
import { ASSUMPTIONS_INTRO } from '../../i18n/commentary';
import './assumption-ledger.css';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ASSUMPTIONS = [
  { id: 'AS-01', text: '推理层毛利在 2027 之前保持 > 45%',
    underpins: ['D-06', 'D-07'], introducedAt: 'M-2026-02-08', by: 'p2',
    evidenceGrade: 'B', verificationState: '测试中', verifier: 'p4', verifyDue: '2026-04-25', confidence: 0.62 },
  { id: 'AS-02', text: 'H-chip 配额不会在 Q3 再次收紧',
    underpins: ['D-04', 'D-06'], introducedAt: 'M-2026-02-08', by: 'p2',
    evidenceGrade: 'C', verificationState: '未验证', verifier: '—', verifyDue: '—', confidence: 0.48 },
  { id: 'AS-03', text: 'Subadvisor 结构每月可稳定产生 3-5 个 warm intro',
    underpins: ['D-05'], introducedAt: 'M-2026-03-14', by: 'p6',
    evidenceGrade: 'A', verificationState: '已验证', verifier: 'p6', verifyDue: '2026-03-28', confidence: 0.85 },
  { id: 'AS-04', text: 'LP 对 6,000 万单笔上限不会显著反弹',
    underpins: ['D-07'], introducedAt: 'M-2026-04-11', by: 'p1',
    evidenceGrade: 'D', verificationState: '未验证 · 高风险', verifier: 'p1', verifyDue: '2026-04-18', confidence: 0.55 },
  { id: 'AS-05', text: '推理层头部 3 家在 2026 内不会合并',
    underpins: ['D-06'], introducedAt: 'M-2026-03-22', by: 'p3',
    evidenceGrade: 'C', verificationState: '观察中', verifier: 'p3', verifyDue: '持续', confidence: 0.50 },
  { id: 'AS-06', text: '同类样本历史毛利中位数可作为基准',
    underpins: ['D-06', 'D-07'], introducedAt: 'M-2026-04-11', by: 'p4',
    evidenceGrade: 'B', verificationState: '已验证', verifier: 'p4', verifyDue: '2026-04-18', confidence: 0.72 },
];

const EVIDENCE_TONE: Record<string, { bg: string; fg: string; label: string }> = {
  'A': { bg: 'oklch(0.93 0.06 140)', fg: 'oklch(0.35 0.12 140)', label: '硬数据' },
  'B': { bg: 'var(--teal-soft)',     fg: 'oklch(0.3 0.08 200)',   label: '类比 / 案例' },
  'C': { bg: 'var(--amber-soft)',    fg: 'oklch(0.38 0.09 75)',   label: '直觉 / 口述' },
  'D': { bg: 'var(--accent-soft)',   fg: 'oklch(0.32 0.1 40)',    label: '道听途说' },
};

const VERIFY_TONE: Record<string, { bg: string; fg: string }> = {
  '已验证':           { bg: 'oklch(0.93 0.06 140)', fg: 'oklch(0.35 0.12 140)' },
  '验证中':           { bg: 'var(--teal-soft)', fg: 'oklch(0.3 0.08 200)' },
  '已证伪':           { bg: 'var(--accent-soft)', fg: 'oklch(0.32 0.1 40)' },
  '测试中':           { bg: 'var(--teal-soft)',     fg: 'oklch(0.3 0.08 200)' },
  '观察中':           { bg: 'var(--paper-3)',       fg: 'var(--ink-3)' },
  '未验证':           { bg: 'var(--amber-soft)',    fg: 'oklch(0.38 0.09 75)' },
  '未验证 · 高风险':  { bg: 'var(--accent-soft)',   fg: 'oklch(0.32 0.1 40)' },
};

type AssumptionRow = Omit<typeof ASSUMPTIONS[number], 'confidence'> & { confidence: number | null };

export function AssumptionLedger({ scopeId }: { scopeId: string }) {
  const forceMock = useForceMock();
  const isMobile = useIsMobile();
  const [rows, setRows] = useState<AssumptionRow[]>([]);
  const [isMock, setIsMock] = useState(() => forceMock);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(() => !forceMock);
  useEffect(() => {
    if (forceMock) { setRows(ASSUMPTIONS); setIsMock(true); setLoading(false); return; }
    if (!UUID_RE.test(scopeId)) { setRows([]); setIsMock(false); setLoading(false); return; }
    setLoading(true); setIsMock(false); setFailed(false);
    let cancelled = false;
    meetingNotesApi.listScopeAssumptions(scopeId)
      .then((r) => {
        if (cancelled) return;
        const items = r?.items ?? [];
        const stateLabel: Record<string, string> = {
          'unverified': '未验证',
          'verifying': '验证中',
          'confirmed': '已验证',
          'falsified': '已证伪',
        };
        const mapped: AssumptionRow[] = items.map((a) => {
          const verifierKey = pickPerson(a.verifier_person_id, a.verifier_name);
          return {
            id: a.id,
            text: a.text,
            underpins: a.underpins_decision_ids?.map((u) => u.slice(0, 6)) ?? [],
            introducedAt: a.meeting_id ?? '',
            by: '',
            evidenceGrade: a.evidence_grade,
            verificationState: stateLabel[a.verification_state] ?? a.verification_state,
            verifier: a.verifier_person_id || a.verifier_name ? verifierKey : '—',
            verifyDue: a.due_at ? localDay(a.due_at) : '—',
            confidence: a.confidence == null ? null : Number(a.confidence),
          };
        });
        setRows(mapped); setIsMock(false); setLoading(false);
      })
      .catch(() => { if (!cancelled) { setFailed(true); setLoading(false); } });
    return () => { cancelled = true; };
  }, [scopeId, forceMock]);

  const highRisk = isMock
    ? []
    : rows
        .filter((r) => typeof r.verificationState === 'string' && r.verificationState.startsWith('未验证'))
        .filter((r) => r.evidenceGrade === 'C' || r.evidenceGrade === 'D');

  // 质量v2 Phase 6 · 证据分布派生：按 evidenceGrade 计数，给 callout 提供真实分布
  const evidenceDist = isMock
    ? null
    : rows.reduce<Record<'A' | 'B' | 'C' | 'D', number>>(
        (acc, r) => {
          const g = r.evidenceGrade as 'A' | 'B' | 'C' | 'D';
          if (g === 'A' || g === 'B' || g === 'C' || g === 'D') acc[g] = (acc[g] ?? 0) + 1;
          return acc;
        },
        { A: 0, B: 0, C: 0, D: 0 },
      );

  if (failed) return <p role="alert" style={{ padding: 24 }}>假设读取失败。</p>;
  if (loading) return <AxisLoadingSkeleton rows={6} />;
  if (!rows.length) return <p role="status" style={{ padding: 24 }}>暂无假设记录。</p>;

  return (
    <div style={{ padding: isMobile ? '14px 14px 24px' : '22px 32px 36px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, margin: '0 0 4px', letterSpacing: '-0.005em' }}>
          假设清单
        </h3>
        {isMock && <MockBadge />}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginBottom: 20, maxWidth: 700 }}>
        {ASSUMPTIONS_INTRO}
      </div>

      <div className="mn-assumptions">
        <div className="mn-assumption-row mn-assumption-head" aria-hidden="true">
          <span>假设</span><span>证据等级</span><span>验证状态</span><span>验证人 / 截止日</span><span>置信度</span>
        </div>
        {rows.map(a => {
          const grade = EVIDENCE_TONE[a.evidenceGrade];
          const status = VERIFY_TONE[a.verificationState];
          const verifier = a.verifier === '—' ? null : (isMock ? P : sourceParticipant)(a.verifier);
          return (
            <article key={a.id} className="mn-assumption-row">
              <div className="mn-assumption-title">
                {a.text}
                {!isMock&&<LedgerHistory kind="assumption" id={a.id} scopeId={scopeId}/>}
                <div>
                  <MonoMeta>{a.id.slice(0, 8).toUpperCase()}</MonoMeta>
                  {a.underpins.length > 0 && <span>支撑决策 {a.underpins.join('、')}</span>}
                  {isMock ? a.introducedAt : a.introducedAt && <Link to={meetingDetailLink(a.introducedAt)}>来源会议</Link>}
                </div>
              </div>
              <span className="mn-assumption-tag" style={{ background: grade?.bg, color: grade?.fg }}>
                {grade ? a.evidenceGrade + ' · ' + grade.label : '未评级'}
              </span>
              <span className="mn-assumption-tag" style={{ background: status?.bg, color: status?.fg }}>
                {a.verificationState || '状态未知'}
              </span>
              <div className="mn-assumption-owner">
                {verifier && <Avatar p={verifier} size={18} radius={4} />}
                <span>{verifier?.name ?? '未分派'}</span>
                <small>{a.verifyDue === '—' ? '未设截止日' : a.verifyDue + ' 截止'}</small>
              </div>
              <div className="mn-assumption-confidence">
                <span>置信度 </span>{a.confidence?.toFixed(2) ?? '—'}
              </div>
            </article>
          );
        })}
      </div>

      {evidenceDist && <div style={{ marginTop: 20, fontSize: 13, color: 'var(--ink-2)' }}>
        证据分布 · {Object.entries(evidenceDist).map(([key, count]) => key + ' 级 ' + count).join(' · ')}
        <p>其中 {highRisk.length} 条假设未验证且证据为 C 或 D 级。</p>
      </div>}
    </div>
  );
}
