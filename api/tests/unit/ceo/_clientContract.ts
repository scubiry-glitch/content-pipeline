// CEO 全房间接口契约守卫 · 静态解析辅助
//
// 目的：把「前端点了必然 404」从上线后发现，变成提交前必红。
// 模板来自 api/tests/unit/ceo/boardroom-client-contract.test.ts（Boardroom 专项），
// 这里推广到 webapp/src/apps/ceo/** 全部请求点。
//
// 纪律：
// 1. 路由前缀不写死，从 api/src/modules/ceo/router.ts 的 register({ prefix }) + import 解析。
//    写死会把 brain/router.ts 当成 /api/v1/ceo 前缀，凭空造出假缺口。
// 2. 无法静态解析的 URL 一律记 unresolved 并让测试失败，不静默跳过。
// 3. 封装函数（callV1 / jsonFetch / request）在 WRAPPERS 登记，守卫改为校验它们的**调用点**；
//    登记项必须真实存在且被调用，登记腐烂会让测试失败。

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../../../..');
export const CEO_API_DIR = path.join(ROOT, 'api/src/modules/ceo');
export const CEO_WEB_DIR = path.join(ROOT, 'webapp/src/apps/ceo');

const ROUTE_RE = /\b(?:fastify|app|server|router)\.(get|post|patch|put|delete)\s*(?:<[^>]*>)?\(\s*'([^']+)'/g;
const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const;

function walk(dir: string, filter: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, filter));
    else if (filter.test(name)) out.push(p);
  }
  return out;
}

const rel = (p: string) => path.relative(ROOT, p);

// ---------- 后端：已注册路由 ----------

const FILE_CACHE = new Map<string, string>();
function readSrc(file: string): string {
  const hit = FILE_CACHE.get(file);
  if (hit !== undefined) return hit;
  const src = stripComments(readFileSync(file, 'utf8'));
  FILE_CACHE.set(file, src);
  return src;
}

/** 把 `./x.js` 这类 import 说明符解析成真实 .ts 文件。 */
function resolveSpecifier(fromFile: string, spec: string): string | null {
  const base = path.resolve(path.dirname(fromFile), spec.replace(/\.js$/, '.ts'));
  for (const p of [base, path.join(base, 'index.ts')]) {
    if (p.endsWith('.ts') && existsSync(p)) return p;
  }
  return path.extname(base) ? (existsSync(base + '.ts') ? base + '.ts' : null) : null;
}

interface FileSymbol {
  file: string;
  /** 目标文件里的原名称（`import { a as b }` 的 a） */
  imported: string;
}

/** 文件内可解析到另一个文件的标识符（import / re-export）。 */
function fileSymbols(src: string, fromFile: string): Map<string, FileSymbol> {
  const m = new Map<string, FileSymbol>();
  for (const x of src.matchAll(/import\s+([\s\S]*?)\s+from\s*'([^']+)'/g)) {
    const target = resolveSpecifier(fromFile, x[2]);
    if (!target) continue;
    const spec = x[1].trim();
    const named = /\{([\s\S]*?)\}/.exec(spec);
    if (named) {
      for (const part of named[1].split(',')) {
        const [orig, alias] = part.trim().split(/\s+as\s+/);
        if (orig) m.set((alias ?? orig).trim(), { file: target, imported: orig.trim() });
      }
    }
    const ns = /\*\s*as\s+([\w$]+)/.exec(spec);
    if (ns) m.set(ns[1], { file: target, imported: '*' });
    else if (!named) {
      const dflt = /^([A-Za-z_$][\w$]*)\b/.exec(spec);
      if (dflt) m.set(dflt[1], { file: target, imported: 'default' });
    }
  }
  for (const x of src.matchAll(/export\s*\{([\s\S]*?)\}\s*from\s*'([^']+)'/g)) {
    const target = resolveSpecifier(fromFile, x[2]);
    if (!target) continue;
    for (const part of x[1].split(',')) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      if (orig) m.set((alias ?? orig).trim(), { file: target, imported: orig.trim() });
    }
  }
  return m;
}

/** 全局导出定义索引：`export function createXxxRouter` → 文件。兜底解析未 import 的工厂。 */
let defIndex: Map<string, string> | null = null;
function definitionIndex(): Map<string, string> {
  if (defIndex) return defIndex;
  defIndex = new Map();
  for (const file of walk(path.join(ROOT, 'api/src'), /\.ts$/)) {
    const src = readSrc(file);
    for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) {
      if (!defIndex.has(m[1])) defIndex.set(m[1], file);
    }
    for (const m of src.matchAll(/export\s+const\s+([A-Za-z_$][\w$]*)\s*=/g)) {
      if (!defIndex.has(m[1])) defIndex.set(m[1], file);
    }
  }
  return defIndex;
}

