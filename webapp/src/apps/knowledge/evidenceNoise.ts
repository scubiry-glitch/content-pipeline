// webapp/src/apps/knowledge/evidenceNoise.ts
// 展示层证据净化：真实摘录里混有纯编号行、标题复读行与每份文档固定的页眉。
// 这里只在渲染前过滤，不改 api 数据、不改落库内容。
//
// 规则（按命中顺序）：
//   1. 结构性噪声：长度 ≤2、纯数字、纯分隔线、代码围栏、"第N页 / Slide N" 之类的版面标记
//   2. 标题复读：与所属成员标题完全一致的行
//   3. 固定页眉：跨 ≥3 个不同来源重复出现、且长度较短的行（长重复段落视为真实共享内容，保留）
//   4. OCR 断字：整行都是单字 token 时合并空格（"外 贸 信 托" → "外贸信托"）

/** 跨来源重复多少次才认定为固定页眉 */
const HEADER_MIN_SOURCES = 3;
/** 只有短行才可能是页眉；长重复段落更可能是真实共享内容 */
const HEADER_MAX_LENGTH = 60;

const FENCE = /^```/;
const SEPARATOR = /^[\s\-=_*~#|.·—…+]+$/;
const PAGE_MARKER = /^(?:#{1,6}\s*)?(?:第\s*\d+\s*[页段张节]|slide\s*\d+|page\s*\d+|part\s*[a-z0-9]+|\[\s*\])$/i;
const DIGITS_ONLY = /^[\d\s.,%]+$/;

/** 比较用的归一化：去 markdown 标记、折叠空白、小写 */
export function normalizeEvidenceText(text: string): string {
  return text
    .replace(/^#{1,6}\s*/, '')
    .replace(/[*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** OCR 把中文拆成单字时，合并单字之间的空格；非单字 token 原样保留 */
export function collapseOcrSpacing(text: string): string {
  const tokens = text.trim().split(/\s+/);
  if (tokens.length < 4) return text;
  const single = tokens.filter((t) => [...t].length === 1).length;
  if (single / tokens.length < 0.7) return text;
  return tokens.join('');
}

/** 结构性噪声：版面标记、编号、分隔线等本身不携带信息的行 */
export function isStructuralNoise(text: string): boolean {
  const t = text.trim();
  if (t.length <= 2) return true;
  if (FENCE.test(t)) return true;
  if (SEPARATOR.test(t)) return true;
  if (PAGE_MARKER.test(t)) return true;
  if (DIGITS_ONLY.test(t)) return true;
  return false;
}

export interface SanitizableEvidence {
  text: string;
  source?: { id?: string; kind?: string; title?: string } | null;
}

export interface EvidenceSanitizer {
  /** 返回净化后的展示文本；null 表示该行应整体隐藏 */
  clean(item: SanitizableEvidence): string | null;
}

function sourceKeyOf(item: SanitizableEvidence): string {
  const s = item.source;
  if (!s) return '';
  return `${s.kind ?? ''}:${s.id ?? ''}`;
}

/**
 * 基于一批证据构建净化器。固定页眉必须跨多个来源统计，
 * 所以需要先看到全集，不能逐条独立判断。
 */
export function buildEvidenceSanitizer(items: readonly SanitizableEvidence[]): EvidenceSanitizer {
  const sourcesByText = new Map<string, Set<string>>();
  for (const item of items) {
    const text = typeof item.text === 'string' ? item.text : '';
    if (!text.trim() || text.trim().length > HEADER_MAX_LENGTH) continue;
    const key = normalizeEvidenceText(text);
    if (!key) continue;
    if (!sourcesByText.has(key)) sourcesByText.set(key, new Set());
    sourcesByText.get(key)!.add(sourceKeyOf(item));
  }
  const headers = new Set<string>();
  for (const [key, sources] of sourcesByText) {
    if (sources.size >= HEADER_MIN_SOURCES) headers.add(key);
  }

  return {
    clean(item) {
      const raw = typeof item.text === 'string' ? item.text : '';
      const trimmed = raw.trim();
      if (!trimmed) return null;
      if (isStructuralNoise(trimmed)) return null;
      const key = normalizeEvidenceText(trimmed);
      if (headers.has(key)) return null;
      const title = item.source?.title ?? '';
      if (title && key === normalizeEvidenceText(title)) return null;
      return collapseOcrSpacing(trimmed);
    },
  };
}

/** 过滤一批证据，保持原有顺序；被隐藏的行不占位 */
export function sanitizeEvidenceItems<T extends SanitizableEvidence>(items: readonly T[]): T[] {
  return sanitizeEvidenceWithCount(items).items;
}

/** 同 sanitizeEvidenceItems，额外返回被过滤的行数（供「已折叠 N 行噪声」透明展示） */
export function sanitizeEvidenceWithCount<T extends SanitizableEvidence>(
  items: readonly T[],
): { items: T[]; removed: number } {
  const sanitizer = buildEvidenceSanitizer(items);
  const out: T[] = [];
  let removed = 0;
  for (const item of items) {
    const cleaned = sanitizer.clean(item);
    if (cleaned === null) {
      removed += 1;
      continue;
    }
    out.push(cleaned === item.text ? item : { ...item, text: cleaned });
  }
  return { items: out, removed };
}

/** 成员提示（信息图面板用）：按来源类型分组并净化标题里的版面标记 */
export function cleanDisplayTitle(title: string | undefined | null, fallbackId: string): string {
  const t = (title ?? '').trim();
  if (!t) return fallbackId;
  const collapsed = collapseOcrSpacing(t);
  return collapsed || fallbackId;
}
