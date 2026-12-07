/**
 * ADR-006 P0.8 · 跨模块静态契约测试（Ratchet 只减不增）
 *
 * 三条硬规则：
 *   1. modules/<A>/** 不得 import modules/<B>/** 除 index.{js,ts} 以外的内部文件
 *      （现存 16 处技术债登记于 KNOWN_CROSS_MODULE_IMPORTS，只减不增）
 *   2. 各模块不得通过 SQL 字面量写（INSERT/UPDATE/DELETE）其他模块拥有的表
 *      （现存 5 处技术债登记于 KNOWN_CROSS_MODULE_SQL_WRITES，只减不增；content_facts 已清零）
 *   3. api/src/kernel/** 不得 import 任何 api/src/modules/**（零容忍，无白名单）
 *   5. CEO 只经 content-library/index 与 v_content_* 视图读取 App 2（P5.3，零容忍）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '../../../src');
const MODULES_ROOT = path.join(SRC_ROOT, 'modules');
const KERNEL_ROOT = path.join(SRC_ROOT, 'kernel');

/** 现存跨模块内部 import 白名单（目标 ≤ 16，ratchet 只减不增；P1.6 已收紧至 10） */
const KNOWN_CROSS_MODULE_IMPORTS: readonly string[] = [
  'modules/ceo/panorama/service.ts -> meeting-notes/axes/registry.js',
  'modules/ceo/prompts/l3Context.ts -> meeting-notes/runs/nodeIdentity.js',
  'modules/meeting-notes/parse/participantExtractor.ts -> content-library/consolidation/entityResolver.js',
  'modules/meeting-notes/review/entityReviewService.ts -> content-library/consolidation/mergeEntities.js',
  'modules/meeting-notes/runs/persistClaudeWiki.ts -> content-library/consolidation/entityResolver.js',
  'modules/meeting-notes/runs/persistClaudeWiki.ts -> content-library/wiki/templates.js',
  'modules/meeting-notes/runs/runEngine.ts -> content-library/wiki/wikiGenerator.js',
  'modules/meeting-notes/scripts/backfillPeopleContentEntity.ts -> content-library/consolidation/entityResolver.js',
  'modules/meeting-notes/wiki/meetingAxesGenerator.ts -> content-library/wiki/templates.js',
  'modules/meeting-notes/wiki/meetingScopeGenerator.ts -> content-library/wiki/templates.js',
];

/** 现存跨模块 SQL 写表白名单（ratchet 只减不增） */
const KNOWN_CROSS_MODULE_SQL_WRITES: readonly string[] = [
  'modules/ceo/pipelines/promptHandlers.ts -> mn_runs (owner: meeting-notes)',
  'modules/ceo/pipelines/runHandlers.ts -> mn_runs (owner: meeting-notes)',
  'modules/ceo/pipelines/runQueue.ts -> mn_runs (owner: meeting-notes)',
  'modules/meeting-notes/review/entityReviewService.ts -> content_entity_merge_candidates (owner: content-library)',
  'modules/meeting-notes/router.ts -> expert_profiles (owner: expert-library)',
];

const TABLE_OWNERSHIP_PREFIXES: ReadonlyArray<{ prefix: string; owner: string }> = [
  { prefix: 'mn_', owner: 'meeting-notes' },
  { prefix: 'ceo_', owner: 'ceo' },
  { prefix: 'content_', owner: 'content-library' },
  { prefix: 'expert_', owner: 'expert-library' },
  { prefix: 'kernel_', owner: 'kernel' },
];

const TABLE_OWNERSHIP_EXACT: Readonly<Record<string, string>> = {
  experts: 'expert-library',
};

function walkTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function extractRelativeImports(source: string): string[] {
  const clean = stripComments(source);
  const re =
    /(?:import|export)\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  const specs: string[] = [];
  for (const m of clean.matchAll(re)) {
    const spec = m[1] || m[2];
    if (spec && spec.startsWith('.')) specs.push(spec);
  }
  return specs;
}

function listModules(): string[] {
  return fs
    .readdirSync(MODULES_ROOT)
    .filter((d) => fs.statSync(path.join(MODULES_ROOT, d)).isDirectory())
    .sort();
}