/** 沿着 barrel 的 `export { x as y } from` 追到真正定义的文件。 */
function followDefinition(file: string, ident: string, depth = 0): string | null {
  if (depth > 5) return null;
  const src = readSrc(file);
  if (new RegExp(`export\\s+(?:async\\s+)?(?:function|const|class)\\s+${ident}\\b`).test(src)) return file;
  for (const m of src.matchAll(/export\s*\{([\s\S]*?)\}\s*from\s*'([^']+)'/g)) {
    for (const part of m[1].split(',')) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      if ((alias ?? orig).trim() !== ident) continue;
      const next = resolveSpecifier(file, m[2]);
      if (next) return followDefinition(next, orig.trim(), depth + 1);
    }
  }
  return null;
}

/** `name` / `name(...)` → 定义文件。 */
function resolveTarget(expr: string, symbols: Map<string, FileSymbol>): string | null {
  const e = expr.trim();
  const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(e);
  const ident = call ? call[1] : /^([A-Za-z_$][\w$]*)$/.exec(e)?.[1];
  if (!ident) return null;
  const sym = symbols.get(ident);
  const direct = sym?.file ?? definitionIndex().get(ident);
  if (!direct) return null;
  const imported = sym?.imported ?? ident;
  if (imported === '*' || imported === 'default') return direct;
  return followDefinition(direct, imported) ?? direct;
}

const REGISTER_RE = /(?:fastify|app|server|router|instance)\s*\.\s*register\s*\(\s*([^,()]+?(?:\([^)]*\))?)\s*(?:,\s*\{\s*prefix:\s*'([^']*)'\s*\}\s*)?\)/g;

/** 递归收集一个 fastify 插件文件里的路由（前缀随 register 叠加）。 */
function collectRoutes(file: string, prefix: string, routes: Set<string>, seen: Set<string>, depth = 0): void {
  const key = `${file}|${prefix}`;
  if (depth > 4 || seen.has(key)) return;
  seen.add(key);
  const src = readSrc(file);
  const symbols = fileSymbols(src, file);

  for (const m of src.matchAll(ROUTE_RE)) routes.add(`${m[1].toUpperCase()} ${prefix}${m[2]}`);

  // 本地 register(path, ...) helper（如 content-library/routes/views.ts）：
  // helper 内部 `app.get(path, ...)`，所以 `register('...')` 调用点就是 GET 路由。
  const localRegister = /(?:function\s+register\s*(?:<[^>]*>)?\s*\(|const\s+register\s*=\s*\()/.test(src) && /\bapp\s*\.\s*get\s*\(\s*path\b/.test(src);
  if (localRegister) {
    for (const m of src.matchAll(/\bregister\s*\(\s*'([^']+)'/g)) routes.add(`GET ${prefix}${m[1]}`);
  }

  // 子插件：前缀叠加
  for (const m of src.matchAll(REGISTER_RE)) {
    const target = resolveTarget(m[1], symbols);
    if (target) collectRoutes(target, prefix + (m[2] ?? ''), routes, seen, depth + 1);
  }
  // `registerXxx(fastify, deps)`：前缀不变
  for (const m of src.matchAll(/\b(register[A-Z][\w$]*)\s*\(/g)) {
    const target = resolveTarget(m[1], symbols);
    if (target && target !== file) collectRoutes(target, prefix, routes, seen, depth + 1);
  }
  // barrel: `export * from './x.js'`
  for (const m of src.matchAll(/export\s*\*\s*from\s*'([^']+)'/g)) {
    const target = resolveSpecifier(file, m[1]);
    if (target) collectRoutes(target, prefix, routes, seen, depth + 1);
  }
}

/** 全量已注册路由，形如 `GET /api/v1/ceo/tower/pulse`。从 server.ts 的真实挂载点递归解析。 */
export function loadRegisteredRoutes(): Set<string> {
  const routes = new Set<string>();
  collectRoutes(path.join(ROOT, 'api/src/server.ts'), '', routes, new Set());
  return routes;
}

// ---------- 路径归一化 ----------

/**
 * 把原始 URL 归一化成可比较的路由形状。
 * - `/x/${id}` → `/x/:param`
 * - `/x${qs}` → `/x`（`${` 前不是 `/`，说明是查询串拼接，截断）
 * - `/x?a=${id}` → `/x`
 * 非本仓库 API（不以 /api/v1/ 开头）返回 null。
 */
export function normalizePath(raw: string): string | null {
  if (!raw.includes('/api/v1/')) return null;
  return tidy(templateSkeleton(raw, new Map()));
}

function tidy(p: string): string {
  const q = p.indexOf('?');
  const noQuery = q >= 0 ? p.slice(0, q) : p;
  return noQuery.replace(/([^:])\/{2,}/g, '$1/').replace(/\/+$/, '') || '/';
}

export function matchesRoute(routes: Set<string>, method: string, normalized: string): boolean {
  const want = normalized.split('/').filter(Boolean);
  for (const r of routes) {
    const sp = r.indexOf(' ');
    if (r.slice(0, sp) !== method) continue;
    const have = r.slice(sp + 1).split('/').filter(Boolean);
    if (have.length !== want.length) continue;
    if (want.every((seg, k) => seg === have[k] || have[k].startsWith(':'))) return true;
  }
  return false;
}

// ---------- 词法辅助 ----------

/** 把注释替换成空格（保留换行，行号不变）。 */
function stripComments(src: string): string {
  const out = src.split('');
  let mode: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; out[i] = ' '; out[i + 1] = ' '; i++; continue; }
      if (c === '/' && n === '*') { mode = 'block'; out[i] = ' '; out[i + 1] = ' '; i++; continue; }
      if (c === "'") mode = 'sq';
      else if (c === '"') mode = 'dq';
      else if (c === '`') mode = 'tpl';
      continue;
    }
    if (mode === 'line') { if (c === '\n') mode = 'code'; else out[i] = ' '; continue; }
    if (mode === 'block') {
      if (c === '*' && n === '/') { out[i] = ' '; out[i + 1] = ' '; i++; mode = 'code'; continue; }
      if (c !== '\n') out[i] = ' ';
      continue;
    }
    if (c === '\\') { i++; continue; }
    if ((mode === 'sq' && c === "'") || (mode === 'dq' && c === '"') || (mode === 'tpl' && c === '`')) mode = 'code';
  }
  return out.join('');
}

/** 从 `(` 位置起配对取实参文本。 */
function argText(src: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      for (i++; i < src.length && src[i] !== quote; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return src.slice(openIdx + 1, i);
    }
  }
  throw new Error('unbalanced call expression');
}

