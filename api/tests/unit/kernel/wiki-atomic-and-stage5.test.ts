/**
 * ADR-006 P1.6 · Stage 5 畸形输出容错降级（10 种形态）+ kernel/wiki 原子写盘单测
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic, renderFrontmatter, parseFrontmatter } from '../../../src/kernel/wiki/index.js';
import { parseNarrative, runStage5 } from '../../../src/modules/meeting-notes/runs/staged/stage5.js';

const M = '22222222-2222-2222-2222-222222222222';
const stage0: any = {
  turns: [{ n: 1, speaker: '张三', text: '暂缓华东扩张，先算清成本。' }],
  speakers: [{ key: '张三', label: '张三', personId: 'u-z', personRef: 'P:01', matchTier: 'exact', turnCount: 1, chars: 12, durationSec: null, speakingPct: 100 }],
  people: [{ ref: 'P:01', id: 'u-z', name: '张三', aliases: [] }],
  entities: [],
  segments: [],
  refMap: { people: { 'P:01': 'u-z' }, entities: {} },
  stats: { turnCount: 1, speakerCount: 1, chars: 12, segmentCount: 1, durationSec: null },
};
const skeleton: any = {
  decisions: [{ localId: 'D01', title: '暂缓华东扩张', rationale: '成本偏高', proposer: { name: '张三', refId: 'P:01', personId: 'u-z' }, anchorTurns: [1], quote: null }],
  commitments: [{ localId: 'C01', text: '下周提交成本测算', owner: { name: '张三', refId: 'P:01', personId: 'u-z' }, due: '2026-12-14', anchorTurns: [1] }],
  assumptions: [],
  openQuestions: [{ localId: 'Q01', text: '何时重启扩张评估', category: 'strategic', owner: null, anchorTurns: [1] }],
  risks: [{ localId: 'R01', text: '窗口期错失', severity: 'med', about: [], anchorTurns: [1] }],
  claims: [],
  relations: [],
};

describe('P1.6 · Stage 5 叙述：10 种畸形 LLM 输出均零报错降级', () => {
  const MALFORMED_OUTPUTS: Array<[string, string]> = [
    ['1. 空字符串', ''],
    ['2. 纯自然语言拒绝', '抱歉，我无法为您生成该 JSON，请提供更多上下文。'],
    ['3. 只有开围栏的截断 JSON', '```json\n{"tldr": "暂缓扩张", "decision": "先算成本'],
    ['4. 尾部多余逗号 + 裸换行', '{\n"tldr": "暂缓扩张",\n"decision": "第一段\n第二段",\n}'],
    ['5. JSON 数组而非对象', '[{"tldr":"错位"}]'],
    ['6. XML/HTML 错乱输出', '<html><body>502 Bad Gateway</body></html>'],
    ['7. 空对象', '{}'],
    ['8. 全是空白字段', '{"tldr":"   ","decision":"","scqa":{"situation":"","complication":"","question":"","answer":""}}'],
    ['9. 前后废话包裹损坏大括号', '以下是结果：{{ "foo": bar }} 完成！'],
    ['10. Markdown 列表但无对应字段', '- 第一条\n- 第二条\n- 第三条'],
  ];

  it.each(MALFORMED_OUTPUTS)('畸形输出 [%s] → runStage5 不抛错，稳定产出有效 tldr / decision', async (_label, rawOutput) => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const completeWithSystem = vi.fn(async () => rawOutput);
    const deps = { db: { query }, llm: { complete: vi.fn(), completeWithSystem } } as any;

    const r = await runStage5(deps, {
      meetingId: M,
      runId: 'run-malformed',
      title: '华东策略周会',
      stage0,
      resolved: { skeleton } as any,
      stage3: null,
      roster: null,
    });

    expect(r.errors).toEqual([]);
    expect(['ok', 'fallback']).toContain(r.stats.narrative);
    expect(r.analysis.summary.tldr).toBeTruthy();
    expect(r.analysis.summary.decision).toBeTruthy();
    if (r.stats.narrative === 'fallback') {
      expect(r.analysis.summary.scqa?.situation).toBeTruthy();
      expect(r.analysis.summary.scqa?.answer).toBeTruthy();
    }
  });

  it('可修复的 JSON（围栏 + 裸换行 + 尾逗号）仍直接解析成功', () => {
    const raw = '结果如下：\n```json\n{\n  "tldr": "暂缓扩张",\n  "decision": "第一段\n第二段",\n}\n```';
    const parsed = parseNarrative(raw);
    expect(parsed).toEqual({
      tldr: '暂缓扩张',
      decision: '第一段\n第二段',
      scqa: null,
    });
  });
});

describe('P1.6 · kernel/wiki 原子写盘（中途中断不留半截文件）', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = '';
  });

  it('正常写入与 frontmatter 往返完整，且目录无残留 .tmp 文件', async () => {
    dir = await mkdtemp(join(tmpdir(), 'kernel-wiki-atomic-'));
    const file = join(dir, 'entities', 'org', 'e1.md');
    const content = `${renderFrontmatter({ type: 'entity', canonical_name: '贝壳' })}\n\n# 贝壳\n`;
    await writeFileAtomic(file, content);

    const disk = await readFile(file, 'utf8');
    expect(parseFrontmatter(disk).frontmatter.canonical_name).toBe('贝壳');
    const entries = await readdir(join(dir, 'entities', 'org'));
    expect(entries).toEqual(['e1.md']);
  });

  it('新文件中途崩溃：目标文件不存在，临时文件被清理', async () => {
    dir = await mkdtemp(join(tmpdir(), 'kernel-wiki-crash-new-'));
    const file = join(dir, 'new-page.md');

    await expect(
      writeFileAtomic(file, 'HALF_WRITTEN_CONTENT', {
        beforeRename: async () => {
          throw new Error('SIGKILL_SIMULATED');
        },
      }),
    ).rejects.toThrow('SIGKILL_SIMULATED');

    expect(existsSync(file)).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it('覆盖旧文件中途崩溃：旧文件完好无损，不留半截内容或 .tmp 文件', async () => {
    dir = await mkdtemp(join(tmpdir(), 'kernel-wiki-crash-existing-'));
    const file = join(dir, 'existing.md');
    await writeFileAtomic(file, 'ORIGINAL_COMPLETE_VERSION');

    await expect(
      writeFileAtomic(file, 'CORRUPTED_NEW_VERSION', {
        beforeRename: async () => {
          throw new Error('DISK_CRASH_SIMULATED');
        },
      }),
    ).rejects.toThrow('DISK_CRASH_SIMULATED');

    expect(await readFile(file, 'utf8')).toBe('ORIGINAL_COMPLETE_VERSION');
    expect(await readdir(dir)).toEqual(['existing.md']);
  });
});
