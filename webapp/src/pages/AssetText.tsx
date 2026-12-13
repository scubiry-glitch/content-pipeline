import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { Asset } from '../api/client';
import { MomentDeck } from '../shared/moments/MomentDeck';

// 素材详情的旧接口有时省略来源类型。未知文本交给限定工作区与文档 ID 的时刻接口核对。
function canReadMoments(asset: Asset) {
  if (!asset.content.trim() || asset.metadata?.meeting_kind || asset.is_hidden) return false;
  if (asset.source_kind) return asset.source_kind === 'document';
  if (asset.asset_type && !['file', 'report'].includes(asset.asset_type)) return false;
  return !/^(?:image|audio|video|text\/rss|transcript|meeting)/i.test(asset.content_type);
}

export function AssetText({ asset }: { asset: Asset }) {
  const { hash } = useLocation();
  const momentId = new URLSearchParams(hash.slice(1)).get('moment');
  const [selected, setSelected] = useState<{ start: number; end: number; momentId: string | null } | null>(null);
  const focus = selected?.momentId === momentId ? selected : null;
  const mark = useRef<HTMLElement>(null);
  const text = asset.content;
  const locate = useCallback((quote: string) => {
    const start = text.indexOf(quote);
    if (start >= 0 && start === text.lastIndexOf(quote)) setSelected({ start, end: start + quote.length, momentId });
  }, [text, momentId]);
  useEffect(() => {
    if (focus) mark.current?.scrollIntoView({ block: 'center' });
  }, [focus]);
  return <>
    <pre className="content-text">{focus ? <>
      {text.slice(0, focus.start)}<mark ref={mark}>{text.slice(focus.start, focus.end)}</mark>{text.slice(focus.end)}
    </> : text}</pre>
    {canReadMoments(asset) && <MomentDeck sourceType="document" sourceId={asset.id} reading={{ text, momentId, locate }} />}
  </>;
}
