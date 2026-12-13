import { readFileSync } from 'node:fs';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KnowledgeShell } from '../src/apps/knowledge/KnowledgeShell';

vi.mock('../src/components/WorkspacePill', () => ({ WorkspacePill: () => null }));

const CSS_PATH = new URL('../src/apps/knowledge/knowledge-studio.css', import.meta.url);
const css = () => readFileSync(CSS_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** 只留顶层规则：去掉所有 @media 块，媒体查询里的声明在桌面（>860px）不生效。 */
function topLevel(cssText: string) {
  let out = '';
  let i = 0;
  while (i < cssText.length) {
    const at = cssText.indexOf('@media', i);
    if (at === -1) {
      out += cssText.slice(i);
      break;
    }
    out += cssText.slice(i, at);
    let depth = 0;
    let j = cssText.indexOf('{', at);
    for (; j < cssText.length; j++) {
      if (cssText[j] === '{') depth++;
      else if (cssText[j] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    i = j + 1;
  }
  return out;
}

function ruleFor(selector: string, cssText: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[},])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(cssText);
  if (!match) return null;
  const display = [...match[1].matchAll(/display\s*:\s*([^;]+)/g)].pop()?.[1]?.trim() ?? null;
  return { at: match.index, display };
}

let store: Record<string, string>;
let narrow: boolean;

function stubBrowser() {
  store = {};
  narrow = false;
  const mq = {
    get matches() {
      return narrow;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal('window', {
    matchMedia: vi.fn(() => mq),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = String(v);
    },
    removeItem: (k: string) => {
      delete store[k];
    },
    clear: () => {
      store = {};
    },
  });
}

async function render() {
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(
      <MemoryRouter initialEntries={['/kb/storylines']}>
        <KnowledgeShell />
      </MemoryRouter>,
    );
  });
  return root;
}

const buttons = (root: ReturnType<typeof create>) => root.root.findAll((n) => n.type === 'button');
const buttonByLabel = (root: ReturnType<typeof create>, label: string) =>
  buttons(root).find((b) => b.props['aria-label'] === label);
const aside = (root: ReturnType<typeof create>) => root.root.find((n) => n.type === 'aside');

beforeEach(stubBrowser);
afterEach(() => {
  vi.unstubAllGlobals();
});

it('桌面（>860px）有可见的折叠开关：不能只挂 .kb-menu-btn（该类桌面是 display:none）', async () => {
  const root = await render();
  const toggle = buttonByLabel(root, '收窄主导航');
  expect(toggle, '桌面应渲染「收窄主导航」按钮').toBeTruthy();

  const classes = String(toggle!.props.className ?? '').split(/\s+/).filter(Boolean);
  const own = classes.find((c) => c !== 'kb-menu-btn');
  expect(own, '折叠按钮需要一个独立类，不能只靠 .kb-menu-btn').toBeTruthy();

  const top = topLevel(css());
  const ownRule = ruleFor(`.${own}`, top);
  const baseRule = ruleFor('.kb-menu-btn', top);
  expect(baseRule?.display, '前提：.kb-menu-btn 在桌面是 none').toBe('none');
  expect(ownRule, `.${own} 必须有顶层（媒体查询外）规则`).toBeTruthy();
  expect(ownRule!.display).not.toBe('none');
  // 同特异度下后写者胜：必须排在 .kb-menu-btn 的 display:none 之后
  expect(ownRule!.at).toBeGreaterThan(baseRule!.at);
});

it('点击折叠开关：侧栏收成图标栏并持久化，再点展开', async () => {
  const root = await render();
  const toggle = buttonByLabel(root, '收窄主导航')!;
  expect(aside(root).props['data-collapsed']).toBe('false');

  await act(async () => toggle.props.onClick());
  expect(aside(root).props['data-collapsed']).toBe('true');
  expect(store.kb_rail_collapsed).toBe('1');
  expect(buttonByLabel(root, '展开主导航')).toBeTruthy();

  await act(async () => buttonByLabel(root, '展开主导航')!.props.onClick());
  expect(aside(root).props['data-collapsed']).toBe('false');
  expect(store.kb_rail_collapsed).toBe('0');
});

it('桌面重启后按 localStorage 恢复折叠态', async () => {
  store.kb_rail_collapsed = '1';
  const root = await render();
  expect(aside(root).props['data-collapsed']).toBe('true');
  expect(buttonByLabel(root, '展开主导航')).toBeTruthy();
});

it('窄屏（≤860px）走抽屉：不渲染桌面折叠开关，侧栏不折叠', async () => {
  narrow = true;
  const root = await render();
  expect(buttonByLabel(root, '收窄主导航')).toBeUndefined();
  expect(buttonByLabel(root, '打开导航')).toBeTruthy();
  expect(aside(root).props['data-collapsed']).toBe('false');
});

it('窄屏搜索按需展开，取消后恢复当前网址中的查询词', async () => {
  narrow = true;
  const root = await render();
  const open = buttonByLabel(root, '打开知识库搜索')!;
  expect(open.props['aria-expanded']).toBe(false);
  await act(async () => open.props.onClick());
  const input = () => root.root.findByProps({ 'aria-label': '全局搜索知识故事线' });
  expect(open.props['aria-expanded']).toBe(true);
  await act(async () => input().props.onChange({ target: { value: '临时关键词' } }));
  await act(async () => buttonByLabel(root, '取消搜索')!.props.onClick());
  expect(open.props['aria-expanded']).toBe(false);
  expect(input().props.value).toBe('');
  root.unmount();
});

it('窄屏点导航中的知识库标志也会关闭抽屉', async () => {
  narrow = true;
  const root = await render();
  await act(async () => buttonByLabel(root, '打开导航')!.props.onClick());
  expect(aside(root).props['aria-hidden']).toBeUndefined();
  await act(async () => root.root.findByProps({ className: 'kb-brand' }).props.onClick());
  expect(aside(root).props['aria-hidden']).toBe(true);
  root.unmount();
});
