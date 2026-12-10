/**
 * ADR-006 CEO 信噪比审计 · P0-G1 · Boardroom 前端请求与后端路由契约守卫
 *
 * 背景：ConcernsRadar 的「已回应 / 归档」按钮请求 `PATCH /concerns/:id`，
 * 而后端只注册了 `PATCH /concerns/:id/status`，点击必然 404；
 * 界面只显示「更新失败」，关切在 UI 上永远关不掉，hero 的
 * `repeated_unanswered_concerns` 因此持续命中。
 *
 * 这里用静态比对锁住：Boardroom 前端发出的每个请求（方法 + 路径）
 * 都必须命中 boardroom/router.ts 中已注册的路由。
 * 只覆盖 Boardroom 房间（推广到六个房间另立 goal）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const CLIENT_DIR = path.join(ROOT, 'webapp/src/apps/ceo/rooms/Boardroom');
const ROUTER_FILE = path.join(ROOT, 'api/src/modules/ceo/rooms/boardroom/router.ts');
const PREFIX = '/api/v1/ceo/boardroom';

interface Call {
  file: string;
  method: string;
  /** 归一化后的相对路径，例如 /concerns/:param/status */
  path: string;
  raw: string;
}

function readRouterRoutes(): Array<{ method: string; path: string }> {
  const src = readFileSync(ROUTER_FILE, 'utf8');
  const out: Array<{ method: string; path: string }> = [];
  const re = /fastify\.(get|post|patch|put|delete)\(\s*'([^']+)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    out.push({ method: m[1].toUpperCase(), path: m[2] });
  }
  return out;
}

/** 取出 fetch( ... ) 的完整参数文本；无法配对时抛错，避免守卫静默失效 */
function readCallArgs(src: string, openIdx: number, file: string): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '`' || ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return src.slice(openIdx + 1, i);
    }
  }
  throw new Error(`${file}: 无法解析 fetch( 的参数（括号未配对），守卫需人工更新`);
}

/** `?a=1` 截断；`/${...}` → `/:param`；其余 `${...}` 视为查询串后缀，直接丢弃 */
function normalizePath(rawUrl: string): string {
  let p = rawUrl.split('?')[0];
  p = p.replace(/\/\$\{[^}]*\}/g, '/:param');
  p = p.split('${')[0];
  p = p.replace(/\/+$/, '');
  return p.startsWith(PREFIX) ? p.slice(PREFIX.length) || '/' : p;
}

