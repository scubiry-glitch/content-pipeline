import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import postcss from 'postcss';
import { preprocessCSS, resolveConfig } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = (path: string) => readFileSync(resolve(root, path), 'utf8');

it('入口和专家页均可离线加载样式与图标', () => {
  for (const path of ['index.html', 'src/index.css', 'src/pages/ExpertAdmin.css']) {
    expect(source(path)).not.toMatch(/cdn\.tailwindcss\.com|fonts\.(googleapis|gstatic)\.com/);
  }
  expect(source('index.html')).not.toMatch(/tailwind\.config|<link[^>]+as="font"/);
});

it('Vite 生成主题色、响应式工具类、动态置信度颜色和本地字体', async () => {
  const config = await resolveConfig({ root, configFile: false }, 'build');
  const { code } = await preprocessCSS(source('src/index.css'), resolve(root, 'src/index.css'), config);
  // 按 CSS 规则而非压缩前的空白和换行检查基础样式，业务样式应在重置之后。
  const rules = postcss.parse(code);
  const declarations = (selector: string, prop: string) => {
    const values: string[] = [];
    rules.walkRules(rule => {
      if (rule.selectors.includes(selector)) rule.walkDecls(prop, decl => { values.push(decl.value); });
    });
    return values;
  };
  expect(declarations('button', 'background-color')).toContain('transparent');
  expect(declarations('h1', 'font-weight')).toContain('inherit');
  expect(declarations('a', 'text-decoration')).toContain('inherit');
  expect(declarations('input', 'font-family')).toContain('inherit');
  expect(declarations('select', 'appearance')).toContain('none');
  expect(declarations('body', 'line-height').at(-1)).toBe('1.6');
  expect(code).toContain('.bg-background');
  expect(code).toContain('.text-on-surface');
  expect(code).toContain('.md\\:grid-cols-2');
  for (const color of ['green', 'orange', 'red']) {
    expect(code).toContain(`.text-${color}-600`);
    expect(code).toContain(`.dark\\:text-${color}-400`);
  }
  expect(code).toContain('.material-symbols-outlined');
  expect(code).toContain('Material Symbols Outlined');
  expect(code).toMatch(/@font-face\s*\{[^}]*font-family:\s*['"]?Inter[^}]*\.woff2/);
  expect(code).not.toMatch(/@tailwind|https?:\/\/fonts\./);
}, 15_000);
