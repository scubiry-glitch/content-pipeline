/**
 * MN_WORKER_ONLY 进程的诊断服务端口（2026-12-10 生产事故的回归测试）
 *
 * 事故：诊断服务沿用 API 的 PORT（3000）监听 127.0.0.1，而 API 监听 *:3000。同机运行时，
 * 发往 127.0.0.1:3000 的请求全部落到诊断服务，前端服务转发的 /api/* 因此约一小时全部 404，
 * 两边进程都显示正常。修法：诊断端口只认 MN_WORKER_DIAG_PORT（默认 3100），与 PORT 无关。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_WORKER_DIAGNOSTICS_PORT,
  resolveWorkerDiagnosticsPort,
} from '../../../src/config/workerDiagnosticsPort.js';

describe('resolveWorkerDiagnosticsPort', () => {
  it('未设置 → 默认 3100，无告警', () => {
    expect(resolveWorkerDiagnosticsPort({})).toEqual({ port: 3100, source: 'default', warnings: [] });
    expect(DEFAULT_WORKER_DIAGNOSTICS_PORT).toBe(3100);
  });

  it('事故回归：只配置了 API 的 PORT，诊断端口不得沿用', () => {
    expect(resolveWorkerDiagnosticsPort({ PORT: '3000' })).toEqual({ port: 3100, source: 'default', warnings: [] });
    expect(resolveWorkerDiagnosticsPort({ PORT: '3006' })).toEqual({ port: 3100, source: 'default', warnings: [] });
  });

  it('MN_WORKER_DIAG_PORT 显式指定 → 采用（两端空白忽略）', () => {
    expect(resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: '3200', PORT: '3000' })).toEqual({
      port: 3200,
      source: 'env',
      warnings: [],
    });
    expect(resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: ' 3200 ' }).port).toBe(3200);
  });

  it('非法值 → 回落默认端口并告警', () => {
    for (const bad of ['abc', '0', '70000', '12.5', '3e3', '3000abc']) {
      const r = resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: bad, PORT: '3000' });
      expect(r.port, `MN_WORKER_DIAG_PORT=${JSON.stringify(bad)}`).toBe(3100);
      expect(r.source).toBe('default');
      expect(r.warnings, `MN_WORKER_DIAG_PORT=${JSON.stringify(bad)}`).toHaveLength(1);
      expect(r.warnings[0]).toContain('MN_WORKER_DIAG_PORT');
      expect(r.warnings[0]).toContain('3100');
    }
  });

  it('只含空白 → 视为未设置，无告警', () => {
    expect(resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: '  ', PORT: '3000' })).toEqual({
      port: 3100,
      source: 'default',
      warnings: [],
    });
  });

  it('显式指定成与 API 端口相同 → 仍采用，但给出明确告警', () => {
    const r = resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: '3000', PORT: '3000' });
    expect(r.port).toBe(3000);
    expect(r.source).toBe('env');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('PORT');
    expect(r.warnings[0]).toContain('127.0.0.1');
  });

  it('显式指定的端口与 PORT 不同、或 PORT 本身不合法 → 不误报', () => {
    expect(resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: '3000' }).warnings).toEqual([]);
    expect(resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: '3000', PORT: 'abc' }).warnings).toEqual([]);
    expect(resolveWorkerDiagnosticsPort({ MN_WORKER_DIAG_PORT: '3000', PORT: '3100' }).warnings).toEqual([]);
  });
});

describe('诊断端口的接线（源码约束）', () => {
  const src = (rel: string) => readFileSync(join(__dirname, '../../../src', rel), 'utf8');

  it('workerDiagnostics.ts 不再读取 PORT，端口只来自 resolveWorkerDiagnosticsPort', () => {
    const text = src('modules/meeting-notes/runs/workerDiagnostics.ts');
    expect(text).not.toMatch(/process\.env\.PORT\b/);
    expect(text).toContain('resolveWorkerDiagnosticsPort()');
  });

  it('server.ts 的 worker 分支不得把 API 端口交给诊断服务', () => {
    const text = src('server.ts');
    const call = text.match(/startWorkerDiagnosticsServer\(([^;]*)\);/);
    expect(call, 'server.ts 应调用 startWorkerDiagnosticsServer').not.toBeNull();
    expect(call![1]).not.toMatch(/\bport\b/);
  });
});
