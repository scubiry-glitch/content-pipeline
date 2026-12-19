export interface AskCitationTarget {
  /** 仅允许站内绝对路径（以单个 / 开头），如 /meeting/<id>/c?tab=transcript&turn=12 或 /kb/nodes/... */
  to: string;
}

const MD_LINK_SPLIT = /(\[[^\]]*\]\([^)]*\))/g;
const TURN_RE = /#T(\d+)/gi;
const ITEM_RE = /\[?(材料|证据)\s*#\s*(\d+)\]?/g;

function safeInternalPath(to: string | undefined): string | null {
  if (!to || !to.startsWith('/') || to.startsWith('//')) return null;
  return to;
}

export function linkAskCitations(
  md: string,
  options: { meetingId?: string; citations?: Readonly<Record<number, AskCitationTarget>> },
): string {
  const meetingId = options.meetingId?.trim() ?? '';
  const citations = options.citations;
  if (!meetingId && !citations) return md;
  return md
    .split(MD_LINK_SPLIT)
    .map((segment, i) => {
      // 奇数段已是现成 markdown 链接，不重复改写
      if (i % 2 === 1) return segment;
      let next = segment;
      if (citations) {
        next = next.replace(ITEM_RE, (full, kind, num) => {
          const to = safeInternalPath(citations[Number(num)]?.to);
          return to ? `[${kind} #${num}](${to})` : full;
        });
      }
      if (meetingId) {
        next = next.replace(
          TURN_RE,
          (_m, n) => `[#T${n}](/meeting/${encodeURIComponent(meetingId)}/c?tab=transcript&turn=${n})`,
        );
      }
      return next;
    })
    .join('');
}
