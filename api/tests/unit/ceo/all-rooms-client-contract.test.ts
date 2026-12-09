// CEO 全房间接口契约守卫
//
// 覆盖 webapp/src/apps/ceo/** 的每一个请求点，断言它在后端有对应路由。
// Boardroom 专项断言仍在 boardroom-client-contract.test.ts，这里只做「全房间 × 全路径」。
//
// 背景：P0-G1 的「已回应」按钮点了必然 404（前端 PATCH /concerns/:id，后端只有 /concerns/:id/status）。
// 那次靠人工审计发现，本守卫让同类问题在提交前就红。

import { describe, expect, it } from 'vitest';
import { WRAPPERS, matchesRoute, normalizePath, scanCeoClient, loadRegisteredRoutes } from './_clientContract.js';

const scan = scanCeoClient();

describe('CEO 全房间契约守卫 · 基建', () => {
  it('解析出的路由数量与应用规模相符', () => {
    // 从 server.ts 递归解析出的已注册路由；低于 700 说明解析链断了（曾因 import 别名断链掉到 397）
    expect(scan.routeCount).toBeGreaterThan(700);
  });

  it('六个房间的代表性路由都在解析结果里', () => {
    const routes = loadRegisteredRoutes();
    for (const r of [
      'GET /api/v1/ceo/tower/commitments',
      'PATCH /api/v1/ceo/boardroom/concerns/:id/status',
      'POST /api/v1/ceo/balcony/three-questions/run',
      'GET /api/v1/ceo/situation/horizon',
      'GET /api/v1/ceo/war-room/gaps',
      'GET /api/v1/ceo/compass/atlas',
    ]) {
      expect([...routes]).toContain(r);
    }
  });

  it('路径归一化覆盖四种真实写法', () => {
    expect(normalizePath('/api/v1/ceo/tower/pulse')).toBe('/api/v1/ceo/tower/pulse');
    expect(normalizePath('/api/v1/ceo/people/${id}/expert')).toBe('/api/v1/ceo/people/:param/expert');
    expect(normalizePath('/api/v1/ceo/tower/dashboard${buildScopeQuery(scopeIds)}')).toBe('/api/v1/ceo/tower/dashboard');
    expect(normalizePath('/api/v1/ceo/compass/atlas?scopeId=${encodeURIComponent(id)}')).toBe('/api/v1/ceo/compass/atlas');
    // 查询串拼接（situation/horizon 的三段拼接）
    expect(normalizePath('/api/v1/ceo/situation/horizon${buildScopeQuery(s)}${sep}range=${range}')).toBe('/api/v1/ceo/situation/horizon');
    // 非本仓库 API 不参与比对
    expect(normalizePath('/api/other/x')).toBeNull();
  });

  it('能区分「方法不存在」与「路径不存在」', () => {
    const routes = loadRegisteredRoutes();
    expect(matchesRoute(routes, 'PATCH', '/api/v1/ceo/tower/pulse')).toBe(false); // 方法错
    expect(matchesRoute(routes, 'GET', '/api/v1/ceo/tower/puls')).toBe(false); // 路径错
    expect(matchesRoute(routes, 'GET', '/api/v1/ceo/tower/pulse')).toBe(true);
  });

  it('能抓到历史上那类 404（P0-G1 的「已回应」按钮）', () => {
    const routes = loadRegisteredRoutes();
    // 当时的写法：PATCH /concerns/:id；后端只有 /concerns/:id/status
    expect(matchesRoute(routes, 'PATCH', '/api/v1/ceo/boardroom/concerns/:param')).toBe(false);
    expect(matchesRoute(routes, 'PATCH', '/api/v1/ceo/boardroom/concerns/:param/status')).toBe(true);
  });

  it('每个登记的封装函数都真的被守卫用上了', () => {
    for (const w of WRAPPERS) expect(scan.wrapperHits[w.fn] ?? 0).toBeGreaterThan(0);
  });
});

describe('CEO 全房间契约守卫 · 覆盖度', () => {
  it('扫描到的请求点数量与应用规模相符', () => {
    // 91 处字面量 fetch；动态 URL 由变量规则补进来，只多不少
    // 请求点不得凭空消失（当前 145；新增只会更多）
    expect(scan.calls.length).toBeGreaterThanOrEqual(130);
  });

  it('每个静态请求点都命中后端路由', () => {
    expect(scan.violations).toEqual([]);
  });

  it('没有无法静态解析的请求点', () => {
    // 动态 URL 必须被解析出来，不得静默跳过：
    //   panorama/atlas 的三目变量、SayDoAudit 的 request()、EnqueueRunButton 的 endpoint。
    expect(scan.unresolved).toEqual([]);
  });

  it('原来四处动态 URL 都确实进入了扫描结果', () => {
    const covered = (needle: string) => scan.calls.some((c) => c.file.includes(needle));
    expect(covered('panorama/_panoramaApi.ts')).toBe(true);
    expect(covered('Compass/ProjectAtlas/_atlasApi.ts')).toBe(true);
    expect(covered('Compass/SayDoAudit.tsx')).toBe(true);
    expect(covered('shared/EnqueueRunButton.tsx')).toBe(true);
    // SSE 通道也走同一套比对
    expect(scan.calls.some((c) => c.normalized.endsWith('/runs/:param/stream'))).toBe(true);
  });

  it('守卫覆盖了写路径（不只是 GET）', () => {
    const methods = new Set(scan.calls.map((c) => c.method));
    for (const m of ['GET', 'POST', 'PATCH']) expect(methods).toContain(m);
    // 旧壳写路径：Tower 看板的承诺状态流转
    expect(scan.calls.some((c) => c.normalized === '/api/v1/commitments/:param/status')).toBe(true);
  });

  it('守卫覆盖了六个房间，没有一个房间漏扫', () => {
    const files = new Set(scan.calls.map((c) => c.file));
    for (const room of ['Tower', 'Boardroom', 'Compass', 'Situation', 'WarRoom', 'Balcony']) {
      expect([...files].some((f) => f.includes(`/rooms/${room}/`))).toBe(true);
    }
  });
});