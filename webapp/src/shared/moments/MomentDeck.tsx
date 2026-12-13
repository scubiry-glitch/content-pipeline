import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react';
import client from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { meetingTranscriptTurnLink, nodeLink } from '../appLinks';
import type { ViewMeta } from '../viewMeta';
import './moment-deck.css';

export const momentNames = {
  glimmer: '微光时刻',
  letter: '人生来信',
  echo: '念念不忘',
  highlight: '高光时刻',
} as const;

type Source = { sourceType: 'meeting' | 'document'; sourceId: string };
type Scope = Source | { sourceType?: never; sourceId?: never };
type DeckProps = Scope & {
  reading?: { text: string; momentId: string | null; locate: (quote: string) => void };
};
export type Moment = Source & {
  id: string;
  kind: keyof typeof momentNames;
  sourceTitle: string;
  sourceAt: string | null;
  title: string;
  quote: string;
  body: string;
  turn: number | null;
  createdAt: string;
  hasImage: boolean;
};
type MomentImage = { mimeType: 'image/png' | 'image/jpeg'; data: string };

function inScope(item: Moment, scope: Scope) {
  return item && Object.hasOwn(momentNames, item.kind)
    && (item.sourceType === 'document' || item.sourceType === 'meeting')
    && [item.id, item.sourceId, item.quote].every(value => typeof value === 'string' && value.trim())
    && [item.title, item.body, item.sourceTitle].every(value => value == null || typeof value === 'string')
    && (!scope.sourceType || (scope.sourceType === item.sourceType && scope.sourceId === item.sourceId));
}

function SourceLink({ item, onDocument, reading }: { item: Moment; onDocument: boolean; reading?: DeckProps['reading'] }) {
  if (reading) {
    // 只有一处命中时才有可定位的原句。重复摘录仍展示卡片，但不选取任意一处。
    const unique = reading.text.indexOf(item.quote) === reading.text.lastIndexOf(item.quote);
    return <span className="moment-source">
      <span>{item.sourceTitle}</span>
      {unique && <button type="button" onClick={() => reading.locate(item.quote)}>定位原句</button>}
    </span>;
  }
  const meeting = item.sourceType === 'meeting';
  const turn = Number.isInteger(item.turn) && item.turn! >= 0 ? item.turn : null;
  const link = meeting ? meetingTranscriptTurnLink(item.sourceId, turn)
    : onDocument ? '/assets/' + encodeURIComponent(item.sourceId) + '#moment=' + encodeURIComponent(item.id)
    : nodeLink(item.sourceId, 'document');
  const label = meeting ? turn == null ? '查看逐字稿' : '查看原话' : onDocument ? '打开原文' : '查看文档';
  return <Link to={link} className="moment-source">
    {item.sourceTitle && <span title={item.sourceTitle}>{item.sourceTitle}</span>}
    <span>{label}<ArrowUpRight size={14} aria-hidden /></span>
  </Link>;
}

// 切页时卸载旧图。私有图片只经已登录的 API 读取，不为未翻到的卡片预取大图。
function Artwork({ id, workspaceId, available }: { id: string; workspaceId: string; available: boolean }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    const { signal } = controller;
    client.get<never, { image: MomentImage | null; meta: ViewMeta }>(
      '/moments/' + encodeURIComponent(id) + '/image', { signal, params: { workspaceId } },
    ).then(({ image }) => {
      if (!signal.aborted && image?.data && ['image/png', 'image/jpeg'].includes(image.mimeType)) {
        setSrc('data:' + image.mimeType + ';base64,' + image.data);
      }
    }).catch(() => { /* 保留本地插画 */ });
    return () => controller.abort();
  }, [id, workspaceId, available]);

  return src ? <details className="moment-art">
    <summary aria-label="展开或收起时刻配画" title="查看完整配画">
      <img alt="AI 绘制的时刻配画" src={src} onError={() => setSrc('')} />
    </summary>
  </details> : <div className="moment-art moment-illustration" aria-hidden="true" />;
}

function Postmark() {
  return <svg className="moment-postmark" viewBox="0 0 124 64" aria-hidden="true" fill="none" stroke="currentColor">
    <g transform="translate(85 32) rotate(-14)">
      <circle r="28" /><circle r="24.5" strokeWidth=".55" />
      <path d="M-19 11Q-10 5 -4 8T19 5 M-19 14Q-10 8 -4 11T19 8 M-15 1Q-2 -7 5 1Q9 -5 16 -5" />
      <circle cx="-6" cy="-11" r="4" fill="currentColor" stroke="none" />
    </g>
    {[25, 30, 35, 40].map(y => <path key={y} d={'M2 ' + y + 'q13 -7 27 0t27 0'} strokeWidth=".85" />)}
  </svg>;
}

