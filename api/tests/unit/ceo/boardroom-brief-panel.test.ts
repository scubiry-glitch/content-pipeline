/**
 * G-B6：董事会厅 ②③… 三个面板合并（P2）。
 * ②预读包草稿、⑥一页纸套版、⑦历史档案读的是同一张 ceo_briefs，却各自
 * fetch 一次 /briefs——同屏三个面板、三次全表查询，内容还高度重叠。
 * 合成一个面板三个 tab，共用一次 /briefs；/one-pager 切到该 tab 才拉。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const dir = join(REPO, 'webapp/src/apps/ceo/rooms/Boardroom');
const room = (f: string) => readFileSync(join(dir, f), 'utf8');
const index = () => room('index.tsx');

describe('G-B6 · 一次 /briefs 供养三个视图', () => {
  it('BriefPanel 只发一条 /briefs 请求', () => {
    const src = room('BriefPanel.tsx');
    const hits = src.match(/\/api\/v1\/ceo\/boardroom\/briefs\b/g) ?? [];
    expect(hits.length).toBe(1);
  });

  it('BriefPanel 按所选范围取，且换范围会重取', () => {
    const src = room('BriefPanel.tsx');
    expect(src).toMatch(/useSelectedScopes/);
    expect(src).toMatch(/buildScopeQuery/);
    expect(src).toMatch(/\[scopeKey\]/);
  });

  it('一页纸惰性加载：只有切到该 tab 才请求 /one-pager', () => {
    const src = room('BriefPanel.tsx');
    expect(src).toMatch(/\/one-pager\$\{/);
    // 请求必须在 tab === 'onepager' 的条件分支里，不能和 /briefs 并列发起
    expect(src).not.toMatch(/Promise\.all\(/);
    expect(src).toMatch(/tab === 'onepager'/);
  });

  it('三个 tab：目录 / 一页纸 / 场次', () => {
    const src = room('BriefPanel.tsx');
    expect(src).toMatch(/['"]toc['"]/);
    expect(src).toMatch(/['"]onepager['"]/);
    expect(src).toMatch(/['"]sessions['"]/);
  });
});

describe('G-B6 · 截断与失败不伪装', () => {
  it('保留「仅显示最新 N 份，共 M 份」', () => {
    const src = room('BriefPanel.tsx');
    expect(src).toMatch(/仅显示最新/);
    expect(src).toMatch(/total/);
    expect(src).toMatch(/truncated/);
  });

  it('请求失败与「没有简报」分开说', () => {
    const src = room('BriefPanel.tsx');
    expect(src).toMatch(/failed/);
    expect(src).toMatch(/读取失败|查询失败/);
  });

  it('多选范围时重新汇编显式说明只支持单个范围（后端 409）', () => {
    const src = room('BriefPanel.tsx');
    expect(src).toMatch(/scopeIds\.length > 1/);
    expect(src).toMatch(/一次只能重新汇编一个范围/);
  });
});

describe('G-B6 · 面板收敛到一处', () => {
  it('index.tsx 只挂一个 BriefPanel，不再逐个引用三个旧组件', () => {
    const src = index();
    expect(src).toMatch(/BriefPanel/);
    expect(src).not.toMatch(/from '\.\/PrebriefDraft'/);
    expect(src).not.toMatch(/from '\.\/VersionsTabs'/);
    expect(src).not.toMatch(/from '\.\/BriefArchives'/);
  });

  it('被取代的三个旧组件已删除', () => {
    for (const f of ['PrebriefDraft.tsx', 'VersionsTabs.tsx', 'BriefArchives.tsx']) {
      expect(existsSync(join(dir, f)), `${f} 应已删除`).toBe(false);
    }
  });
});