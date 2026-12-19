import { Link } from 'react-router-dom';
import type { Angle } from './angleApi';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';

const labels = {
  original: '推荐顺序',
  total: '综合优先级',
  contrast: '反直觉线索',
  acceleration: '加速',
  current: '近期活跃',
  persistence: '持续性',
  evidence: '证据强度',
};
export type AngleSort = keyof typeof labels;

export function sortAngles(items: Angle[], by: AngleSort) {
  if (by === 'original') return items;
  return [...items].sort((a, b) => {
    const x = a.scores?.[by],
      y = b.scores?.[by];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return y - x;
  });
}

export function ScoreOrder({ value, change }: { value: AngleSort; change: (by: AngleSort) => void }) {
  return (
    <label className="kb-score-order">
      排序
      <select aria-label="视角排序" value={value} onChange={(e) => change(e.target.value as AngleSort)}>
        {Object.entries(labels).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}

export function AngleScores({ angle, order = 'original', children }: {
  angle: Angle; order?: AngleSort; children?: React.ReactNode;
}) {
  const s = angle.scores;
  if (!s) return children ? (
    <details className="kb-angle-score">
      <summary>查看依据</summary>
      <div>{children}</div>
    </details>
  ) : null;
  const direction =
    s.acceleration == null
      ? s.current
        ? '新出现'
        : '待判断'
      : s.acceleration > 0
        ? '+' + s.acceleration
        : String(s.acceleration);
  const values = {
    total: '综合 ' + s.total,
    contrast: '反直觉 ' + (s.contrast ?? '待判断'),
    acceleration: '加速 ' + direction,
    current: '近 14 天有决定或承诺的会议 ' + s.current + ' 场',
    persistence: '持续性 ' + s.persistence,
    evidence: '证据强度 ' + s.evidence,
  };
  return (
    <details className="kb-angle-score">
      <summary>
        {order !== 'original' && <span>{values[order]}</span>}
        <span>{children ? '推荐依据与评分' : '查看评分'}</span>
      </summary>
      <div>
        {children}
        <div className="kb-angle-values">
          {Object.entries(values).map(([key, value]) => <span key={key}>{value}</span>)}
        </div>
        <p>
          截至 {s.through ?? '日期待补'}，连续两个 14 天内有新增决定或承诺的独立会议从 {s.previous} 场变为{' '}
          {s.current} 场。同场只计一次。
          {s.previous ? '加速分为场次差除以两期合计加 2，再乘 100。' : '上期无基线，暂不计算加速分。'}
        </p>
        <p>
          {s.reason ?? '尚无可核对的预期反差或分歧。'}
          {s.prior && (
            <>
              {' '}
              {s.expectation}{' '}
              <Link to={meetingTranscriptTurnLink(s.prior.meetingId, s.prior.turn)}>
                前次原话 #{s.prior.turn}
              </Link>
            </>
          )}
          {s.basis && (
            <>
              {' '}
              {s.result}{' '}
              <Link to={meetingTranscriptTurnLink(s.basis.meetingId, s.basis.turn)}>
                依据 #{s.basis.turn}
              </Link>
            </>
          )}
        </p>
        <p>
          持续性按 {s.sessions} 场会议和 {s.weeks} 个活跃周计分。证据强度按 {s.quotes} 处原话和 {s.lines}{' '}
          条线计分。
        </p>
        <p>
          综合阅读优先级按证据 40%、持续 30%、反直觉 15%、加速 15%
          计算，待判断项不加分。分数不代表事实准确率。
        </p>
      </div>
    </details>
  );
}