function Page({ item, workspaceId }: { item: Moment; workspaceId: string }) {
  const { kind, title, body, quote, sourceAt } = item;
  const date = typeof sourceAt === 'string' && Number.isFinite(Date.parse(sourceAt)) ? sourceAt.slice(0, 10) : null;
  return <div className="moment-sheet">
    <Artwork id={item.id} workspaceId={workspaceId} available={item.hasImage} />
    <div className="moment-text">
      {kind === 'letter' && <Postmark />}
      <div className="moment-byline">
        <span>{momentNames[kind]}</span>
        {date && <time dateTime={sourceAt!}>{date.replaceAll('-', ' · ')}</time>}
      </div>
      {title && title !== quote && <h3>{title}</h3>}
      <blockquote>{quote}</blockquote>
      {body && body !== quote && <p>{body}</p>}
    </div>
  </div>;
}

// 调用方以用户和工作区为 key，切换身份时在新请求发出前清除上一工作区的内容。
export function useMomentItems(workspaceId: string, {
  sourceType, sourceId, reading, archive,
}: DeckProps & { archive?: 'all' | Moment['kind'] } = {}) {
  const [items, setItems] = useState<Moment[]>([]);
  const [status, setStatus] = useState<'pending' | 'ready' | 'error'>('pending');
  const [attempt, setAttempt] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const text = reading?.text;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const scope: Scope = sourceType ? { sourceType, sourceId } : {};
    const params = archive
      ? { workspaceId, view: 'archive', ...(archive === 'all' ? {} : { kind: archive }), ...(cursor && { cursor }) }
      : { workspaceId, ...scope };
    client.get<never, { items: Moment[]; meta: ViewMeta; nextCursor?: string | null }>('/moments', { params, signal })
      .then(({ items, nextCursor }) => {
        if (signal.aborted) return;
        if (!Array.isArray(items)) { setStatus('error'); return; }
        const incoming = items.filter(item => inScope(item, scope) && (text === undefined || text.includes(item.quote))
          && (!archive || archive === 'all' || item.kind === archive));
        setItems(previous => {
          if (!archive) return incoming;
          const byId = new Map((cursor ? previous : []).map(item => [item.id, item]));
          for (const item of incoming) byId.set(item.id, item);
          return [...byId.values()];
        });
        setNext(archive && typeof nextCursor === 'string' && nextCursor !== cursor ? nextCursor : null);
        setStatus('ready');
      }).catch(() => { if (!signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [workspaceId, sourceType, sourceId, text, attempt, archive, cursor]);
  function loadMore() {
    if (!next || status !== 'ready') return;
    setStatus('pending');
    setCursor(next);
  }
  return { items, status, hasMore: !!next, loadMore, retry: () => { setStatus('pending'); setAttempt(n => n + 1); } };
}

function Reader({ workspaceId, ...scope }: DeckProps & { workspaceId: string }) {
  const { items } = useMomentItems(workspaceId, scope);
  const [picked, setPicked] = useState<string>();
  const { momentId, locate } = scope.reading ?? {};

  useEffect(() => {
    setPicked(undefined);
    if (!momentId || !locate) return;
    const target = items.find(item => item.id === momentId);
    if (target) locate(target.quote);
  }, [items, momentId, locate]);

  const page = Math.max(0, items.findIndex(item => item.id === (picked ?? momentId)));
  if (!items.length) return null;
  return <section className="moment-deck" aria-label="时刻" data-source={scope.sourceType}>
    <MomentCard items={items} page={page} workspaceId={workspaceId} onPage={index => setPicked(items[index].id)}
      onDocument={scope.sourceType === 'document'} reading={scope.reading} />
  </section>;
}

export function MomentCard({ items, page, workspaceId, onPage, onDocument = false, reading }: {
  items: Moment[]; page: number; workspaceId: string; onPage: (page: number) => void;
  onDocument?: boolean; reading?: DeckProps['reading'];
}) {
  const item = items[page];
  if (!item) return null;
  const step = (n: number) => onPage((page + n + items.length) % items.length);
  return <article className="moment-card" data-kind={item.kind}>
    <div aria-live="polite" aria-atomic="true">
      <Page key={item.id} item={item} workspaceId={workspaceId} />
    </div>
    <footer className="moment-foot">
      <SourceLink item={item} onDocument={onDocument} reading={reading} />
      {items.length > 1 && <div className="moment-pager" role="group" aria-label="翻阅时刻">
        <button type="button" aria-label="上一张" onClick={() => step(-1)}><ChevronLeft size={17} /></button>
        <span>{page + 1} / {items.length}</span>
        <button type="button" aria-label="下一张" onClick={() => step(1)}><ChevronRight size={17} /></button>
      </div>}
    </footer>
  </article>;
}

export function MomentDeck(scope: DeckProps) {
  const { user, currentWorkspace } = useAuth();
  if (!user?.id || !currentWorkspace?.id || scope.sourceType && !scope.sourceId?.trim()) return null;
  // 切换身份、工作区或来源时同步丢弃旧内容，避免等待新请求期间短暂显示上一页。
  const key = JSON.stringify([user.id, currentWorkspace.id, scope.sourceType, scope.sourceId]);
  return <Reader key={key} workspaceId={currentWorkspace.id} {...scope} />;
}
