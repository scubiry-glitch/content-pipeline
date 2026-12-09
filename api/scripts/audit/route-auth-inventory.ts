#!/usr/bin/env tsx
// ADR-007 G1.1 · 路由认证盘点（只读）
//
// 用法：cd api && npx tsx scripts/audit/route-auth-inventory.ts [--json <path>]
// 输出：03-architecture/route-auth-inventory.md
//
// 方法：静态解析。从 server.ts 出发，沿 `register(X, { prefix })` 建插件树；
// 每个路由文件的 `addHook('preHandler', …)` 作为该插件（及子插件）的钩子；
// 每条 `.get/.post/…('path', { preHandler }, handler)` 单独看选项。
// 判定：
//   authenticated  路由选项 preHandler 是 authenticate/requireSuperAdmin/… ，
//                  或插件/祖先有同名钩子，
//                  或路由带参数且插件有「该参数存在时才 authenticate」的条件钩子
//   optional       preHandler 是 optionalAuth（匿名可访问）
//   none           以上都没有
// 局限：只认源码里的字面量路径；用变量拼出来的路径、运行时动态注册的路由不会出现。
//       前端调用判定是字符串搜索，模板拼接的调用只要静态前缀够长也能命中。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(here, '../..');
const repoRoot = path.resolve(apiRoot, '..');
const ENTRY = path.join(apiRoot, 'src/server.ts');

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
type Status = 'authenticated' | 'optional' | 'none';
interface Route {
  file: string;
  method: Method;
  path: string;
  full: string;
  status: Status;
  why: string;
  webapp: string[];
  apiInternal: string[];
}
interface Plugin {
  file: string;
  prefix: string;
  hooks: { expr: string; kind: 'auth' | 'conditional' | 'other'; params: string[] }[];
  routes: Route[];
  children: Plugin[];
  parent?: Plugin;
}

// ---------- 工具 ----------
const read = (p: string) => fs.readFileSync(p, 'utf8');
function stripComments(s: string): string {
  // 逐字符扫描，正确处理字符串/模板字面量里的 // 与 /*（如 `'*/*'`、`// /api/auth/*`）
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      const e = s.indexOf('*/', i + 2);
      i = e < 0 ? s.length : e + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < s.length && s[j] !== c) {
        if (s[j] === '\\') j++;
        j++;
      }
      out += s.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
function matchClose(s: string, open: number, openCh: string, closeCh: string): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === openCh) depth++;
    else if (c === closeCh && --depth === 0) return i;
  }
  return -1;
}
/** `import { a, b as c } from './x.js'` → 局部名 → 解析后的文件 */
function importMap(src: string, fromFile: string): Map<string, string> {
  const m = new Map<string, string>();
  const re = /import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s+from\s+['"](\.[^'"]+)['"]/g;
  for (const mm of src.matchAll(re)) {
    const target = path.resolve(path.dirname(fromFile), mm[2].replace(/\.js$/, '.ts'));
    for (const part of mm[1].split(',')) {
      const name = part.trim().replace(/^type\s+/, '');
      if (!name) continue;
      const [orig, as = orig] = name.split(/\s+as\s+/).map((x) => x.trim());
      m.set(as, followReExport(orig, target));
    }
  }
  for (const mm of src.matchAll(/import\s+([\w$]+)\s+from\s+['"](\.[^'"]+)['"]/g)) {
    m.set(mm[1], path.resolve(path.dirname(fromFile), mm[2].replace(/\.js$/, '.ts')));
  }
  return m;
}
/** index.ts 的 `export { X } from './router.js'`：把 X 解析到真正的文件 */
function followReExport(name: string, file: string, depth = 0): string {
  if (depth > 3 || !file.endsWith('index.ts') || !fs.existsSync(file)) return file;
  const src = stripComments(read(file));
  for (const mm of src.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    for (const part of mm[1].split(',')) {
      const [orig, as = orig] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).map((x) => x.trim());
      if (orig === name) return followReExport(orig, path.resolve(path.dirname(file), mm[2].replace(/\.js$/, '.ts')), depth + 1);
      void as;
    }
  }
  return file;
}
const AUTH_FN = /\b(authenticate|requireSuperAdmin|requireAdmin|requireAdminOrKey|apiKeyAuth|verifyApiKey)\b/;

