// 知识看板 /kb 主题守卫：嵌入新壳的页面不得再写死颜色。
// 每个颜色都必须写成 var(--kb-xxx, #原色)：在 /kb 里跟随宣纸 / 夜墨主题，
// 在旧 /knowledge/* 路由里变量未定义、回落到原色，外观不变。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = __dirname;
const FILES = [
  'GraphTreePage.tsx',
  'GraphTreeView.tsx',
  'StorylinesPage.tsx',
  'StorylineDetailView.tsx',
  'KbStorylineEnhancements.tsx',
  'PivotMatrixPage.tsx',
  'AttentionMatrixView.tsx',
  'attentionModel.ts',
  'PivotTableView.tsx',
  'PivotPage.tsx',
  'pivot.css',
  'TimelinePage.tsx',
  'TimelineCanvasView.tsx',
  'KbTimelineExtensions.tsx',
  'DocumentFilters.tsx',
  'DocumentsPage.tsx',
  'NodeDetailPage.tsx',
  'RoutesRegistryPage.tsx',
  'IngestProgressPage.tsx',
  'RunsStatusPage.tsx',
  'KnowledgeOpsViews.tsx',
  'KbNodeEvidencePanel.tsx',
  'KbPipelineRunsSection.tsx',
  'KbConceptMountsSection.tsx',
  'QcCardPage.tsx',
  'KbGoldQcSection.tsx',
  '../../shared/ViewMetaBar.tsx',
];

/** 去掉合法写法 var(--kb-xxx, #hex) 之后，剩下的 #hex 都是写死颜色 */
export function bareHexColors(source: string): string[] {
  const withoutTokens = source.replace(/var\(--kb-[a-z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '');
  const withoutComments = withoutTokens.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return withoutComments.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) ?? [];
}

describe('bareHexColors', () => {
  it('放过 var(--kb-*, #hex)，抓出写死的颜色', () => {
    expect(bareHexColors("color: 'var(--kb-ink-3, #6b7280)'")).toEqual([]);
    expect(bareHexColors("border: '1px solid #e5e7eb'")).toEqual(['#e5e7eb']);
    expect(bareHexColors("// 注释里的 #fff 不算\nconst a = 1;")).toEqual([]);
  });
});

describe('/kb 嵌入页面只用主题色', () => {
  for (const file of FILES) {
    it(`${file} 没有写死颜色`, () => {
      const source = readFileSync(resolve(DIR, file), 'utf8');
      expect(bareHexColors(source)).toEqual([]);
    });
  }
});