function ownerOfTable(tableName: string): string | null {
  const t = tableName.toLowerCase();
  if (TABLE_OWNERSHIP_EXACT[t]) return TABLE_OWNERSHIP_EXACT[t];
  for (const rule of TABLE_OWNERSHIP_PREFIXES) {
    if (t.startsWith(rule.prefix)) return rule.owner;
  }
  return null;
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

describe('ADR-006 P0.8 · 跨模块静态契约测试', () => {
  it('规则 1：modules/<A> 不得 import modules/<B> 除 index 外的内部文件（ratchet 只减不增）', () => {
    const modules = listModules();
    const actualSet = new Set<string>();

    for (const mod of modules) {
      for (const file of walkTsFiles(path.join(MODULES_ROOT, mod))) {
        const text = fs.readFileSync(file, 'utf8');
        const relFile = toPosix(path.relative(SRC_ROOT, file));
        for (const spec of extractRelativeImports(text)) {
          const resolved = path.resolve(path.dirname(file), spec);
          const relToModules = path.relative(MODULES_ROOT, resolved);
          if (relToModules.startsWith('..')) continue;
          const parts = toPosix(relToModules).split('/');
          const targetMod = parts[0];
          if (!targetMod || targetMod === mod || !modules.includes(targetMod)) continue;
          const subpath = parts.slice(1).join('/');
          if (!subpath || /^index(\.(js|ts|mts|mjs))?$/.test(subpath)) continue;
          actualSet.add(`${relFile} -> ${targetMod}/${subpath}`);
        }
      }
    }

    const whitelist = new Set(KNOWN_CROSS_MODULE_IMPORTS);
    const unexpected = [...actualSet].filter((v) => !whitelist.has(v)).sort();
    const stale = [...whitelist].filter((v) => !actualSet.has(v)).sort();

    expect(
      unexpected,
      `发现新增跨模块内部 import（请改走目标模块 index.ts）：\n${unexpected.join('\n')}`,
    ).toEqual([]);
    expect(
      stale,
      `以下白名单项已被消除，请从 KNOWN_CROSS_MODULE_IMPORTS 删除以收紧 ratchet：\n${stale.join('\n')}`,
    ).toEqual([]);
    expect(KNOWN_CROSS_MODULE_IMPORTS.length).toBeLessThanOrEqual(16);
  });

  it('规则 2：各模块不得通过 SQL 字面量写（INSERT/UPDATE/DELETE）其他模块拥有的表', () => {
    const modules = listModules();
    const writeRe =
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:ONLY\s+)?(?:public\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
    const actualSet = new Set<string>();

    for (const mod of modules) {
      for (const file of walkTsFiles(path.join(MODULES_ROOT, mod))) {
        const clean = stripComments(fs.readFileSync(file, 'utf8'));
        const relFile = toPosix(path.relative(SRC_ROOT, file));
        for (const m of clean.matchAll(writeRe)) {
          const tbl = m[1].toLowerCase();
          const owner = ownerOfTable(tbl);
          if (!owner || owner === mod) continue;
          actualSet.add(`${relFile} -> ${tbl} (owner: ${owner})`);
        }
      }
    }

    const whitelist = new Set(KNOWN_CROSS_MODULE_SQL_WRITES);
    const unexpected = [...actualSet].filter((v) => !whitelist.has(v)).sort();
    const stale = [...whitelist].filter((v) => !actualSet.has(v)).sort();

    expect(
      unexpected,
      `发现新增跨模块 SQL 写表（请改走表归属模块的公开接口）：\n${unexpected.join('\n')}`,
    ).toEqual([]);
    expect(
      stale,
      `以下跨模块写表白名单已消除，请从 KNOWN_CROSS_MODULE_SQL_WRITES 删除：\n${stale.join('\n')}`,
    ).toEqual([]);
    // 明确守卫 P0.7 成果：meeting-notes 不再直接写 content_facts
    expect([...actualSet].some((v) => v.includes('content_facts'))).toBe(false);
  });

  it('规则 3：kernel/ 成形且不得 import 任何 modules/、routes/ 或 services/（零容忍）', () => {
    // 校验 P1.1 kernel 四大子域齐备
    for (const sub of ['workspace', 'events', 'contracts', 'wiki']) {
      expect(
        fs.existsSync(path.join(KERNEL_ROOT, sub, 'index.ts')),
        `缺少 kernel/${sub}/index.ts`,
      ).toBe(true);
    }

    const forbiddenRoots = ['modules', 'routes', 'services'];
    const violations: string[] = [];

    for (const file of walkTsFiles(KERNEL_ROOT)) {
      const text = fs.readFileSync(file, 'utf8');
      const relFile = toPosix(path.relative(SRC_ROOT, file));
      for (const spec of extractRelativeImports(text)) {
        const resolved = path.resolve(path.dirname(file), spec);
        const relToSrc = toPosix(path.relative(SRC_ROOT, resolved));
        const topDir = relToSrc.split('/')[0];
        if (forbiddenRoots.includes(topDir)) {
          violations.push(`${relFile} -> ${relToSrc}`);
        }
      }
    }

    expect(
      violations,
      `kernel/ 严禁依赖业务 modules/、routes/ 或 services/：\n${violations.join('\n')}`,
    ).toEqual([]);
  });

  it('规则 4（P1.8）：runs/staged/** 与 kernel/** 禁止 import runs/legacy/** 或 4 个旧引擎兼容入口', () => {
    const legacyDir = path.join(MODULES_ROOT, 'meeting-notes', 'runs', 'legacy');
    const legacyFiles = ['oneshotRunner', 'claudeCliRunner', 'persistClaudeAxes', 'persistClaudeFacts'];
    for (const name of legacyFiles) {
      expect(fs.existsSync(path.join(legacyDir, `${name}.ts`)), `缺少 runs/legacy/${name}.ts`).toBe(true);
    }

    const forbiddenTargets = new Set([
      ...legacyFiles.map((n) => `modules/meeting-notes/runs/${n}`),
      ...legacyFiles.map((n) => `modules/meeting-notes/runs/legacy/${n}`),
    ]);

    const scanRoots = [
      path.join(MODULES_ROOT, 'meeting-notes', 'runs', 'staged'),
      KERNEL_ROOT,
    ];
    const violations: string[] = [];

    for (const root of scanRoots) {
      for (const file of walkTsFiles(root)) {
        const text = fs.readFileSync(file, 'utf8');
        const relFile = toPosix(path.relative(SRC_ROOT, file));
        for (const spec of extractRelativeImports(text)) {
          const resolved = path.resolve(path.dirname(file), spec);
          const relNoExt = toPosix(path.relative(SRC_ROOT, resolved)).replace(/\.(js|ts|mts|mjs)$/, '');
          if (relNoExt.startsWith('modules/meeting-notes/runs/legacy/') || forbiddenTargets.has(relNoExt)) {
            violations.push(`${relFile} -> ${relNoExt}`);
          }
        }
      }
    }

    expect(
      violations,
      `runs/staged/** 或 kernel/** 严禁反向引用 legacy 引擎：\n${violations.join('\n')}`,
    ).toEqual([]);
  });
  it('规则 5（P5.3）：CEO 只经 App 2 公开接口（content-library/index）与 v_content_* 视图读取 App 2，不直接查 content_* 表', () => {
    const ceoRoot = path.join(MODULES_ROOT, 'ceo');
    const violations: string[] = [];
    for (const file of walkTsFiles(ceoRoot)) {
      const text = fs.readFileSync(file, 'utf8');
      const relFile = toPosix(path.relative(SRC_ROOT, file));
      for (const m of text.matchAll(/\b(?:FROM|JOIN)\s+(content_[a-z_]+)/gi)) {
        violations.push(`${relFile}: SQL 直接读取 ${m[1]}`);
      }
      for (const spec of extractRelativeImports(text)) {
        const rel = toPosix(path.relative(SRC_ROOT, path.resolve(path.dirname(file), spec))).replace(/\.(js|ts|mts|mjs)$/, '');
        if (rel.startsWith('modules/content-library/') && rel !== 'modules/content-library/index') {
          violations.push(`${relFile} -> ${rel}`);
        }
      }
    }
    expect(violations, `CEO 越过 App 2 公开接口：\n${violations.join('\n')}`).toEqual([]);
    // 正向确认：CEO 确实在用 App 2 的简报接口
    const prompts = fs.readFileSync(path.join(ceoRoot, 'prompts', 'index.ts'), 'utf8');
    expect(prompts).toMatch(/getCeoKnowledgeBrief/);
  });
});