// ---------- 插件内钩子 ----------
function pluginHooks(src: string): Plugin['hooks'] {
  const hooks: Plugin['hooks'] = [];
  const re = /\.addHook\(\s*['"]preHandler['"]\s*,\s*/g;
  for (const m of src.matchAll(re)) {
    let i = m.index! + m[0].length;
    while (/\s/.test(src[i])) i++;
    if (src[i] === 'a' && src.startsWith('async', i)) {
      const brace = src.indexOf('{', src.indexOf('=>', i));
      const end = matchClose(src, brace, '{', '}');
      const body = src.slice(brace, end);
      const params = [...body.matchAll(/params\.([A-Za-z_$][\w$]*)/g)].map((x) => x[1]);
      const kind = /\b(authenticate|requireSuperAdmin)\s*\(/.test(body)
        ? (params.length ? 'conditional' : 'auth') : 'other';
      hooks.push({ expr: body.slice(0, 80).replace(/\s+/g, ' '), kind, params: [...new Set(params)] });
    } else {
      const end = src.indexOf(',', i) === -1 ? src.length : src.indexOf(',', i);
      const semi = src.indexOf(')', i);
      const expr = src.slice(i, Math.min(end, semi)).trim();
      hooks.push({ expr, kind: AUTH_FN.test(expr) ? 'auth' : 'other', params: [] });
    }
  }
  return hooks;
}

// ---------- 路由 ----------
const METHOD_RE = /\.(get|post|put|patch|delete|head|options)\(\s*(['"`])([^'"`]+)\2/g;
const ROUTE_RE = /\.route\(\s*\{/g;

function routeOptions(src: string, afterPath: number): string | null {
  let i = afterPath;
  while (/\s/.test(src[i])) i++;
  if (src[i] !== ',') return null;
  i++;
  while (/\s/.test(src[i])) i++;
  if (src[i] !== '{') return null;
  const end = matchClose(src, i, '{', '}');
  return src.slice(i, end + 1);
}

function collectRoutes(file: string): Omit<Route, 'status' | 'why' | 'webapp' | 'apiInternal' | 'full'>[] {
  const raw = read(file);
  const src = stripComments(raw);
  const out: Omit<Route, 'status' | 'why' | 'webapp' | 'apiInternal' | 'full'>[] = [];
  for (const m of src.matchAll(METHOD_RE)) {
    const p = m.index! + m[0].length;
    out.push({ file, method: m[1].toUpperCase() as Method, path: m[3], _opts: routeOptions(src, p) });
  }
  for (const m of src.matchAll(ROUTE_RE)) {
    const open = m.index! + m[0].length - 1;
    const end = matchClose(src, open, '{', '}');
    const obj = src.slice(open, end + 1);
    const url = obj.match(/\burl:\s*(['"`])([^'"`]+)\1/)?.[2];
    const method = obj.match(/\bmethod:\s*(['"`])([A-Z]+)\1/)?.[2] as Method | undefined;
    if (url && method) out.push({ file, method, path: url, _opts: obj });
  }
  return out as any;
}
type RawRoute = Omit<Route, 'status' | 'why' | 'webapp' | 'apiInternal' | 'full'> & { _opts: string | null };

function classify(r: RawRoute, plugin: Plugin): { status: Status; why: string } {
  const chain: Plugin[] = [];
  for (let p: Plugin | undefined = plugin; p; p = p.parent) chain.unshift(p);
  if (r._opts) {
    const ph = r._opts.match(/\bpreHandler\s*:\s*([^\n]{0,120})/)?.[1] ?? '';
    if (/\boptionalAuth\b/.test(ph)) return { status: 'optional', why: '路由 preHandler: optionalAuth' };
    if (AUTH_FN.test(ph)) return { status: 'authenticated', why: `路由 preHandler: ${ph.split(',')[0].trim().slice(0, 40)}` };
    if (/\bpreHandler\s*:/.test(r._opts) && !AUTH_FN.test(ph)) {
      // 自定义 preHandler：若其函数体里调用 authenticate，也算
      const fnName = ph.match(/^\s*([\w$.]+)/)?.[1];
      if (fnName && !/=>/.test(ph)) {
        const src = stripComments(read(r.file));
        const def = src.match(new RegExp(`(function\\s+${fnName.replace(/\./g, '\\.')}\\s*\\(|(?:const|let)\\s+${fnName.replace(/\./g, '\\.')}\\s*=)`));
        if (def) {
          const brace = src.indexOf('{', def.index!);
          const body = src.slice(brace, matchClose(src, brace, '{', '}'));
          if (/\b(authenticate|requireSuperAdmin)\s*\(/.test(body)) return { status: 'authenticated', why: `自定义 preHandler ${fnName} 内调用 authenticate` };
        }
      }
    }
  }
  for (const p of chain) {
    if (p.hooks.some((h) => h.kind === 'auth')) return { status: 'authenticated', why: `插件钩子 ${path.relative(apiRoot, p.file)}: addHook preHandler` };
  }
  const params = [...r.path.matchAll(/:([A-Za-z_]\w*)/g)].map((x) => x[1]);
  for (const p of chain) {
    const h = p.hooks.find((h) => h.kind === 'conditional' && h.params.some((n) => params.includes(n)));
    if (h) return { status: 'authenticated', why: `条件钩子 ${path.relative(apiRoot, p.file)}（参数 ${h.params.filter((n) => params.includes(n)).join('/')} 存在时 authenticate）` };
  }
  return { status: 'none', why: chain.some((p) => p.hooks.length) ? '插件只有与参数无关/非认证的钩子' : '无任何认证钩子' };
}

// ---------- 插件树 ----------
function resolveFile(expr: string, imps: Map<string, string>): string | null {
  // `x` / `a.b` / `createRouter(engine)` → 取函数名
  const name = expr.match(/^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)/)?.[1];
  if (!name || !imps.has(name)) return null;
  return imps.get(name)!;
}

function buildPlugin(file: string, prefix: string, parent?: Plugin, seen = new Set<string>()): Plugin {
  const key = `${file}::${prefix}`;
  const plugin: Plugin = { file, prefix, hooks: pluginHooks(stripComments(read(file))), routes: [], children: [], parent };
  if (seen.has(key)) return plugin;
  seen.add(key);
  const src = stripComments(read(file));
  const imps = importMap(read(file), file);
  const re = /\.register\(\s*/g;
  for (const m of src.matchAll(re)) {
    const open = src.indexOf('(', m.index!);
    const end = matchClose(src, open, '(', ')');
    if (end < 0) continue;
    const call = src.slice(open + 1, end);
    const prefixM = call.match(/prefix:\s*(['"`])([^'"`]*)\1/);
    const subPrefix = prefix + (prefixM?.[2] ?? '');
    // 父级闭包：async (instance) => { instance.register(a); instance.register(b) }
    const candidates = (isBundle(call) ? bundleChildren(call) : [call])
      .map((e) => resolveFile(e, imps)).filter((x): x is string => !!x);
    for (const f of candidates) plugin.children.push(buildPlugin(f, subPrefix, plugin, seen));
  }
  // `registerReviewRoutes(fastify, …)` 这类直接调用（不是 fastify.register）
  for (const m of src.matchAll(/\b(register[A-Z][\w$]*)\(\s*fastify\b/g)) {
    const f = resolveFile(m[1], imps);
    if (f) plugin.children.push(buildPlugin(f, prefix, plugin, seen));
  }
  return plugin;
}

/** register 的第一个实参是不是 `instance.register(a); instance.register(b)` 这样的打包函数 */
function isBundle(call: string): boolean {
  return /^\s*(?:async\s+)?(?:function\s*[\w$]*\s*)?\(\s*instance\s*(?::\s*[\w.]+\s*)?\)\s*(?:=>|\{)/.test(call);
}
function bundleChildren(call: string): string[] {
  return [...call.matchAll(/instance\.register\(\s*([A-Za-z_$][\w$.]*)/g)].map((x) => x[1]);
}
function walk(p: Plugin, fn: (p: Plugin) => void) { fn(p); p.children.forEach((c) => walk(c, fn)); }

// ---------- 引用搜索 ----------
function loadDir(dir: string, exts: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const rec = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) rec(full);
      else if (exts.some((x) => e.name.endsWith(x))) out.set(full, read(full));
    }
  };
  rec(dir);
  return out;
}

// ---------- 主流程 ----------
const server = read(ENTRY);
const entryHooks = pluginHooks(stripComments(server));
const root: Plugin = { file: ENTRY, prefix: '', hooks: entryHooks, routes: [], children: [] };
const imps = importMap(server, ENTRY);
const registerRe = /fastify\.register\(\s*/g;
const ssrc = stripComments(server);
for (const m of ssrc.matchAll(registerRe)) {
  const open = ssrc.indexOf('(', m.index!);
  const end = matchClose(ssrc, open, '(', ')');
  const call = ssrc.slice(open + 1, end);
  const prefix = call.match(/prefix:\s*(['"`])([^'"`]*)\1/)?.[2] ?? '';
  for (const e of isBundle(call) ? bundleChildren(call) : [call]) {
    const f = resolveFile(e, imps);
    if (f && fs.existsSync(f)) root.children.push(buildPlugin(f, prefix, root));
    else if (!f && !/^(cors|multipart|cookie)\b/.test(e.trim())) console.error(`[warn] 无法解析 register(${e.trim().slice(0, 40)})`);
  }
}
// 直接写在 server.ts 的路由（/health 等）
for (const r of collectRoutes(ENTRY) as RawRoute[]) {
  root.routes.push({ ...r, full: r.path, status: 'none', why: 'server.ts 直挂', webapp: [], apiInternal: [] });
}
walk(root, (p) => {
  if (p !== root) for (const r of collectRoutes(p.file) as RawRoute[]) {
    const { status, why } = classify(r, p);
    p.routes.push({ file: r.file, method: r.method, path: r.path, full: (p.prefix + r.path) || '/', status, why, webapp: [], apiInternal: [] });
  }
});

const webappFiles = loadDir(path.join(repoRoot, 'webapp/src'), ['.ts', '.tsx', '.js']);
const apiFiles = loadDir(path.join(apiRoot, 'src'), ['.ts']);
const all: Route[] = [];
walk(root, (p) => all.push(...p.routes));

function refs(route: Route, files: Map<string, string>): string[] {
  const staticPrefix = route.full.split('/:')[0];
  const needle = staticPrefix.length >= 10 ? staticPrefix : route.full;
  const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/$/, '') + '(/|[\'"`?\\s)]|$)');
  const hits: string[] = [];
  for (const [f, s] of files) {
    if (path.resolve(f) === path.resolve(route.file)) continue;
    if (re.test(s)) hits.push(path.relative(repoRoot, f));
  }
  return hits;
}
for (const r of all) { r.webapp = refs(r, webappFiles); r.apiInternal = refs(r, apiFiles); }

// 未挂载的路由文件：源码里有路由声明，但不在插件树里
const mounted = new Set<string>();
walk(root, (p) => mounted.add(path.resolve(p.file)));
const unmounted: { file: string; routes: number }[] = [];
for (const [f] of apiFiles) {
  if (!/\.(get|post|put|patch|delete)\(\s*['"`]\//.test(stripComments(apiFiles.get(f)!))) continue;
  if (mounted.has(path.resolve(f))) continue;
  if (/\.(test|spec)\.ts$|standalone\.ts$|workerDiagnostics\.ts$/.test(f)) continue;
  unmounted.push({ file: path.relative(apiRoot, f), routes: (collectRoutes(f) as RawRoute[]).length });
}

// ---------- 输出 ----------
const jsonIdx = process.argv.indexOf('--json');
if (jsonIdx > -1) {
  fs.mkdirSync(path.dirname(process.argv[jsonIdx + 1]), { recursive: true });
  fs.writeFileSync(process.argv[jsonIdx + 1], JSON.stringify(all.map(({ webapp: w, apiInternal: a, ...r }) => ({ ...r, webapp: w.length, apiInternal: a })), null, 2));
}

const rel = (f: string) => path.relative(apiRoot, f).replace(/^src\//, '');
const byFile = new Map<string, Route[]>();
for (const r of all) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
const count = (rs: Route[], s: Status) => rs.filter((r) => r.status === s).length;

let md = `# 路由认证盘点\n\n`;
md += `> ADR-007 G1.1 · 生成于 ${new Date().toISOString().slice(0, 10)} · 基准 \`main @ ${process.env.BASE_SHA ?? '(见 git log)'}\`\n`;
md += `> 生成脚本：\`cd api && npx tsx scripts/audit/route-auth-inventory.ts\`（只读、静态解析；局限见脚本头注释）\n`;
md += `> 用途：租户隔离线 T1 的输入。G1.2 已处理：除登记在 \`tests/unit/contracts/route-auth.test.ts\` PUBLIC_ROUTES 里的公开路由外全部需要登录；重跑本脚本后 none 应等于登记表条数（按挂载前缀计）。\n\n`;
md += `## 总览\n\n| 状态 | 条数 |\n|---|---|\n`;
for (const s of ['authenticated', 'optional', 'none'] as Status[]) md += `| ${s} | ${count(all, s)} |\n`;
md += `| 合计 | ${all.length} |\n\n`;
md += `"none" 里前端在用的，优先级最高（用户正在访问、却没有任何凭证校验）；"none" 且无人引用的，交给 G2.2 随组决定下线。\n\n`;

md += `## 按文件\n\n| 文件 | 挂载前缀 | 路由 | 已认证 | 可选认证 | 无认证 | 无认证且前端在用 |\n|---|---|---|---|---|---|---|\n`;
const rows = [...byFile.entries()].sort((a, b) => count(b[1], 'none') - count(a[1], 'none'));
for (const [f, rs] of rows) {
  const prefixes = [...new Set(rs.map((r) => r.full.slice(0, r.full.length - r.path.length)))].join('<br>');
  const hot = rs.filter((r) => r.status === 'none' && r.webapp.length).length;
  md += `| \`${rel(f)}\` | \`${prefixes || '/'}\` | ${rs.length} | ${count(rs, 'authenticated')} | ${count(rs, 'optional')} | **${count(rs, 'none')}** | ${hot || ''} |\n`;
}

md += `\n## 无认证路由清单（${count(all, 'none')} 条）\n\n`;
md += `建议列的预设：**加认证** = 前端在用或有写操作；**随组决定** = v1 遗留、前端不在用；**保持公开** = 需要你给理由。\n\n`;
md += `| # | 方法 | 路径 | 文件 | webapp 引用 | api 内部引用 | 建议 |\n|---|---|---|---|---|---|---|\n`;
let i = 0;
for (const r of all.filter((x) => x.status === 'none').sort((a, b) => a.full.localeCompare(b.full))) {
  i++;
  const write = r.method !== 'GET' && r.method !== 'HEAD';
  const suggest = r.webapp.length ? '**加认证**' : write ? '加认证（写操作）' : '随组决定';
  md += `| ${i} | ${r.method} | \`${r.full}\` | \`${rel(r.file)}\` | ${r.webapp.length || ''} | ${r.apiInternal.length || ''} | ${suggest} |\n`;
}

md += `\n## 未挂载的路由文件（${unmounted.length} 个）\n\n源码里有路由声明，但 server.ts 的插件树到不了。要么已经死掉（交 G2.1），要么用了本脚本不认的挂载方式（请人工核对）。\n\n| 文件 | 路由声明数 | webapp 是否引用其路径 |\n|---|---|---|\n`;
for (const u of unmounted) {
  const paths = (collectRoutes(path.join(apiRoot, u.file)) as RawRoute[]).map((r) => r.path);
  const anyRef = paths.some((pp) => [...webappFiles.values()].some((src) => src.includes(pp.split('/:')[0]) && pp.split('/:')[0].length > 8));
  md += `| \`${u.file.replace(/^src\//, '')}\` | ${u.routes} | ${anyRef ? '是' : ''} |\n`;
}

md += `\n## 可选认证路由（${count(all, 'optional')} 条，匿名可访问，登录后有个性化）\n\n| 方法 | 路径 | 文件 | webapp 引用 |\n|---|---|---|---|\n`;
for (const r of all.filter((x) => x.status === 'optional')) md += `| ${r.method} | \`${r.full}\` | \`${rel(r.file)}\` | ${r.webapp.length || ''} |\n`;

md += `\n## 条件钩子覆盖的路由（${all.filter((r) => r.why.startsWith('条件钩子')).length} 条）\n\n这些路由只在路径带参数时才认证（如 \`/x/:id\`），同文件的 \`/x\` 列表接口若不在上表就是真的无认证。核对时请留意。\n\n| 方法 | 路径 | 文件 | 依据 |\n|---|---|---|---|\n`;
for (const r of all.filter((x) => x.why.startsWith('条件钩子'))) md += `| ${r.method} | \`${r.full}\` | \`${rel(r.file)}\` | ${r.why} |\n`;

const out = path.join(repoRoot, '03-architecture/route-auth-inventory.md');
fs.writeFileSync(out, md);
console.log(`路由 ${all.length} 条：authenticated ${count(all, 'authenticated')} · optional ${count(all, 'optional')} · none ${count(all, 'none')}（其中前端在用 ${all.filter((r) => r.status === 'none' && r.webapp.length).length}）`);
console.log(`→ ${path.relative(repoRoot, out)}`);
