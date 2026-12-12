// 中枢大厅共享类型、配置与导航常量（严格对齐 WHY.md v2.0 优先级与六大能力）

import { knowledgeNav } from '../../apps/knowledge/navigation';
import { meetingNav, meetingReview } from '../../apps/meeting/navigation';
import { axisPeopleLink } from '../../shared/appLinks';
import { PRISM_ROOMS } from '../../apps/ceo/shared/PrismRegistry';

export const PORTAL_SHORTCUTS: Readonly<Record<string, string>> = {
  '1': meetingNav[0].to,
  '2': '/ceo/internal/ceo',
  '3': knowledgeNav[0].to,
  '4': '/expert-library',
  '5': '/tasks',
};

export const portalDueThisWeek = '/meeting/today?followUp=due';

export function portalCommitments(dueThisWeek = 0) {
  return dueThisWeek > 0 ? portalDueThisWeek : axisPeopleLink('commitments');
}

export type PortalLayoutId = 'dossier' | 'spine' | 'command' | 'cadence';

export interface PortalLayoutMeta {
  id: PortalLayoutId;
  code: string;
  label: string;
  shortDesc: string;
  swatch: string;
  darkChrome: boolean;
}

export const PORTAL_LAYOUTS: ReadonlyArray<PortalLayoutMeta> = [
  {
    id: 'dossier',
    code: '01 · DOSSIER',
    label: '首席参谋案头',
    shortDesc: '宣纸青黛 · 左简报 × 右主链路脊椎',
    swatch: '#B83B28',
    darkChrome: false,
  },
  {
    id: 'spine',
    code: '02 · SPINE',
    label: '时间复利星轨',
    shortDesc: '冷钛银灰 · 信号 → 跟进 → 决策三轨',
    swatch: '#D97706',
    darkChrome: false,
  },
  {
    id: 'command',
    code: '03 · COMMAND',
    label: '深海指挥台',
    shortDesc: '深松夜墨 · 指令穹顶 × 风险仪器盘',
    swatch: '#34D399',
    darkChrome: true,
  },
  {
    id: 'cadence',
    code: '04 · CADENCE',
    label: '三幕剧场',
    shortDesc: '清水灰泥 · 按晨·昼·暮节律变形',
    swatch: '#575C58',
    darkChrome: false,
  },
];

export const LAYOUT_STORAGE_KEY = 'atelier_portal_layout_v2';

export function resolveInitialLayout(param: string | null): PortalLayoutId {
  if (param === 'dossier' || param === 'spine' || param === 'command' || param === 'cadence') {
    return param;
  }
  try {
    const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (saved === 'dossier' || saved === 'spine' || saved === 'command' || saved === 'cadence') {
      return saved;
    }
  } catch {
    /* ignore */
  }
  return 'dossier';
}

export interface CeoPrismRoomMeta {
  key: string;
  label: string;
  en: string;
  to: string;
  color: string;
}

// 六棱镜入口 —— 单一数据源 apps/ceo/shared/PrismRegistry（颜色/命名不再在 portal 各自维护，
// PrismRegistry 改了这里自动跟随）
export const CEO_PRISM_ROOMS: ReadonlyArray<CeoPrismRoomMeta> = PRISM_ROOMS.map((r) => ({
  key: r.slug,
  label: r.label,
  en: r.room,
  to: `/ceo/internal/ceo/${r.slug}`,
  color: r.tone,
}));

export interface DirectoryGroup {
  title: string;
  links: ReadonlyArray<{ label: string; to: string }>;
}

export const DIRECTORY_GROUPS: ReadonlyArray<DirectoryGroup> = [
  {
    title: '复核与数据治理 · Governance',
    links: [
      ...meetingReview,
      { label: '人物花名册', to: '/meeting/people-roster' },
      { label: '生成中心', to: '/meeting/generation-center' },
      { label: '跨会演变', to: '/meeting/longitudinal' },
    ],
  },
  {
    title: '记忆与深度研究 · Memory',
    links: [
      { label: '知识库总览', to: PORTAL_SHORTCUTS['3'] },
      { label: '故事线', to: '/kb/storylines' },
      { label: 'Wiki 物化空间', to: '/content-library/wiki' },
      { label: '事实三元组', to: '/content-library/facts' },
      { label: '实体知识图谱', to: '/content-library/entities' },
      { label: '争议话题', to: '/content-library/contradictions' },
      { label: '观点演化', to: '/content-library/beliefs' },
      { label: '研报与热点', to: '/assets/reports' },
    ],
  },
  {
    title: '智囊、工坊与系统 · System',
    links: [
      { label: '专家顾问库', to: '/expert-library' },
      { label: '专家辩论', to: '/expert-debate' },
      { label: '内容任务中心', to: '/tasks' },
      { label: '工作区隔离', to: '/settings/workspaces' },
      { label: '合规与门禁', to: '/compliance' },
      { label: '系统设置', to: '/settings' },
    ],
  },
];

export function fmtCount(v: number | null): string {
  if (v === null) return '—';
  if (v >= 10000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

export function getTimeContext() {
  const now = new Date();
  const hour = now.getHours();
  const greeting =
    hour < 6 ? '夜深了' :
    hour < 12 ? '早安' :
    hour < 14 ? '午安' :
    hour < 18 ? '下午好' :
    '晚上好';

  const defaultAct: 'morning' | 'noon' | 'dusk' =
    hour < 12 ? 'morning' : hour < 18 ? 'noon' : 'dusk';

  const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const weekdaysCn = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');

  const startOfYear = new Date(yyyy, 0, 1);
  const weekNo = Math.max(
    1,
    Math.ceil(((now.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7),
  );

  return {
    greeting,
    defaultAct,
    weekNo,
    dateStamp: `${yyyy}·${mm}·${dd} · ${weekdays[now.getDay()]}`,
    dateStampCn: `${yyyy} 年 ${mm} 月 ${dd} 日 · ${weekdaysCn[now.getDay()]}`,
  };
}

export function isRoomDirty(dirtyRooms: ReadonlyArray<string>, roomKey: string): boolean {
  const target = roomKey.toLowerCase().replace(/[-_\s]/g, '');
  return dirtyRooms.some((r) => {
    const norm = r.toLowerCase().replace(/[-_\s]/g, '');
    return norm === target || norm.includes(target) || target.includes(norm);
  });
}
