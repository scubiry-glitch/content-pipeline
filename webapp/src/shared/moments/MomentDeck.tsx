import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react';
import client from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { meetingTranscriptTurnLink, nodeLink } from '../appLinks';
import type { ViewMeta } from '../viewMeta';
import './moment-deck.css';

const names = {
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
type Moment = Source & {
  id: string;
  kind: keyof typeof names;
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
  return item && Object.hasOwn(names, item.kind)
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
function Artwork({ id, workspaceId }: { id: string; workspaceId: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    client.get<never, { image: MomentImage | null; meta: ViewMeta }>(
      '/moments/' + encodeURIComponent(id) + '/image', { signal, params: { workspaceId } },
    ).then(({ image }) => {
      if (!signal.aborted && image?.data && ['image/png', 'image/jpeg'].includes(image.mimeType)) {
        setSrc('data:' + image.mimeType + ';base64,' + image.data);
      }
    }).catch(() => { /* 无画时只读文字 */ });
    return () => controller.abort();
  }, [id, workspaceId]);

  return src ? <div className="moment-art">
    <img alt="AI 绘制的时刻配画" src={src} decoding="async" onError={() => setSrc('')} />
  </div> : null;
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
    {item.hasImage && <Artwork id={item.id} workspaceId={workspaceId} />}
    {kind === 'letter' && <Postmark />}
    <div className="moment-text">
      <div className="moment-byline">
        <span>{names[kind]}</span>
        {date && <time dateTime={sourceAt!}>{date.replaceAll('-', ' · ')}</time>}
      </div>
      {title && title !== quote && <h3>{title}</h3>}
      <blockquote>{quote}</blockquote>
      {body && body !== quote && <p>{body}</p>}
    </div>
  </div>;
}

function Reader({ workspaceId, sourceType, sourceId, reading }: DeckProps & { workspaceId: string }) {
  const [items, setItems] = useState<Moment[]>([]);
  const [picked, setPicked] = useState<string>();
  const { text, momentId, locate } = reading ?? {};
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const scope: Scope = sourceType ? { sourceType, sourceId } : {};
    client.get<never, { items: Moment[]; meta: ViewMeta }>('/moments', { params: { workspaceId, ...scope }, signal })
      .then(({ items }) => {
        if (!signal.aborted && Array.isArray(items)) {
          setItems(items.filter(item => inScope(item, scope) && (text === undefined || text.includes(item.quote))));
        }
      }).catch(() => { /* 可选内容，不影响主页面 */ });
    return () => controller.abort();
  }, [workspaceId, sourceType, sourceId, text]);

  useEffect(() => {
    setPicked(undefined);
    if (!momentId || !locate) return;
    const target = items.find(item => item.id === momentId);
    if (target) locate(target.quote);
  }, [items, momentId, locate]);

  const page = Math.max(0, items.findIndex(item => item.id === (picked ?? momentId)));
  const item = items[page];
  if (!item) return null;
  const step = (n: number) => setPicked(items[(page + n + items.length) % items.length].id);
  return <section className="moment-deck" aria-label="时刻" data-source={sourceType}>
    <article className="moment-card" data-kind={item.kind}>
      <div aria-live="polite" aria-atomic="true">
        <Page key={item.id} item={item} workspaceId={workspaceId} />
      </div>
      <footer className="moment-foot">
        <SourceLink item={item} onDocument={sourceType === 'document'} reading={reading} />
        {items.length > 1 && <div className="moment-pager" role="group" aria-label="翻阅时刻">
          <button type="button" aria-label="上一张" onClick={() => step(-1)}><ChevronLeft size={17} /></button>
          <span>{page + 1} / {items.length}</span>
          <button type="button" aria-label="下一张" onClick={() => step(1)}><ChevronRight size={17} /></button>
        </div>}
      </footer>
    </article>
  </section>;
}

export function MomentDeck(scope: DeckProps) {
  const { user, currentWorkspace } = useAuth();
  if (!user?.id || !currentWorkspace?.id || scope.sourceType && !scope.sourceId?.trim()) return null;
  // 切换身份、工作区或来源时同步丢弃旧内容，避免等待新请求期间短暂显示上一页。
  const key = JSON.stringify([user.id, currentWorkspace.id, scope.sourceType, scope.sourceId]);
  return <Reader key={key} workspaceId={currentWorkspace.id} {...scope} />;
}
