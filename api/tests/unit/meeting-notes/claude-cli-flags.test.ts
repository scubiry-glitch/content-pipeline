/**
 * cp（claude-cli）启动参数：--tools "" 等替代 --disallowed-tools（工具定义不再随请求发送，省约 2.2 万 token/次）
 * + 从 session jsonl 读取 thinking（可查看模型思考过程）
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliIsolationFlags, cliMaxTurns, readSessionThinking } from '../../../src/modules/meeting-notes/runs/claudeCliRunner.js';

describe('cliIsolationFlags', () => {
  it('默认：关全部内置工具 / MCP / slash 命令，保留 setting-sources', () => {
    const f = cliIsolationFlags({} as any);
    expect(f).toContain("--tools ''");
    expect(f).toContain('--strict-mcp-config');
    expect(f).toContain('--disable-slash-commands');
    expect(f).toContain('--setting-sources project,user');
    expect(f).not.toContain('--disallowed-tools');
  });
  it('MN_CLI_LEGACY_TOOL_FLAGS=1：回到旧的 --disallowed-tools', () => {
    const f = cliIsolationFlags({ MN_CLI_LEGACY_TOOL_FLAGS: '1' } as any);
    expect(f).toContain('--disallowed-tools');
    expect(f).not.toContain("--tools ''");
  });
});

describe('cliMaxTurns', () => {
  it('defaults to one turn and accepts the worker’s ten-turn override', () => {
    expect(cliMaxTurns({})).toBe(1);
    expect(cliMaxTurns({ MN_CLI_MAX_TURNS: '10' })).toBe(10);
    expect(cliMaxTurns({ MN_CLI_MAX_TURNS: '1.5' })).toBe(1);
    expect(cliMaxTurns({ MN_CLI_MAX_TURNS: '-1' })).toBe(1);
  });
});

describe('readSessionThinking', () => {
  it('在 projects 目录下找到 <sid>.jsonl，拼出所有 thinking 块', () => {
    const root = mkdtempSync(join(tmpdir(), 'cc-projects-'));
    mkdirSync(join(root, '-some-cwd'));
    const lines = [
      { type: 'user', message: { role: 'user', content: 'hi' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '先看决策' }, { type: 'text', text: '{}' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '再看风险' }] } },
      'not json',
    ];
    writeFileSync(join(root, '-some-cwd', 'sid-1.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
    expect(readSessionThinking('sid-1', root)).toEqual({ text: '先看决策\n\n再看风险', blocks: 2 });
  });
  it('找不到 / 没有 thinking → null', () => {
    const root = mkdtempSync(join(tmpdir(), 'cc-projects-'));
    expect(readSessionThinking('nope', root)).toBeNull();
    mkdirSync(join(root, 'd'));
    writeFileSync(join(root, 'd', 's.jsonl'), JSON.stringify({ message: { content: [{ type: 'text', text: 'x' }] } }));
    expect(readSessionThinking('s', root)).toBeNull();
  });
});
