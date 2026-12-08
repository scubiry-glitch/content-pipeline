/**
 * ADR-006 P0.9 · 护栏测试：巨型文件只出不进 + 400 行告警清单
 *
 * 1. 硬门槛（ratchet，只减不增）：
 *    - api/src/modules/meeting-notes/router.ts <= 5074
 *    - api/src/modules/meeting-notes/runs/runEngine.ts <= 2929（2026-12-08 拆出 runEngineHelpers.ts）
 *    - api/src/modules/content-library/ContentLibraryEngine.ts <= 3000
 * 2. 软告警（不阻断 CI）：
 *    - 扫描 api/src/modules 与 api/src/kernel 下超过 400 行的 TS 文件，输出告警统计，
 *      提醒新文件遵守 <= 400 行约束。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '../../../src');

export const MEGA_FILE_LINE_CEILINGS: Readonly<Record<string, number>> = {
  'modules/meeting-notes/router.ts': 5074,
  'modules/meeting-notes/runs/runEngine.ts': 2929,
  'modules/content-library/ContentLibraryEngine.ts': 3000,
};

const ADVISORY_MAX_LINES = 400;

function countLines(filePath: string): number {
  const raw = fs.readFileSync(filePath, 'utf8');
  if (raw.length === 0) return 0;
  // 与 `wc -l` 一致：统计换行符数；若末尾无换行则补 1
  let count = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) === 10) count += 1;
  }
  return raw.endsWith('\n') ? count : count + 1;
}

function walkTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx|mts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('ADR-006 P0.9 · 巨型文件护栏', () => {
  it('三大巨型文件行数不得超过基线阈值（只出不进 ratchet）', () => {
    const violations: string[] = [];

    for (const [relPath, ceiling] of Object.entries(MEGA_FILE_LINE_CEILINGS)) {
      const absPath = path.join(SRC_ROOT, relPath);
      expect(fs.existsSync(absPath), `缺少受监控文件: ${relPath}`).toBe(true);
      const actual = countLines(absPath);
      if (actual > ceiling) {
        violations.push(`${relPath}: ${actual} 行 > 上限 ${ceiling} 行（超出 +${actual - ceiling} 行）`);
      }
    }

    expect(
      violations,
      `巨型文件禁止继续膨胀，请将新逻辑拆至独立子模块：\n${violations.join('\n')}`,
    ).toEqual([]);
  });

  it('400 行上限软告警扫描（仅输出清单，不阻断测试）', () => {
    const roots = [path.join(SRC_ROOT, 'modules'), path.join(SRC_ROOT, 'kernel')];
    const oversized: Array<{ file: string; lines: number }> = [];

    for (const root of roots) {
      for (const file of walkTsFiles(root)) {
        const lines = countLines(file);
        if (lines > ADVISORY_MAX_LINES) {
          oversized.push({
            file: path.relative(SRC_ROOT, file).split(path.sep).join('/'),
            lines,
          });
        }
      }
    }

    oversized.sort((a, b) => b.lines - a.lines);
    if (oversized.length > 0) {
      const top5 = oversized
        .slice(0, 5)
        .map((x) => `${x.file} (${x.lines})`)
        .join(', ');
      console.warn(
        `[file-size-guard] advisory: ${oversized.length} files in modules/kernel exceed ${ADVISORY_MAX_LINES} lines (top 5: ${top5})`,
      );
    }

    // 确认 kernel/ 下新建文件全部保持精简（<= 400 行）
    const kernelOversized = oversized.filter((x) => x.file.startsWith('kernel/'));
    expect(kernelOversized).toEqual([]);
  });
});
