// PersonLLMProfileContent — 把人物 AI 画像的 Markdown 渲染为易读排版，
// 并将末尾「## 7. 专家库档案」的原始 JSON 收纳到可展开折叠区，避免手机/桌面暴露原始 Markdown 语法。

import { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const SECTION7_RE = /\n(?=#{1,3}\s*7[.\s、]?\s*专家库档案[\s\S]*)/;

function splitProfileMarkdown(raw: string, personName: string, streaming: boolean): {
  narrative: string;
  jsonSection: string | null;
} {
  // 去掉与弹窗标题重复的首行 `# 人物姓名`
  let text = raw.replace(/^\s*#\s+([^\n]+)\n+/, (match, title: string) =>
    title.trim() === personName.trim() ? '' : match,
  );

  let jsonSection: string | null = null;
  const idx = text.search(SECTION7_RE);
  if (idx >= 0) {
    jsonSection = text.slice(idx).trim();
    text = text.slice(0, idx).trimEnd();
  } else {
    // 若模型直接输出了 ```json 而未写 ## 7 标题，也同样收纳
    const fenceIdx = text.indexOf('```json');
    if (fenceIdx >= 0) {
      jsonSection = text.slice(fenceIdx).trim();
      text = text.slice(0, fenceIdx).trimEnd();
    }
  }

  // 流式输出中若末尾恰好停在未闭合的 `**`，临时补齐避免闪出裸星号
  if (streaming) {
    const boldCount = (text.match(/\*\*/g) ?? []).length;
    if (boldCount % 2 === 1) text += '**';
  }

  return { narrative: text, jsonSection };
}

function extractJsonPreview(section: string): string {
  const m = section.match(/```json\s*\n?([\s\S]*?)(?:\n```|$)/);
  return m ? m[1].trim() : section;
}

const mdComponents: Components = {
  h1: ({ children }) => (
    <h3 style={{
      margin: '16px 0 8px',
      fontFamily: 'var(--serif)',
      fontSize: 17,
      fontWeight: 600,
      color: 'var(--ink)',
      lineHeight: 1.4,
    }}>{children}</h3>
  ),
  h2: ({ children }) => (
    <h3 style={{
      margin: '18px 0 8px',
      paddingBottom: 6,
      borderBottom: '1px solid var(--line-2)',
      fontFamily: 'var(--serif)',
      fontSize: 15.5,
      fontWeight: 600,
      color: 'var(--ink)',
      lineHeight: 1.4,
      letterSpacing: '-0.005em',
    }}>{children}</h3>
  ),
  h3: ({ children }) => (
    <h4 style={{
      margin: '12px 0 6px',
      fontFamily: 'var(--sans)',
      fontSize: 14,
      fontWeight: 600,
      color: 'var(--ink)',
      lineHeight: 1.45,
    }}>{children}</h4>
  ),
  p: ({ children }) => (
    <p style={{
      margin: '0 0 10px',
      fontFamily: 'var(--sans)',
      fontSize: 14,
      lineHeight: 1.75,
      color: 'var(--ink-2, var(--ink))',
      overflowWrap: 'anywhere',
    }}>{children}</p>
  ),
  ul: ({ children }) => (
    <ul style={{
      margin: '0 0 12px',
      paddingLeft: 18,
      display: 'flex',
      flexDirection: 'column',
      gap: 7,
    }}>{children}</ul>
  ),
  ol: ({ children }) => (
    <ol style={{
      margin: '0 0 12px',
      paddingLeft: 20,
      display: 'flex',
      flexDirection: 'column',
      gap: 7,
    }}>{children}</ol>
  ),
  li: ({ children }) => (
    <li style={{
      fontFamily: 'var(--sans)',
      fontSize: 13.5,
      lineHeight: 1.72,
      color: 'var(--ink-2, var(--ink))',
      overflowWrap: 'anywhere',
    }}>{children}</li>
  ),
  strong: ({ children }) => (
    <strong style={{
      fontWeight: 600,
      color: 'var(--ink)',
    }}>{children}</strong>
  ),
  blockquote: ({ children }) => (
    <blockquote style={{
      margin: '8px 0 12px',
      padding: '8px 12px',
      borderLeft: '3px solid var(--line)',
      background: 'var(--paper-2)',
      borderRadius: '0 4px 4px 0',
      color: 'var(--ink-2)',
      fontSize: 13.5,
      lineHeight: 1.65,
    }}>{children}</blockquote>
  ),
  code: ({ children, className }) => {
    const isBlock = Boolean(className?.includes('language-'));
    if (isBlock) {
      return (
        <code style={{
          display: 'block',
          padding: '10px 12px',
          background: 'var(--paper-2)',
          border: '1px solid var(--line-2)',
          borderRadius: 6,
          fontFamily: 'var(--mono, monospace)',
          fontSize: 11.5,
          lineHeight: 1.55,
          overflowX: 'auto',
          whiteSpace: 'pre',
          color: 'var(--ink-2)',
        }}>{children}</code>
      );
    }
    return (
      <code style={{
        padding: '1px 5px',
        background: 'var(--paper-2)',
        borderRadius: 4,
        fontFamily: 'var(--mono, monospace)',
        fontSize: '0.88em',
        color: 'var(--ink)',
      }}>{children}</code>
    );
  },
  hr: () => (
    <hr style={{ border: 0, borderTop: '1px solid var(--line-2)', margin: '14px 0' }} />
  ),
  table: ({ children }) => (
    <div style={{ overflowX: 'auto', margin: '10px 0 14px' }}>
      <table style={{
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: 12.5,
      }}>{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th style={{
      textAlign: 'left',
      padding: '6px 8px',
      borderBottom: '1px solid var(--line)',
      background: 'var(--paper-2)',
      fontWeight: 600,
      color: 'var(--ink)',
    }}>{children}</th>
  ),
  td: ({ children }) => (
    <td style={{
      padding: '6px 8px',
      borderBottom: '1px solid var(--line-2)',
      color: 'var(--ink-2)',
      verticalAlign: 'top',
    }}>{children}</td>
  ),
};

export function PersonLLMProfileContent({
  content,
  personName,
  streaming = false,
}: {
  content: string;
  personName: string;
  streaming?: boolean;
}) {
  const { narrative, jsonSection } = useMemo(
    () => splitProfileMarkdown(content, personName, streaming),
    [content, personName, streaming],
  );

  return (
    <div className="mn-person-llm-md">
      {narrative && (
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={mdComponents}>
          {narrative}
        </ReactMarkdown>
      )}
      {jsonSection && (
        <details style={{
          marginTop: 14,
          border: '1px solid var(--line-2)',
          borderRadius: 6,
          background: 'var(--paper-2)',
          padding: '8px 12px',
        }}>
          <summary style={{
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 500,
            color: 'var(--ink-3)',
            userSelect: 'none',
          }}>
            {streaming
              ? '正在生成结构化专家档案 JSON（点击可展开查看）…'
              : '结构化专家档案 JSON（供下方导入专家库使用，点击展开）'}
          </summary>
          <pre style={{
            margin: '10px 0 2px',
            padding: '10px 12px',
            background: 'var(--paper)',
            border: '1px solid var(--line-2)',
            borderRadius: 4,
            fontFamily: 'var(--mono, monospace)',
            fontSize: 11,
            lineHeight: 1.55,
            color: 'var(--ink-2)',
            overflowX: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}>{extractJsonPreview(jsonSection)}</pre>
        </details>
      )}
    </div>
  );
}