/** 按顶层分隔符切分（忽略引号与括号内的）。 */
function splitTop(expr: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      for (i++; i < expr.length && expr[i] !== quote; i++) if (expr[i] === '\\') i++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && c === sep) { out.push(expr.slice(start, i)); start = i + 1; }
  }
  out.push(expr.slice(start));
  return out;
}

/** 顶层找字符位置；-1 表示没有。 */
function findTop(expr: string, ch: string): number {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      for (i++; i < expr.length && expr[i] !== quote; i++) if (expr[i] === '\\') i++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && c === ch) return i;
  }
  return -1;
}

/** 读出整个字符串字面量（含引号）；不是字面量返回 null。模板字面量按 `${}` 深度配对。 */
function readLiteral(expr: string): string | null {
  const e = expr.trim();
  const q = e[0];
  if (q !== "'" && q !== '"' && q !== '`') return null;
  let depth = 0;
  for (let i = 1; i < e.length; i++) {
    const c = e[i];
    if (c === '\\') { i++; continue; }
    if (q === '`') {
      if (c === '$' && e[i + 1] === '{') { depth++; i++; continue; }
      if (c === '}' && depth > 0) { depth--; continue; }
    }
    if (c !== q || depth > 0) continue;
    return e.slice(i + 1).trim() === '' ? e.slice(1, i) : null;
  }
  return null;
}

const lineOf = (src: string, idx: number) => src.slice(0, idx).split('\n').length;

// ---------- 表达式 → 路径骨架 ----------

/**
 * 模板字面量骨架：`/x/${id}` → `/x/:param`；`${ALIAS}` 换成别名值；
 * `${动态}` 前不是 `/` → 视为查询串拼接，截断。
 */