function extractClientCalls(): { calls: Call[]; unresolved: string[] } {
  const calls: Call[] = [];
  const unresolved: string[] = [];
  for (const name of readdirSync(CLIENT_DIR).filter((f) => f.endsWith('.tsx'))) {
    const file = path.join(CLIENT_DIR, name);
    const src = readFileSync(file, 'utf8');
    // 文件内的 URL 常量（const BRIEFS = '/api/v1/ceo/boardroom/briefs'）。
    // 不展开就会把 `${BRIEFS}/regenerate` 当成「不是本房间的请求」静默跳过——守卫漏报。
    const consts: Record<string, string> = {};
    for (const cm of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*'([^']*)'/g)) consts[cm[1]] = cm[2];
    const re = /\bfetch\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const args = readCallArgs(src, m.index + m[0].length - 1, name);
      const urlMatch = /^\s*(`[^`]*`|'[^']*'|"[^"]*")/.exec(args);
      if (!urlMatch) {
        unresolved.push(`${name}: fetch(${args.slice(0, 40).trim()}…)`);
        continue;
      }
      // 展开本文件内的字符串常量；展开不掉的插值保留原样
      const rawUrl = urlMatch[1]
        .slice(1, -1)
        .replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g, (whole, id) => consts[id] ?? whole);
      if (!rawUrl.startsWith(PREFIX)) {
        // 明确的绝对路径（/api/v1/expert-library/* 等）不在本守卫范围
        if (rawUrl.startsWith('/api/')) continue;
        // 其余一律视为「无法静态解析」：相对路径、以 `${...}` 开头的拼接、未知常量。
        // 之前这里是 continue，导致 ${BRIEFS}${...} 这类写法被静默漏掉。
        unresolved.push(`${name}: fetch(${args.slice(0, 60).trim()}…)`);
        continue;
      }
      const methodMatch = /method:\s*'(GET|POST|PATCH|PUT|DELETE)'/i.exec(args);
      calls.push({
        file: name,
        method: (methodMatch?.[1] ?? 'GET').toUpperCase(),
        path: normalizePath(rawUrl),
        raw: rawUrl,
      });
    }
  }
  return { calls, unresolved };
}

function hit(client: Call, routes: Array<{ method: string; path: string }>): boolean {
  return routes.some((r) => {
    if (r.method !== client.method) return false;
    const c = client.path.split('/').filter(Boolean);
    const s = r.path.split('/').filter(Boolean);
    if (c.length !== s.length) return false;
    return c.every((seg, i) => seg === s[i] || s[i].startsWith(':'));
  });
}

describe('Boardroom 前端请求 ↔ 后端路由契约', () => {
  const routes = readRouterRoutes();
  const { calls, unresolved } = extractClientCalls();

  it('守卫自身有效：两侧都解析到了内容', () => {
    expect(routes.length, 'router.ts 未解析出任何路由').toBeGreaterThan(15);
    // 解析数量不能写死下限：面板合并会减少前端调用，数量本身不是有效性证明。
    // 改为断言「每个面板都有调用」+ 已知写调用必须被解析到。
    expect(calls.length, '前端未解析出任何 boardroom 请求').toBeGreaterThan(0);
    for (const panelPath of ['/concerns', '/briefs', '/promises', '/rebuttals', '/annotations', '/consistency', '/directors', '/header', '/one-pager']) {
      expect(
        calls.some((c) => c.path === panelPath || c.path.startsWith(`${panelPath}/`)),
        `前端没有任何请求打到 ${panelPath}：要么面板被删了，要么提取逻辑坏了`,
      ).toBe(true);
    }
    // 已知正确的写调用必须被解析到，否则说明提取逻辑坏了
    expect(calls.some((c) => c.method === 'PATCH' && c.path === '/directors/:param')).toBe(true);
    expect(routes.some((r) => r.method === 'PATCH' && r.path === '/concerns/:id/status')).toBe(true);
  });

  it('前端没有无法静态解析的 fetch 调用', () => {
    expect(unresolved, '存在无法静态解析的 fetch，守卫会漏掉这些请求').toEqual([]);
  });

  it('每个前端请求都命中已注册路由', () => {
    const missing = calls.filter((c) => !hit(c, routes));
    expect(
      missing.map((c) => `${c.file}: ${c.method} ${PREFIX}${c.path}  (${c.raw})`),
      '以下请求没有对应后端路由，点击必然 404',
    ).toEqual([]);
  });

  it('关切状态流转必须走 /concerns/:id/status', () => {
    expect(calls.filter((c) => c.method === 'PATCH' && c.path === '/concerns/:param')).toEqual([]);
  });

  it('预读包重新生成在入队前校验 draft brief', () => {
    const src = readFileSync(ROUTER_FILE, 'utf8');
    const start = src.indexOf("fastify.post('/briefs/regenerate'");
    expect(start, '未找到 /briefs/regenerate 路由').toBeGreaterThan(-1);
    const rest = src.slice(start);
    const next = rest.indexOf('fastify.get(');
    const body = next > 0 ? rest.slice(0, next) : rest;
    expect(body, '入队前必须校验 draft brief').toContain('hasDraftBrief(');
    expect(body, '无 draft 时应返回明确错误码').toContain('NO_DRAFT_BRIEF');
    expect(body.indexOf('hasDraftBrief(')).toBeLessThan(body.indexOf('enqueueCeoRun('));
  });
});
