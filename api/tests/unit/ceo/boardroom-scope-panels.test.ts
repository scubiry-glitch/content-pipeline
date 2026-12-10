/**
 * G-B1b：董事会厅面板接入范围筛选（P1-3）。
 * 上方有范围选择器，但只有 ①②④ 真正按范围过滤：⑤反方演练、⑥一页纸、
 * ⑦历史档案仍是全库。⓪口径一致性是工作区级（表里没有 scope_id），
 * 不能假装跟随筛选，必须写明。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const room = (f: string) => readFileSync(join(REPO, 'webapp/src/apps/ceo/rooms/Boardroom', f), 'utf8');
const index = () => readFileSync(join(REPO, 'webapp/src/apps/ceo/rooms/Boardroom/index.tsx'), 'utf8');

describe('G-B1b · ⑤ 反方演练按范围取', () => {
  it('RebuttalRehearsal 用 useSelectedScopes 并拼 buildScopeQuery', () => {
    const src = room('RebuttalRehearsal.tsx');
    expect(src).toMatch(/useSelectedScopes/);
    expect(src).toMatch(/buildScopeQuery/);
    expect(src).toMatch(/\/api\/v1\/ceo\/boardroom\/rebuttals\$\{/);
  });
});

describe('G-B1b · ⑥ 一页纸与套版按范围取', () => {
  it('VersionsTabs 的 /briefs 与 /one-pager 都带范围参数', () => {
    const src = room('VersionsTabs.tsx');
    expect(src).toMatch(/useSelectedScopes/);
    expect(src).toMatch(/\/briefs\$\{/);
    expect(src).toMatch(/\/one-pager\$\{/);
    expect(src).not.toMatch(/fetch\('\/api\/v1\/ceo\/boardroom\/briefs'\)/);
  });
});

describe('G-B1b · ⑦ 历史档案按范围取', () => {
  it('BriefArchives 拼 buildScopeQuery', () => {
    const src = room('BriefArchives.tsx');
    expect(src).toMatch(/useSelectedScopes/);
    expect(src).toMatch(/buildScopeQuery/);
    expect(src).toMatch(/\/briefs\$\{/);
  });
});

describe('G-B1b · ⓪ 口径一致性写明是工作区级', () => {
  it('面板说明里标注不随范围筛选变化', () => {
    const src = index();
    expect(src).toMatch(/口径一致性审查/);
    expect(src).toMatch(/全工作区|不随范围筛选/);
  });
});