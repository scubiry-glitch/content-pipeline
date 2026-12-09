// CEO 生产壳不得存在 Mock 假信号通道
// Relates: ADR-006 CEO 信噪比审计 · 第 5 节（A 移除生产入口 + C 边界守卫 + B 删除演示数据）
//
// 背景：`WorldShell` 曾常驻挂载 `prototype/meeting/_mockToggle` 的 Provider 与开关条，
// 真实用户可以用右下角圆点、Alt+M 或 localStorage 键 `meeting-proto.forceMock`
// 把自己切到演示数据；开关不约束写路径，演示数据还能被 POST 到真实接口。
//
// 守卫放在 api 的 tests/unit 里，因为 CI 只跑 `vitest run tests/unit`，
// 而 webapp/tests 目前没有可用的运行基线。

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEBAPP_SRC = resolve(HERE, '../../../../webapp/src');
const CEO_DIR = join(WEBAPP_SRC, 'apps', 'ceo');
const PROTOTYPE_DIR = join(WEBAPP_SRC, 'prototype');
const SHIM = join(CEO_DIR, 'shared', 'useForceMock.ts');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const rel = (p: string) => relative(WEBAPP_SRC, p).split(sep).join('/');
const read = (p: string) => readFileSync(p, 'utf8');
/** 守卫只看可执行代码：注释里描述历史（提到 localStorage / MockToggle）不算违规 */
const code = (p: string) => stripComments(read(p));

/** 去掉注释，避免把说明文字里的路径当成 import */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
}

const SPECIFIER_RE = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]\s*\)?|require\(\s*['"]([^'"]+)['"]\s*\)/g;

function importSpecifiers(src: string): string[] {
  const out: string[] = [];
  const clean = stripComments(src);
  for (const m of clean.matchAll(SPECIFIER_RE)) out.push(m[1] ?? m[2]);
  return out;
}

function pointsAtPrototype(file: string, spec: string): boolean {
  if (!spec.startsWith('.')) return /(^|\/)prototype\//.test(spec);
  const abs = resolve(dirname(file), spec);
  return abs === PROTOTYPE_DIR || abs.startsWith(PROTOTYPE_DIR + sep);
}

const CEO_FILES = walk(CEO_DIR);

describe('CEO 生产壳 · Mock 假信号通道', () => {
  it('扫描到 CEO 源码（守卫本身不能空转）', () => {
    expect(CEO_FILES.length).toBeGreaterThan(50);
    expect(CEO_FILES.map(rel)).toContain('apps/ceo/WorldShell.tsx');
  });

  it('apps/ceo/** 不得 import prototype/**', () => {
    const offenders: string[] = [];
    for (const f of CEO_FILES) {
      for (const spec of importSpecifiers(read(f))) {
        if (pointsAtPrototype(f, spec)) offenders.push(`${rel(f)} → ${spec}`);
      }
    }
    expect(offenders, `CEO 生产代码仍依赖未扶正的原型目录:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('生产壳不挂载 Mock 开关（Provider / Bar / useMockToggle）', () => {
    const hits = CEO_FILES.filter((f) => /MockToggleProvider|MockToggleBar|useMockToggle/.test(code(f))).map(rel);
    expect(hits, `生产壳仍可切换到演示数据:\n${hits.join('\n')}`).toEqual([]);
  });

  it('apps/ceo/** 不读 Mock 开关的持久化键', () => {
    const hits = CEO_FILES.filter((f) => code(f).includes('meeting-proto.forceMock')).map(rel);
    expect(hits, hits.join('\n')).toEqual([]);
  });

  it('apps/ceo/** 已无 forceMock 分支与 useForceMock 引用', () => {
    const hits = CEO_FILES.filter((f) => /useForceMock|forceMock/.test(code(f))).map(rel);
    expect(hits, `仍有房间组件保留演示数据分支:\n${hits.join('\n')}`).toEqual([]);
    expect(existsSync(SHIM), 'apps/ceo/shared/useForceMock.ts 应随演示数据一起删除').toBe(false);
  });

  it('apps/ceo/** 不得 import 演示数据模块', () => {
    const offenders: string[] = [];
    for (const f of CEO_FILES) {
      for (const spec of importSpecifiers(read(f))) {
        const base = spec.split('/').pop() ?? '';
        if (/fixtures?(\.[jt]sx?)?$/i.test(base)) offenders.push(`${rel(f)} → ${spec}`);
      }
    }
    expect(offenders, `CEO 生产代码仍引用演示数据:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('apps/ceo/** 下不得存在 fixture 文件', () => {
    const files = walk(CEO_DIR)
      .filter((p) => /fixtures?\.[jt]sx?$/i.test(p))
      .map(rel);
    expect(files, files.join('\n')).toEqual([]);
  });

  it('apps/ceo/** 不得再标注演示数据', () => {
    const hits = CEO_FILES.filter((f) => /FIXTURE|演示数据|示例数据/.test(code(f))).map(rel);
    expect(hits, hits.join('\n')).toEqual([]);
  });
});
