import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './shared/ui.css';
import App from './App';
import { preloadMeetingPath } from './apps/meeting/preload';
import { preloadKnowledgePath } from './apps/knowledge/preload';
import { preloadCeoPath } from './apps/ceo/preload';

// 只预取当前入口的代码，与会话检查并行。业务请求仍由 RequireAuth 内的页面发起。
// 预取失败时由后续 React.lazy 正常加载并交给错误边界处理。
const path = window.location.pathname.replace(/\/+$/, '') || '/';
if (path === '/' || path === '/home-preview') void import('./pages/portal/integrated/IntegratedHome').catch(() => {});
else if (path.startsWith('/home-preview/')) void import('./pages/portal/integrated/channels/ChannelPage').catch(() => {});
else if (path === '/v2') void import('./pages/portal/PortalHome').catch(() => {});
else if (path === '/meeting' || path.startsWith('/meeting/')) void preloadMeetingPath(path);
else if (path === '/kb' || path.startsWith('/kb/') || path === '/knowledge' || path.startsWith('/knowledge/')) void preloadKnowledgePath(path);
else if (path === '/ceo' || path.startsWith('/ceo/')) void preloadCeoPath(path);

// Clipboard polyfill: navigator.clipboard 在非 secure context (http://) 上是 undefined.
// 全部 navigator.clipboard.writeText(...) 调用会爆 "Cannot read properties of undefined".
// 用 document.execCommand('copy') 兜底, 调用方不必改.
if (typeof navigator !== 'undefined' && !navigator.clipboard) {
  (navigator as any).clipboard = {
    writeText(text: string): Promise<void> {
      return new Promise((resolve, reject) => {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.left = '-9999px';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.focus();
          ta.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(ta);
          ok ? resolve() : reject(new Error('execCommand copy returned false'));
        } catch (e) {
          reject(e);
        }
      });
    },
    readText(): Promise<string> {
      return Promise.reject(new Error('clipboard.readText not supported in non-secure context'));
    },
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
