// 建筑线稿级 SVG 模块隐喻装饰（与 CEO RoomVisual 同一工艺层级，各自呈现独立空间气质）

export type PortalArtworkKind = 'meeting' | 'ceo' | 'library' | 'studio';

interface Props {
  kind: PortalArtworkKind;
  color: string;
}

export function PortalArtwork({ kind, color }: Props) {
  if (kind === 'meeting') {
    // 声波同心弧 + 会议转写刻度线
    return (
      <svg className="portal-artwork" viewBox="0 0 140 140" aria-hidden="true">
        <circle cx="88" cy="84" r="46" fill="none" stroke={color} strokeWidth="0.9" strokeDasharray="3 3" />
        <circle cx="88" cy="84" r="32" fill="none" stroke={color} strokeWidth="1" />
        <circle cx="88" cy="84" r="18" fill="none" stroke={color} strokeWidth="1.1" />
        <circle cx="88" cy="84" r="4" fill={color} />
        {[24, 38, 52, 66].map((y, idx) => (
          <line
            key={y}
            x1={16}
            y1={y}
            x2={42 + (idx % 2) * 14}
            y2={y}
            stroke={color}
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity={0.75 - idx * 0.12}
          />
        ))}
        <line x1="88" y1="22" x2="88" y2="128" stroke={color} strokeWidth="0.6" opacity="0.5" />
        <line x1="26" y1="84" x2="132" y2="84" stroke={color} strokeWidth="0.6" opacity="0.5" />
      </svg>
    );
  }

  if (kind === 'ceo') {
    // 六边形棱镜折射 + 天文罗盘刻度
    return (
      <svg className="portal-artwork" viewBox="0 0 140 140" aria-hidden="true">
        <circle cx="76" cy="76" r="52" fill="none" stroke={color} strokeWidth="0.8" />
        <circle cx="76" cy="76" r="38" fill="none" stroke={color} strokeWidth="0.6" strokeDasharray="2 4" />
        <polygon
          points="76,30 116,53 116,99 76,122 36,99 36,53"
          fill="none"
          stroke={color}
          strokeWidth="1.15"
        />
        <polygon
          points="76,46 102,61 102,91 76,106 50,91 50,61"
          fill="none"
          stroke={color}
          strokeWidth="0.7"
          opacity="0.7"
        />
        <line x1="76" y1="30" x2="76" y2="122" stroke={color} strokeWidth="0.6" opacity="0.6" />
        <line x1="36" y1="53" x2="116" y2="99" stroke={color} strokeWidth="0.6" opacity="0.6" />
        <line x1="116" y1="53" x2="36" y2="99" stroke={color} strokeWidth="0.6" opacity="0.6" />
        <circle cx="76" cy="76" r="3.5" fill={color} />
      </svg>
    );
  }

  if (kind === 'library') {
    // 知识图谱星轨 + 索引卡叠层
    return (
      <svg className="portal-artwork" viewBox="0 0 140 140" aria-hidden="true">
        <rect x="26" y="42" width="68" height="48" rx="4" fill="none" stroke={color} strokeWidth="0.9" opacity="0.55" />
        <rect x="38" y="54" width="68" height="48" rx="4" fill="none" stroke={color} strokeWidth="1.05" />
        <line x1="48" y1="68" x2="88" y2="68" stroke={color} strokeWidth="0.9" />
        <line x1="48" y1="78" x2="96" y2="78" stroke={color} strokeWidth="0.7" opacity="0.7" />
        <line x1="48" y1="88" x2="78" y2="88" stroke={color} strokeWidth="0.7" opacity="0.5" />
        {[
          [98, 30, 4],
          [118, 52, 3],
          [112, 92, 4.5],
          [66, 118, 3.5],
        ].map(([cx, cy, r], i) => (
          <circle key={i} cx={cx} cy={cy} r={r} fill={color} opacity={0.8 - i * 0.1} />
        ))}
        <path d="M 98 30 L 118 52 L 112 92 L 66 118" fill="none" stroke={color} strokeWidth="0.8" strokeDasharray="2 2" />
      </svg>
    );
  }

  // studio: 顾问圆桌节点 + 建筑黄金比例网格
  return (
    <svg className="portal-artwork" viewBox="0 0 140 140" aria-hidden="true">
      <rect x="22" y="24" width="96" height="96" fill="none" stroke={color} strokeWidth="0.7" opacity="0.55" />
      <line x1="82" y1="24" x2="82" y2="120" stroke={color} strokeWidth="0.7" opacity="0.55" />
      <line x1="22" y1="82" x2="118" y2="82" stroke={color} strokeWidth="0.7" opacity="0.55" />
      <path d="M 22 82 A 60 60 0 0 1 82 24" fill="none" stroke={color} strokeWidth="1.2" />
      <path d="M 82 24 A 36 36 0 0 1 118 60" fill="none" stroke={color} strokeWidth="1" opacity="0.8" />
      {[
        [52, 54],
        [100, 44],
        [100, 100],
        [52, 100],
      ].map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r="3.5" fill={color} opacity={0.85 - i * 0.12} />
      ))}
      <line x1="52" y1="54" x2="100" y2="44" stroke={color} strokeWidth="0.8" />
      <line x1="52" y1="54" x2="100" y2="100" stroke={color} strokeWidth="0.8" opacity="0.65" />
    </svg>
  );
}
