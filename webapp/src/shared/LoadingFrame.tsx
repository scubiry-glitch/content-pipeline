import type { CSSProperties } from 'react';

export type LoadingVariant = 'page' | 'detail' | 'list' | 'cards' | 'inline';

export interface ContentSkeletonProps {
  variant?: LoadingVariant;
  rows?: number;
  count?: number;
  label?: string;
  showBar?: boolean;
  immediate?: boolean;
  className?: string;
  style?: CSSProperties;
}

const ROW_WIDTHS = ['76%', '92%', '64%', '84%', '71%', '88%'];

export function ContentSkeleton({
  variant = 'page',
  rows = 4,
  count = 6,
  label = '正在加载页面…',
  showBar = false,
  immediate = false,
  className = '',
  style,
}: ContentSkeletonProps) {
  const rootClass = `mf-loading-shell ${className}`.trim();

  if (variant === 'inline') {
    return (
      <span
        role="status"
        aria-busy="true"
        className={`mf-skel-inline ${rootClass}`}
        data-immediate={immediate ? 'true' : undefined}
        style={style}
      >
        <span className="mf-sr-only">{label}</span>
        <span className="mf-skel-block" style={{ width: 160, height: 18, display: 'inline-block' }} />
      </span>
    );
  }

  return (
    <div
      role="status"
      aria-busy="true"
      className={rootClass}
      data-immediate={immediate ? 'true' : undefined}
      style={style}
    >
      {showBar && <div className="mf-progress-bar" aria-hidden="true" />}
      <span className="mf-sr-only">{label}</span>

      {variant === 'list' && (
        <div className="mf-skel-list" aria-hidden="true">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="mf-skel-row">
              <div
                className="mf-skel-block mf-skel-line"
                style={{ width: ROW_WIDTHS[i % ROW_WIDTHS.length], height: 15 }}
              />
              <div
                className="mf-skel-block mf-skel-line"
                style={{ width: i % 2 === 0 ? '42%' : '56%', height: 11 }}
              />
            </div>
          ))}
        </div>
      )}

      {variant === 'cards' && (
        <div className="mf-skel-cards" aria-hidden="true">
          {Array.from({ length: count }).map((_, i) => (
            <div key={i} className="mf-skel-card">
              <div className="mf-skel-block mf-skel-line" style={{ width: '38%', height: 11 }} />
              <div className="mf-skel-block mf-skel-line" style={{ width: '82%', height: 17 }} />
              <div className="mf-skel-block mf-skel-line" style={{ width: '94%', height: 12 }} />
              <div className="mf-skel-block mf-skel-line" style={{ width: '58%', height: 12, marginTop: 'auto' }} />
            </div>
          ))}
        </div>
      )}

      {variant === 'detail' && (
        <div className="mf-skel-detail" aria-hidden="true">
          <div className="mf-skel-page-head">
            <div className="mf-skel-block mf-skel-line" style={{ width: 110, height: 12 }} />
            <div className="mf-skel-block mf-skel-line" style={{ width: '52%', height: 28 }} />
            <div className="mf-skel-chips">
              <div className="mf-skel-block" style={{ width: 72, height: 22 }} />
              <div className="mf-skel-block" style={{ width: 88, height: 22 }} />
              <div className="mf-skel-block" style={{ width: 64, height: 22 }} />
            </div>
          </div>
          <div className="mf-skel-panel">
            <div className="mf-skel-block mf-skel-line" style={{ width: 96, height: 13 }} />
            <div className="mf-skel-block mf-skel-line" style={{ width: '92%', height: 15 }} />
            <div className="mf-skel-block mf-skel-line" style={{ width: '78%', height: 15 }} />
          </div>
          <div className="mf-skel-list">
            {Array.from({ length: Math.max(2, rows - 1) }).map((_, i) => (
              <div key={i} className="mf-skel-row">
                <div className="mf-skel-block mf-skel-line" style={{ width: '34%', height: 15 }} />
                <div className="mf-skel-block mf-skel-line" style={{ width: '88%', height: 12 }} />
                <div className="mf-skel-block mf-skel-line" style={{ width: '66%', height: 12 }} />
              </div>
            ))}
          </div>
        </div>
      )}

      {variant === 'page' && (
        <div className="mf-skel-page" aria-hidden="true">
          <div className="mf-skel-page-head">
            <div className="mf-skel-block mf-skel-line" style={{ width: 120, height: 12 }} />
            <div className="mf-skel-block mf-skel-line" style={{ width: '36%', height: 28 }} />
            <div className="mf-skel-block mf-skel-line" style={{ width: '54%', height: 14 }} />
          </div>
          <div className="mf-skel-page-grid">
            <div className="mf-skel-panel">
              <div className="mf-skel-block mf-skel-line" style={{ width: '40%', height: 16 }} />
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="mf-skel-row">
                  <div className="mf-skel-block mf-skel-line" style={{ width: ROW_WIDTHS[i], height: 14 }} />
                  <div className="mf-skel-block mf-skel-line" style={{ width: '48%', height: 11 }} />
                </div>
              ))}
            </div>
            <div className="mf-skel-panel">
              <div className="mf-skel-block mf-skel-line" style={{ width: '36%', height: 16 }} />
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="mf-skel-row">
                  <div className="mf-skel-block mf-skel-line" style={{ width: ROW_WIDTHS[i + 2], height: 14 }} />
                  <div className="mf-skel-block mf-skel-line" style={{ width: '40%', height: 11 }} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AuthBootScreen({ label = '正在验证会话…' }: { label?: string }) {
  return (
    <div className="mf-skel-auth" role="status" aria-busy="true">
      <div className="mf-progress-bar" aria-hidden="true" />
      <span className="mf-sr-only">{label}</span>
      <div className="mf-skel-auth-inner" aria-hidden="true">
        <div className="mf-skel-seal">墨</div>
        <div className="mf-skel-auth-track" />
      </div>
    </div>
  );
}