function templateSkeleton(tpl: string, aliases: Map<string, string>): string {
  let out = '';
  for (let i = 0; i < tpl.length; i++) {
    if (tpl[i] !== '$' || tpl[i + 1] !== '{') { out += tpl[i]; continue; }
    let depth = 1;
    let j = i + 2;
    while (j < tpl.length && depth > 0) {
      if (tpl[j] === '{') depth++;
      else if (tpl[j] === '}') depth--;
      j++;
    }
    const inner = tpl.slice(i + 2, j - 1).trim();
    // `${BASE_URL.replace(/\/$/, '')}` 这类「常量 + 链式调用」按常量名取前缀
    const constName = /^([A-Z][A-Z0-9_]*)\b/.exec(inner)?.[1];
    if (aliases.has(inner)) out += aliases.get(inner);
    else if (constName && aliases.has(constName)) out += aliases.get(constName);
    else if (out.endsWith('/')) out += ':param';
    else break;
    i = j - 1;
  }
  return out;
}

const DYNAMIC = '\u0000dyn';

/** 整段被一对括号包住？（`(a ? b : c)`） */
function isWrapped(p: string): boolean {
  if (!p.startsWith('(') || !p.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      for (i++; i < p.length && p[i] !== q; i++) if (p[i] === '\\') i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i === p.length - 1; }
  }
  return false;
}

/** 单段表达式的候选值：字面量/别名 → 若干个字符串；动态表达式 → DYNAMIC。 */
function segmentAlternatives(part: string, aliases: Map<string, string>): string[] {
  const lit = readLiteral(part);
  if (lit !== null) return [part.trim()[0] === '`' ? templateSkeleton(lit, aliases) : lit];
  if (aliases.has(part)) return [aliases.get(part)!];
  if (isWrapped(part)) {
    const inner = pathsOfExpr(part.slice(1, -1), aliases);
    if (inner.length > 0) return inner;
  }
  return [DYNAMIC];
}

/** 拼接表达式骨架，支持多路径：`'/x/' + id + (a ? '/y' : '/z')` → `['/x/:param/y', '/x/:param/z']`。 */
function concatSkeletons(expr: string, aliases: Map<string, string>): string[] {
  const parts = splitTop(expr, '+').map((p) => p.trim()).filter(Boolean);
  let acc: string[] = [''];
  for (const part of parts) {
    const alts = segmentAlternatives(part, aliases);
    acc = acc.flatMap((prefix) =>
      alts
        .map((alt) => {
          if (alt !== DYNAMIC) return prefix + alt;
          return prefix.endsWith('/') ? prefix + ':param' : prefix; // 动态段：非路径位置则截断
        })
        .filter(Boolean),
    );
  }
  return [...new Set(acc.filter(Boolean))];
}

/** 一个表达式可能有多条路径（三目、`??`、`||`）。 */
export function pathsOfExpr(expr: string, aliases: Map<string, string> = new Map()): string[] {
  const e = expr.trim();
  if (!e) return [];

  // `a ?? b`：两条分支都可能是真实 URL
  for (let i = 0; i < e.length; i++) {
    if (e[i] === "'" || e[i] === '"' || e[i] === '`') {
      const quote = e[i];
      for (i++; i < e.length && e[i] !== quote; i++) if (e[i] === '\\') i++;
      continue;
    }
    if (e[i] === '?' && e[i + 1] === '?') {
      return [...pathsOfExpr(e.slice(0, i), aliases), ...pathsOfExpr(e.slice(i + 2), aliases)];
    }
    if (e[i] === '(' || e[i] === '[' || e[i] === '{') {
      let depth = 0;
      for (; i < e.length; i++) {
        if (e[i] === '(' || e[i] === '[' || e[i] === '{') depth++;
        else if (e[i] === ')' || e[i] === ']' || e[i] === '}') { depth--; if (depth === 0) break; }
      }
    }
  }

  const q = findTop(e, '?');
  if (q > 0) {
    let depthQ = 1;
    let colon = -1;
    for (let i = q + 1; i < e.length; i++) {
      if (e[i] === "'" || e[i] === '"' || e[i] === '`') {
        const quote = e[i];
        for (i++; i < e.length && e[i] !== quote; i++) if (e[i] === '\\') i++;
        continue;
      }
      if (e[i] === '?') depthQ++;
      else if (e[i] === ':') { depthQ--; if (depthQ === 0) { colon = i; break; } }
    }
    if (colon > 0) {
      return [...pathsOfExpr(e.slice(q + 1, colon), aliases), ...pathsOfExpr(e.slice(colon + 1), aliases)];
    }
  }
  const orIdx = findTop(e, '|');
  if (orIdx > 0 && e[orIdx + 1] === '|') {
    return [...pathsOfExpr(e.slice(0, orIdx), aliases), ...pathsOfExpr(e.slice(orIdx + 2), aliases)];
  }
  return concatSkeletons(e, aliases);
}

