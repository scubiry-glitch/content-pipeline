// P6.18「问」：会议详情里任何地方都能就地追问。
// MeetingAskProvider 只挂在成员会议详情外壳里；分享页没有 Provider，useMeetingAsk() 返回 null，入口自动隐藏。
import { createContext, useContext, type CSSProperties, type MouseEvent } from 'react';

export type AskRespondentRef =
  | { kind: 'meeting'; name?: string }
  | { kind: 'participant'; id: string; name?: string }
  | { kind: 'person'; personId: string; name?: string }
  | { kind: 'expert'; expertId: string; name?: string };

export interface AskFocus {
  /** 议题 / 决策 / 承诺 / 张力 / 观点 / 人物 / 原文 … 直接显示给用户 */
  kind: string;
  title: string;
  text?: string;
  turns?: number[];
}

export interface OpenAskOptions {
  focus?: AskFocus | null;
  /** 预选回答者；不传则保留当前选择（首次默认「本会」） */
  respondents?: AskRespondentRef[];
}

export type OpenAsk = (opts?: OpenAskOptions) => void;

export const MeetingAskContext = createContext<OpenAsk | null>(null);

export function useMeetingAsk(): OpenAsk | null {
  return useContext(MeetingAskContext);
}

export function respondentKey(r: AskRespondentRef): string {
  switch (r.kind) {
    case 'meeting': return 'meeting';
    case 'participant': return `participant:${r.id}`;
    case 'person': return `person:${r.personId}`;
    case 'expert': return `expert:${r.expertId}`;
  }
}

export function isSimulated(r: AskRespondentRef): boolean {
  return r.kind === 'participant' || r.kind === 'person';
}

/** 就地入口的小按钮；没有 Provider（分享页）时不渲染 */
export function AskButton({ focus, respondents, label = '问', title, style }: OpenAskOptions & {
  label?: string; title?: string; style?: CSSProperties;
}) {
  const openAsk = useMeetingAsk();
  if (!openAsk) return null;
  const onClick = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    openAsk({ focus, respondents });
  };
  return (
    <button type="button" onClick={onClick} onKeyDown={(e) => e.stopPropagation()}
      title={title ?? (focus ? `就「${focus.title.slice(0, 30)}」追问` : '追问')}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
        padding: '1px 7px', borderRadius: 5, cursor: 'pointer', fontSize: 11.5, lineHeight: 1.6,
        border: '1px solid var(--accent, #c2410c)', background: 'var(--accent-soft, #fff7ed)',
        color: 'oklch(0.32 0.1 40)', fontFamily: 'var(--sans, system-ui)', whiteSpace: 'nowrap',
        ...style,
      }}>
      {label}
    </button>
  );
}

/** 从「姜斌（#t336）：…」这类引文里取出段号 */
export function turnsFromText(texts: Array<string | null | undefined>): number[] {
  const out = new Set<number>();
  for (const t of texts) for (const m of String(t ?? '').matchAll(/#t(\d+)/gi)) out.add(Number(m[1]));
  return [...out].filter((n) => n > 0).sort((a, b) => a - b);
}
