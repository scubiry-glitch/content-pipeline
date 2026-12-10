// Boardroom · ① ③ 合一的二级 tab：董事关切雷达 / 外脑批注
//
// 两块本来都是「本房间之外的质疑声音」：① 是董事提的问题，③ 是外部专家
// 写的批注。分开摆要读标题才分得清用途，而且批注常年只有零星几条却常驻
// 占半个网格、每次都发一条请求（G-B9）。
//
// 未选中的 tab 不挂载：没点开就不要发请求，也不要渲染空的骨架。

import { useState } from 'react';
import { ConcernsRadar } from './ConcernsRadar';
import { AnnotationsList } from './AnnotationsList';

type Tab = 'concerns' | 'annotations';

const TABS: Array<{ id: Tab; label: string; hint: string }> = [
  { id: 'concerns', label: '董事关切雷达', hint: '每位董事最近 3 次提的问题 · 滚动 90 天' },
  { id: 'annotations', label: '外脑批注', hint: '外部专家与观察者批注 · 需先绑定专家' },
];

export function ConcernAnnotationsTabs() {
  const [tab, setTab] = useState<Tab>('concerns');
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 8,
          marginBottom: 12,
          flexWrap: 'wrap',
        }}
      >
        {TABS.map((t) => {
          const on = t.id === tab;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-pressed={on}
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 10.5,
                letterSpacing: '0.12em',
                padding: '5px 12px',
                borderRadius: 99,
                cursor: 'pointer',
                border: `1px solid ${on ? 'rgba(212,168,75,0.55)' : 'rgba(212,168,75,0.18)'}`,
                background: on ? 'rgba(212,168,75,0.15)' : 'transparent',
                color: on ? '#D4A84B' : 'rgba(240,232,214,0.6)',
              }}
            >
              {t.label}
            </button>
          );
        })}
        <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'rgba(240,232,214,0.45)' }}>
          {active.hint}
        </span>
      </div>

      {tab === 'concerns' && <ConcernsRadar />}
      {tab === 'annotations' && <AnnotationsList />}
    </div>
  );
}