/** 参数表达式 → 路径；裸标识符回溯同文件一次 `const name = ...`。 */
function pathsWithBacktrack(argExpr: string, src: string, aliases: Map<string, string>, atIndex: number, requireApi = true): string[] {
  const keep = (list: string[]) => (requireApi ? list.filter((p) => p.includes('/api/v1/')) : list);
  let paths = keep(pathsOfExpr(argExpr, aliases));
  if (paths.length > 0) return paths;
  const name = argExpr.trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return [];
  // 就近回溯：取调用点之前最近一次声明，避免同名局部变量串号
  const marker = `const ${name} =`;
  const at = src.lastIndexOf(marker, atIndex);
  if (at < 0) return [];
  const tail = src.slice(at + marker.length);
  const end = tail.indexOf(';');
  if (end < 0) return [];
  paths = keep(pathsOfExpr(tail.slice(0, end), aliases));
  return paths;
}

// ---------- 封装函数登记 ----------

export interface WrapperSpec {
  file: string;
  fn: string;
  base: string;
  /** 路径参数的下标（0 基） */
  pathArg: number;
  /** 方法参数下标；不给则从调用文本里找 `method: 'X'` */
  methodArg?: number;
  defaultMethod?: string;
}

/**
 * 三个真实封装函数。登记即声明「它们的路径来源」，守卫改为校验调用点。
 * 每条登记会被断言：函数确实存在、且至少有一个调用点命中路由。
 */
export const WRAPPERS: WrapperSpec[] = [
  { file: 'webapp/src/apps/ceo/planning/planningApi.ts', fn: 'callV1', base: '/api/v1', pathArg: 1, methodArg: 0 },
  { file: 'webapp/src/apps/ceo/_apiAdapters.ts', fn: 'jsonFetch', base: '/api/v1/ceo', pathArg: 0 },
  { file: 'webapp/src/apps/ceo/rooms/Compass/SayDoAudit.tsx', fn: 'request', base: '/api/v1/ceo/compass/', pathArg: 0, defaultMethod: 'GET' },
  { file: 'webapp/src/apps/ceo/rooms/Compass/ProjectAtlas/EvidencePanels.tsx', fn: 'useAtlasResource', base: '/api/v1/ceo/compass/atlas/', pathArg: 0, defaultMethod: 'GET' },
];

/** 拼 base 与相对路径，避免 `//` 与 `/api/v1ceo/`。 */
const joinUrl = (base: string, p: string) => `${base.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;

/** 全局别名：BASE_URL 的默认值来自 webapp/src/api/client.ts。 */
function globalAliases(): Map<string, string> {
  const m = new Map<string, string>();
  try {
    const src = readFileSync(path.join(ROOT, 'webapp/src/api/client.ts'), 'utf8');
    const hit = /export\s+const\s+BASE_URL\s*=[\s\S]*?\|\|\s*'([^']+)'/.exec(src);
    if (hit) m.set('BASE_URL', hit[1]);
  } catch {
    /* client.ts 缺失时不登记别名，相关调用点会如实报 unresolved */
  }
  return m;
}

function fileAliases(src: string, base: Map<string, string>): Map<string, string> {
  const m = new Map(base);
  for (const x of src.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*'(\/api\/[^']*)'/g)) m.set(x[1], x[2]);
  return m;
}

/** 跳过字符串/模板字面量，返回结束引号的下标。 */
function skipLiteral(src: string, i: number): number {
  const q = src[i];
  if (q !== "'" && q !== '"' && q !== '`') return i;
  for (i++; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (src[i] === q) return i;
  }
  return i;
}

/** 跳过本行的函数定义处：`function fn(` / `const fn = (`。 */
function isDefinitionSite(src: string, idx: number): boolean {
  return /\b(?:function|const|let|var)\s*$/.test(src.slice(Math.max(0, idx - 40), idx));
}

// ---------- 扫描 ----------

export interface ClientCall {
  file: string;
  line: number;
  method: string;
  raw: string;
  normalized: string;
}

export interface ContractScan {
  routeCount: number;
  calls: ClientCall[];
  unresolved: string[];
  violations: string[];
  wrapperHits: Record<string, number>;
}

