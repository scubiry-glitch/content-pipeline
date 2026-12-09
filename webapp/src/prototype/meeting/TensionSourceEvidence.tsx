import type { TensionSourceReview } from '../../../../api/src/modules/meeting-notes/l3/tensionSourceReview';

const labels: Record<TensionSourceReview['kind'], string> = {
  direct: '双方发言', channels: '可区分的发言声道', documented: '纪要记载的双方观点',
  reported: '含转述的观点', single: '仅能核实单方陈述', options: '讨论中的取舍',
  unclear: '观点归属待核实', no_source: '缺少原始材料',
};

export function TensionSourceEvidence({ review, original }: { review: TensionSourceReview; original?: string }) {
  return <section aria-label="张力原文核对" data-review-kind={review.kind}>
    <strong style={{ fontSize: 13, color: 'var(--ink-2)' }}>{labels[review.kind]}</strong>
    <p style={{ fontSize: 14, lineHeight: 1.65 }}>{review.note}</p>
    {review.kind === 'no_source' && original && <details>
      <summary>查看原分析</summary><p>{original}</p>
    </details>}
    {review.evidence.map((e, i) => <blockquote key={i} style={{
      margin: '10px 0', padding: '6px 12px', borderLeft: '2px solid var(--line-2)', fontSize: 14, lineHeight: 1.6,
    }}>
      <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
        {e.party || e.speaker || '会议材料'}{e.reported ? '（转述）' : ''}
        {e.speaker && e.speaker !== e.party && e.party ? ' · 记录声道 ' + e.speaker : ''} · 原文第 {e.line} 行
      </div>
      {e.quote}
    </blockquote>)}
  </section>;
}
