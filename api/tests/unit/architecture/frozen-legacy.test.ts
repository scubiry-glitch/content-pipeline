/**
 * 冻结登记守卫（ADR-007 G2.3）
 *
 * 登记文件 03-architecture/frozen-legacy.json 由 api/scripts/audit/legacy-inventory.ts 生成。
 * 三条规矩：
 *   1) 冻结文件的非空非注释行数不能超过基线（要长，先重跑脚本，让 diff 里看得见）
 *   2) 旧壳（src/routes、src/services、src/agents）里不能出现没登记的文件
 *   3) modules/、kernel/ 对冻结文件的 import 只能减不能增
 * 行数算法与脚本一致：非空、不以 // 开头。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SRC = join(API_ROOT, 'src');
const REGISTRY = JSON.parse(readFileSync(join(API_ROOT, '..', '03-architecture/frozen-legacy.json'), 'utf8')) as {
  frozen: Record<string, number>;
  mergePending: string[];
  moduleImports: string[];
};
const norm = (p: string) => p.replace(/^(\.\.\/)+/, '');

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

const nonBlankLines = (file: string): number =>
  readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() && !/^\s*\/\//.test(l)).length;

const legacyDirs = ['routes', 'services', 'agents'];
const legacyFiles = legacyDirs.flatMap((d) => walk(join(SRC, d))).map((p) => relative(SRC, p));
const registered = new Set([...Object.keys(REGISTRY.frozen), ...REGISTRY.mergePending]);

describe('frozen-legacy · 冻结登记', () => {
  it('旧壳里每个文件都在登记里（新文件必须经脚本登记）', () => {
    const unknown = legacyFiles.filter((f) => !registered.has(f));
    expect(unknown, '旧壳新增了未登记文件，跑 api/scripts/audit/legacy-inventory.ts 重新生成').toEqual([]);
    const gone = [...registered].filter((f) => !existsSync(join(SRC, f)));
    expect(gone, '登记里有已删除的文件，重新生成登记').toEqual([]);
  });

  it('登记只有 routes / services / agents 下的文件', () => {
    for (const f of registered) expect(legacyDirs.some((d) => f.startsWith(d + '/')), f).toBe(true);
  });

  it('冻结文件行数不超过基线', () => {
    const grown = Object.entries(REGISTRY.frozen)
      .map(([f, base]) => ({ f, base, now: nonBlankLines(join(SRC, f)) }))
      .filter((x) => x.now > x.base);
    expect(grown.map((x) => `${x.f}: ${x.base} → ${x.now}`)).toEqual([]);
  });

  it('modules/、kernel/ 对冻结文件的 import 只减不增', () => {
    const frozen = new Set(Object.keys(REGISTRY.frozen));
    const found: string[] = [];
    const IMPORT_RE = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;
    for (const dir of ['modules', 'kernel']) {
      for (const file of walk(join(SRC, dir))) {
        const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        for (const m of text.matchAll(IMPORT_RE)) {
          const target = relative(SRC, resolve(dirname(file), m[1].replace(/\.js$/, '.ts')));
          if (frozen.has(target)) found.push(`${relative(SRC, file)} -> ${target}`);
        }
      }
    }
    const base = new Set(REGISTRY.moduleImports.map(norm));
    const added = found.filter((x) => !base.has(norm(x)));
    expect(added, '新代码不能引用冻结的旧壳').toEqual([]);
  });
});