function methodFrom(text: string, fallback: string, methodArg?: number): string {
  if (methodArg !== undefined) {
    const args = splitTop(text, ',').map((a) => a.trim());
    const lit = readLiteral(args[methodArg] ?? '');
    if (lit && (METHODS as readonly string[]).includes(lit.toUpperCase())) return lit.toUpperCase();
  }
  const hint = /method:\s*['"]([A-Za-z]+)['"]|\b(?:write|callV1|send)\(\s*['"]([A-Za-z]+)['"]/.exec(text);
  const found = (hint?.[1] ?? hint?.[2] ?? '').toUpperCase();
  return (METHODS as readonly string[]).includes(found) ? found : fallback;
}

export function scanCeoClient(): ContractScan {
  const routes = loadRegisteredRoutes();
  const base = globalAliases();
  const calls: ClientCall[] = [];
  const unresolved: string[] = [];
  const violations: string[] = [];
  const wrapperHits: Record<string, number> = {};

  const record = (file: string, line: number, method: string, raw: string, normalized: string) => {
    if (!matchesRoute(routes, method, normalized)) violations.push(`${file}:${line}  ${method} ${normalized}`);
    calls.push({ file, line, method, raw, normalized });
  };

  for (const abs of walk(CEO_WEB_DIR, /\.(ts|tsx)$/)) {
    const file = rel(abs);
    const src = stripComments(readFileSync(abs, 'utf8'));
    const aliases = fileAliases(src, base);
    const spec = WRAPPERS.find((w) => w.file === file);

    // 1) 直接 fetch
    //    封装函数文件（WRAPPERS）由下面的调用点规则覆盖，它的 fetch 只是转发，不单独校验。
    for (const m of src.matchAll(/\bfetch\s*\(/g)) {
      const idx = m.index!;
      if (spec) continue;
      const args = argText(src, idx + m[0].length - 1);
      const arg0 = splitTop(args, ',')[0];
      const line = lineOf(src, idx);
      const method = methodFrom(args, 'GET');

      const paths = pathsWithBacktrack(arg0, src, aliases, idx);
      if (paths.length === 0) {
        unresolved.push(`${file}:${line}  ${arg0.trim().split('\n')[0].slice(0, 70)}`);
        continue;
      }
      for (const p of paths) record(file, line, method, arg0.trim(), tidy(p));
    }

    // 2) EventSource
    for (const m of src.matchAll(/\bnew\s+EventSource\s*\(/g)) {
      const args = argText(src, m.index! + m[0].length - 1);
      const arg0 = splitTop(args, ',')[0];
      const line = lineOf(src, m.index!);
      const paths = pathsOfExpr(arg0, aliases).filter((p) => p.includes('/api/v1/'));
      if (paths.length === 0) { unresolved.push(`${file}:${line}  EventSource ${arg0.trim().slice(0, 60)}`); continue; }
      for (const p of paths) record(file, line, 'GET', arg0.trim(), tidy(p));
    }

    // 3) JSX endpoint 属性
    for (const m of src.matchAll(/\bendpoint\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*`([^`]+)`\s*\})/g)) {
      const raw = m[1] ?? m[2] ?? m[3];
      const line = lineOf(src, m.index!);
      const paths = pathsOfExpr('`' + raw + '`', aliases).filter((p) => p.includes('/api/v1/'));
      if (paths.length === 0) { unresolved.push(`${file}:${line}  endpoint=${raw.slice(0, 60)}`); continue; }
      for (const p of paths) record(file, line, 'POST', raw, tidy(p));
    }

    // 4) 封装函数的调用点
    if (spec) {
      const callRe = new RegExp(`\\b${spec.fn}\\s*(?:<[^()]*>)?\\s*\\(`, 'g');
      for (const m of src.matchAll(callRe)) {
        if (isDefinitionSite(src, m.index!)) continue;
        const args = argText(src, m.index! + m[0].length - 1);
        const parts = splitTop(args, ',');
        const argPath = parts[spec.pathArg];
        if (argPath === undefined) continue;
        const line = lineOf(src, m.index!);
        const method = methodFrom(args, spec.defaultMethod ?? 'GET', spec.methodArg);
        const paths = pathsWithBacktrack(argPath, src, aliases, m.index!, false);
        if (paths.length === 0) {
          unresolved.push(`${file}:${line}  ${spec.fn}(${argPath.trim().slice(0, 60)})`);
          continue;
        }
        for (const p of paths) {
          const normalized = tidy(joinUrl(spec.base, p));
          wrapperHits[spec.fn] = (wrapperHits[spec.fn] ?? 0) + 1;
          record(file, line, method, `${spec.fn}(${argPath.trim()})`, normalized);
        }
      }
    }
  }

  return { routeCount: routes.size, calls, unresolved, violations, wrapperHits };
}