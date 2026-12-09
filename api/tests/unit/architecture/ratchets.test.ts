/**
 * 只减不增的棘轮（ADR-007 G4.1 / G4.2 / G5.2 / G5.4，计划 §1.1 收窄版）
 *
 * 规则统一：按文件计数，任何文件不得超过基线；基线里没有的文件视为 0（新文件不许有）。
 * 范围：api/src/**\/*.ts，不含 src/scripts/（命令行工具，console / env 是正常用法）。
 *   - process.env 读取：另不含 src/config/（配置该读的地方）
 *   - console.*：存量 1,7xx 处不改，只是不再增加
 *   - `as any`
 *   - modules/** import routes/ 或 services/（kernel/** 已由 module-contracts 规则 3 零容忍）
 *
 * 数字变少时测试照样通过，并提示可以收紧；收紧或确需例外时：
 *   RATCHET_UPDATE=1 npx vitest run tests/unit/architecture/ratchets.test.ts
 * 重写基线文件 ratchets.baseline.json，改动随 PR 审。
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '../../../src');
const BASELINE = join(__dirname, 'ratchets.baseline.json');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
}
const files = walk(SRC)
  .map((p) => ({ rel: relative(SRC, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }))
  .filter((f) => !f.rel.startsWith('scripts/'));

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

type Rule = { id: string; describe: string; measure: () => Record<string, number> };
const perFile = (re: RegExp, keep: (rel: string) => boolean) => () =>
  Object.fromEntries(files.filter((f) => keep(f.rel)).map((f) => [f.rel, count(f.text, re)]).filter(([, n]) => (n as number) > 0));

const RULES: Rule[] = [
  { id: 'process-env', describe: 'process.env 读取（src/config/ 以外）', measure: perFile(/\bprocess\.env\b/g, (r) => !r.startsWith('config/')) },
  { id: 'console', describe: 'console.* 调用', measure: perFile(/\bconsole\.(log|warn|error|info|debug)\(/g, () => true) },
  { id: 'as-any', describe: '`as any`', measure: perFile(/\bas any\b/g, () => true) },
  {
    id: 'modules-import-legacy',
    describe: 'modules/** import routes/ 或 services/',
    measure: perFile(/from ['"](?:\.\.\/)+(?:routes|services)\//g, (r) => r.startsWith('modules/')),
  },
];

const current = Object.fromEntries(RULES.map((r) => [r.id, r.measure()]));
const total = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);

if (process.env.RATCHET_UPDATE === '1') {
  const sorted = Object.fromEntries(
    Object.entries(current).map(([id, m]) => [id, { total: total(m), files: Object.fromEntries(Object.entries(m).sort()) }]),
  );
  writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + '\n');
}
const baseline: Record<string, { total: number; files: Record<string, number> }> = existsSync(BASELINE)
  ? JSON.parse(readFileSync(BASELINE, 'utf8'))
  : {};

describe('棘轮：只减不增（ADR-007 §1.1）', () => {
  for (const rule of RULES) {
    it(`${rule.describe}：任何文件不超过基线`, () => {
      const base = baseline[rule.id];
      expect(base, `缺基线，先跑 RATCHET_UPDATE=1`).toBeDefined();
      const over = Object.entries(current[rule.id])
        .filter(([f, n]) => n > (base.files[f] ?? 0))
        .map(([f, n]) => `${f}: ${base.files[f] ?? 0} → ${n}`);
      expect(over, `${rule.describe}增加了（新代码请换写法；确需例外更新基线并在 PR 里说明）`).toEqual([]);
      const now = total(current[rule.id]);
      if (now < base.total) console.info(`[ratchet] ${rule.id} ${base.total} → ${now}，可以跑 RATCHET_UPDATE=1 收紧基线`);
    });
  }
});
