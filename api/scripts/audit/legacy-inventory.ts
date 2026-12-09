/**
 * ADR-007 G2.1 · v1–v7 遗留清单与引用图（只读、静态解析）
 *
 * 用法：cd api && npx tsx scripts/audit/legacy-inventory.ts
 * 输出：03-architecture/legacy-inventory.md
 *
 * 做什么：
 *   1. src/routes/**、src/services/**、src/agents/** 每个文件：路由条数与挂载前缀、引用的 service、
 *      引用的数据库表、近 90 天提交数、被谁 import（modules = v2 在用；routes = 旧壳；无人 = 疑似死代码）。
 *   2. webapp/src/pages/**、prototype/** 每个页面：App.tsx 路由、调用了哪些路由文件。
 *   3. 按功能组汇总，给出建议（冻结 / 下线 / 并入）。建议只是建议，决定在 G2.2。
 *
 * 局限：正则解析，不看类型；条件挂载、运行期拼接的路径看不到；"前端在用"按路径字面前缀匹配，偏乐观。
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, resolve, dirname, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const REPO_ROOT = resolve(API_ROOT, '..');
const SRC = join(API_ROOT, 'src');
const WEB = join(REPO_ROOT, 'webapp/src');

const METHODS = 'get|post|put|patch|delete|route';
const ROUTE_RE = new RegExp(`fastify\\.(?:${METHODS})\\(\\s*(['"\`])([^'"\`]+)\\1`, 'g');

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  if (!statSync(dir, isDir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, exts, out);
    else if (exts.includes(extname(p))) out.push(p);
  }
  return out;
}
function isDir(p: string) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}
/** 逐字符去注释（保留字符串里的 // 和 /*） */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++;
      while (i < n && src[i] !== q) { if (src[i] === '\\') { out += src[i]; i++; } out += src[i]; i++; }
      out += q; i++; continue;
    }
    out += c; i++;
  }
  return out;
}
const rel = (p: string) => relative(SRC, p).split('\\').join('/');
const read = (p: string) => stripComments(readFileSync(p, 'utf8'));

// ---------- 收集文件 ----------
const routeFiles = walk(join(SRC, 'routes'), ['.ts']).filter((f) => !/\.test\.ts$/.test(f));
const serviceFiles = walk(join(SRC, 'services'), ['.ts']).filter((f) => !/\.test\.ts$/.test(f));
const agentFiles = walk(join(SRC, 'agents'), ['.ts']);
const moduleFiles = walk(join(SRC, 'modules'), ['.ts']).filter((f) => !/\.test\.ts$/.test(f));
const kernelFiles = walk(join(SRC, 'kernel'), ['.ts']);
const serverFile = join(SRC, 'server.ts');
const allApiTs = [...routeFiles, ...serviceFiles, ...agentFiles, ...moduleFiles, ...kernelFiles, serverFile,
  ...walk(SRC, ['.ts']).filter((f) => /\/(middleware|lib|db|config)\//.test(f))];
const apiText = new Map(allApiTs.map((f) => [f, read(f)]));

// ---------- import 图 ----------
const IMPORT_RE = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g; // 静态 + 动态 import()
function resolveImport(fromFile: string, spec: string): string | null {
  const base = resolve(dirname(fromFile), spec).replace(/\.js$/, '');
  for (const cand of [base + '.ts', base + '/index.ts', base.replace(/\/index$/, '') + '/index.ts']) {
    if (allApiTs.includes(cand)) return cand;
  }
  return null;
}
const importers = new Map<string, Set<string>>(); // 被引文件 → 引用者
for (const [file, text] of apiText) {
  for (const m of text.matchAll(IMPORT_RE)) {
    const target = resolveImport(file, m[1]);
    if (!target) continue;
    if (!importers.has(target)) importers.set(target, new Set());
    importers.get(target)!.add(file);
  }
}
function importersOf(file: string): { modules: string[]; routes: string[]; other: string[] } {
  const set = importers.get(file) ?? new Set<string>();
  const r = { modules: [] as string[], routes: [] as string[], other: [] as string[] };
  for (const f of set) {
    if (f.includes('/modules/')) r.modules.push(rel(f));
    else if (f.includes('/routes/') || f === serverFile) r.routes.push(rel(f));
    else r.other.push(rel(f));
  }
  return r;
}

// ---------- 路由解析 ----------
interface RouteInfo { file: string; method: string; path: string; }
const routes: RouteInfo[] = [];
const exportsOf = new Map<string, string>(); // 导出名 → 文件
for (const file of routeFiles) {
  const text = apiText.get(file)!;
  for (const m of text.matchAll(ROUTE_RE)) routes.push({ file: rel(file), method: m[1] === 'route' ? 'ANY' : m[1].toUpperCase(), path: m[2] });
  for (const m of text.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+([A-Za-z0-9_]+)/g)) exportsOf.set(m[1], rel(file));
  if (/export\s+default\s+/.test(text)) exportsOf.set(`default:${rel(file)}`, rel(file));
}
const serverText = apiText.get(serverFile)!;
// 挂载前缀（server.ts 直接 register 的）：import 别名 → 目标文件 → register(alias, { prefix })
const aliasToFile = new Map<string, string>();
for (const m of serverText.matchAll(/import\s+(?:\{\s*)?([A-Za-z0-9_]+)(?:\s*\})?\s+from\s+['"`](\.\/routes\/[^'"`]+)['"`]/g)) {
  const target = resolveImport(serverFile, m[2]);
  if (target) aliasToFile.set(m[1], rel(target));
}
const prefixByFile = new Map<string, string>();
for (const m of serverText.matchAll(/register\(\s*([A-Za-z0-9_]+)\s*(?:,[^)]*?prefix:\s*(['"])([^'"]+)\2)?/g)) {
  const file = aliasToFile.get(m[1]);
  if (file) prefixByFile.set(file, m[3] ?? '');
}
function nestedPrefix(file: string, seen = new Set<string>()): string {
  // 父路由文件 import 了本文件并 register(local, { prefix }) 时，把父前缀接上（递归到 server.ts 为止）
  const base = basename(file, '.ts');
  for (const [parent, text] of apiText) {
    if (!parent.includes('/routes/') || parent === join(SRC, file) || seen.has(parent)) continue;
    const im = [...text.matchAll(new RegExp(`import\\s+([A-Za-z0-9_]+)\\s+from\\s+['\\"]\\./(?:[A-Za-z0-9_-]+/)*${base}(?:/index)?\\.js['\\"]`, 'g'))].map((x) => x[1]);
    for (const local of im) {
      const rm = text.match(new RegExp(`register\\(\\s*${local}\\s*(?:,[^)]*?prefix:\\s*(['"])([^'"]+)\\1)?`));
      if (!rm) continue;
      seen.add(parent);
      return nestedPrefix(rel(parent), seen) + (rm[2] ?? '');
    }
  }
  return prefixByFile.get(file) ?? '';
}
const mountCache = new Map<string, string>();
for (const file of routeFiles) mountCache.set(rel(file), nestedPrefix(rel(file)));
const mounted = (f: string) => prefixByFile.has(f) || [...apiText.keys()].some((p) => p !== serverFile && (apiText.get(p) ?? '').includes(`/${basename(basename(f, '.ts'))}.js`) && /register\(/.test(apiText.get(p)!));
for (const r of routes) r.path = (mountCache.get(r.file) ?? '') + r.path;

// ---------- 前端 ----------
const webFiles = walk(WEB, ['.ts', '.tsx']);
const webText = new Map(webFiles.map((f) => [f, readFileSync(f, 'utf8')]));
const appText = webText.get(join(WEB, 'App.tsx')) ?? '';
function appRouteFor(component: string): string | null {
  const re = new RegExp(`<Route\\s+path=['"]([^'"]+)['"][^>]*element=\\{<([A-Za-z0-9_.]+)[\\s/>]`, 'g');
  for (const m of appText.matchAll(re)) {
    const el = m[2].split('.').pop();
    if (el === component || el === component.replace(/Page$/, '')) return m[1];
  }
  // 懒加载：const X = lazy(() => import('./pages/X'))
  const lazy = [...appText.matchAll(/([A-Za-z0-9_]+)\s*=\s*lazy\(\(\)\s*=>\s*import\(['"]([^'"]+)['"]\)/g)].find((m) => basename(m[2]).replace(/\.tsx?$/, '') === component);
  if (lazy) {
    const rm = new RegExp(`<Route\\s+path=['"]([^'"]+)['"][^>]*element=\\{<${lazy[1]}[\\s/>]`).exec(appText);
    if (rm) return rm[1];
  }
  return null;
}
// 路由文件 → 前端命中条数：用去掉 :param 的静态前缀（≥12 字符）在 webapp 里找
const webAll = [...webText.values()].join('\n');
const webHits = new Map<string, number>();
const webHitRoutes = new Map<string, string[]>();
for (const r of routes) {
  const cut = r.path.split('/:')[0];
  const needle = cut.length >= 12 ? cut : r.path;
  if (webAll.includes(needle) || webAll.includes('/api/v1' + needle)) {
    webHits.set(r.file, (webHits.get(r.file) ?? 0) + 1);
    if (!webHitRoutes.has(r.file)) webHitRoutes.set(r.file, []);
    webHitRoutes.get(r.file)!.push(`${r.method} ${r.path}`);
  }
}
const pageFiles = [...walk(join(WEB, 'pages'), ['.tsx']), ...walk(join(WEB, 'prototype'), ['.tsx'])].filter((f) => !/\.test\.tsx?$/.test(f));
interface PageInfo { file: string; component: string; app: string | null; routeFiles: string[]; }
const pages: PageInfo[] = pageFiles.map((f) => {
  const text = webText.get(f)!;
  const component = basename(f, '.tsx');
  const used = routeFiles
    .map((rf) => ({ rf: rel(rf), pfx: mountCache.get(rel(rf)) ?? '' }))
    .filter(({ pfx }) => pfx.length >= 8 && text.includes(pfx))
    .map(({ rf }) => rf);
  return { file: relative(WEB, f), component, app: appRouteFor(component), routeFiles: used };
});

// ---------- git ----------
function commits90(file: string): number {
  try {
    return execFileSync('git', ['log', '--since=90 days ago', '--format=', '--', join(REPO_ROOT, file)], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n').filter(Boolean).length;
  } catch { return 0; }
}

// ---------- 功能组 ----------
const GROUPS: { name: string; match: (f: string) => boolean; note: string }[] = [
  { name: '内核（v2）', match: (f) => /^(routes\/auth|routes\/workspaces|routes\/admin\/|services\/auth\/)/.test(f), note: '登录、工作区、管理后台' },
  { name: 'App 4 生产流水线（v1）', match: (f) => /^(routes\/production|routes\/research|routes\/outputs|routes\/archive|routes\/favorites|routes\/assets|routes\/ai-processing|routes\/assets-ai-processing|routes\/meetingNotes|routes\/recommendation|services\/(production|pipeline|finalizeTask|asyncFinalize|asyncBatchRevision|draftGenerator|finalDraftEditor|revisionAgent|reviewDecision|sequentialReview|crossValidation|dataReview|output|taskArchive|asset|assetService|assetLibrary|assets-ai\/|ai\/|topicEvaluation|topicUnification|competitorAnalysis|deepResearchCollector|sourceCredibility|webSearch|htmlRenderer|directoryWatcher|report|hotTopic|hotScore|communityCrawler|fileStorage|meetingClassifier|meetingNote|kimi-coding|finalDraft)|agents\/)/.test(f), note: '任务 → 研究 → 初稿 → 评审 → 定稿' },
  { name: 'v3.4 质量', match: (f) => /v34-|quality/.test(f), note: '质量分、热点、质量报告' },
  { name: 'v4.0 合规', match: (f) => /v40-|complianceService/.test(f), note: '' },
  { name: 'v4.1 编排', match: (f) => /v41-|orchestratorService/.test(f), note: '' },
  { name: 'v4.2 Stage3', match: (f) => /v42-|stage3Service/.test(f), note: '' },
  { name: 'v4.3 预测', match: (f) => /v43-|predictionService/.test(f), note: '' },
  { name: 'v4.4 Copilot', match: (f) => /v44-|copilotService/.test(f), note: '' },
  { name: 'v4.5 i18n', match: (f) => /v45-|i18nService|translation/.test(f), note: '' },
  { name: 'v2.0 专家', match: (f) => /experts|expertLibrary|expert-application|expert-library-helpers|matchExpertForTopic/.test(f), note: '路由与 expertLibrary.ts 已并入 modules/expert-library（G2.4a）；剩 expert-application/、expert-library-helpers/ 是在用的共享代码，放错了目录' },
  { name: 'v2.2 情感', match: (f) => /sentiment/.test(f), note: '' },
  { name: 'v5.x 流式', match: (f) => /streaming|communityTopics/.test(f), note: '规划、蓝军、顺序评审' },
  { name: 'RSS', match: (f) => /rss|public-api/.test(f), note: '含 /api/v3 公开 API' },
  { name: 'LangGraph', match: (f) => /langgraph/.test(f), note: '前端 /lg-tasks；近 90 天 0 提交' },
  { name: 'Zep', match: (f) => /zep/.test(f), note: '外部图谱服务，content-library 在用' },
  { name: 'LLM 与配置', match: (f) => /^(routes\/llm|services\/llm|services\/apiCheck|routes\/taxonomy|services\/taxonomyService)/.test(f), note: '' },
];
function groupOf(f: string): string {
  for (const g of GROUPS) if (g.match(f)) return g.name;
  if (f.startsWith('routes/v1/')) return 'v1 契约（dailyFocus / dailyPush / schema）';
  return '其他';
}
/** G2.2 用户决定「按建议」（2026-12-10）：每组一个处置。冻结 = 不加功能、不修 bug 之外的改动；并入 = Phase 5 搬目录；下线 = G2.4 已删 */
const DISPOSITION: Record<string, { kind: '冻结' | '并入' | '下线'; note: string }> = {
  '内核（v2）': { kind: '并入', note: '并入内核' },
  'App 4 生产流水线（v1）': { kind: '冻结', note: '蓝军评审并入前不下线' },
  'v3.4 质量': { kind: '冻结', note: '' },
  'v4.0 合规': { kind: '冻结', note: '' },
  'v4.1 编排': { kind: '冻结', note: '' },
  'v4.2 Stage3': { kind: '冻结', note: '' },
  'v4.3 预测': { kind: '冻结', note: '' },
  'v4.4 Copilot': { kind: '冻结', note: '' },
  'v4.5 i18n': { kind: '冻结', note: '' },
  'v2.0 专家': { kind: '并入', note: '剩余 19 个文件被 4 个模块 + server.ts import，Phase 5 搬进 kernel 或 expert-library' },
  'v2.2 情感': { kind: '冻结', note: '' },
  'v5.x 流式': { kind: '冻结', note: '并入 App 4（冻结）' },
  RSS: { kind: '并入', note: '并入 content-library' },
  LangGraph: { kind: '下线', note: 'G2.4 已删' },
  Zep: { kind: '并入', note: '并入 content-library' },
  'LLM 与配置': { kind: '冻结', note: 'Phase 4 收口配置时处理' },
  'v1 契约（dailyFocus / dailyPush / schema）': { kind: '冻结', note: '' },
  '其他': { kind: '冻结', note: '未归类旧壳，一律冻结' },
};
const suggest = (g: string): string => { const d = DISPOSITION[g]; return d ? `${d.kind}${d.note ? '：' + d.note : ''}` : '待定'; };
const isFrozen = (g: string): boolean => (DISPOSITION[g]?.kind ?? '冻结') === '冻结';
const nonBlankLines = (file: string): number => readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() && !/^\s*\/\//.test(l)).length;

// ---------- 表 ----------
const TABLE_RE = /\b(?:FROM|JOIN|INTO|UPDATE)\s+["`]?([a-z][a-z0-9_]{2,})["`]?/g;
function tablesOf(file: string): string[] {
  const set = new Set<string>();
  const text = apiText.get(join(SRC, file)) ?? '';
  for (const m of text.matchAll(TABLE_RE)) set.add(m[1]);
  for (const imp of text.matchAll(IMPORT_RE)) {
    const t = resolveImport(join(SRC, file), imp[1]);
    if (t && t.includes('/services/')) for (const m of (apiText.get(t) ?? '').matchAll(TABLE_RE)) set.add(m[1]);
  }
  return [...set].filter((t) => !/^(the|and|a|select|values|set|where|true|false|null|json|text|array|into)$/i.test(t)).sort();
}
const cell = (s: string | number | string[]) => Array.isArray(s) ? (s.length ? s.join(', ') : '—') : String(s);

let md = `# v1–v7 遗留清单与引用图

> ADR-007 G2.1 · 生成脚本：\`cd api && npx tsx scripts/audit/legacy-inventory.ts\`（只读、静态解析；局限见脚本头注）。
> 用途：G2.2 逐组决定的输入。建议列只是建议。\n\n`;

// 按组汇总
const byGroup = new Map<string, { routes: string[]; services: string[]; agents: string[] }>();
const fileGroup = new Map<string, string>();
for (const f of [...routeFiles, ...serviceFiles, ...agentFiles]) {
  const r = rel(f); const g = groupOf(r); fileGroup.set(r, g);
  if (!byGroup.has(g)) byGroup.set(g, { routes: [], services: [], agents: [] });
  const b = byGroup.get(g)!;
  if (f.includes('/routes/')) b.routes.push(r); else if (f.includes('/services/')) b.services.push(r); else b.agents.push(r);
}
md += `## 按功能组\n\n覆盖：\`src/routes/\` ${routeFiles.length} 个文件、\`src/services/\` ${serviceFiles.length} 个、\`src/agents/\` ${agentFiles.length} 个。\n\n`;
md += `| 功能组 | 说明 | 路由文件 / 条数（前端在用条数） | service | agents | 近 90 天提交 | 建议 |\n|---|---|---|---|---|---|---|\n`;
for (const [g, b] of [...byGroup.entries()].sort((a, b2) => b2[1].routes.length - a[1].routes.length)) {
  const rc = b.routes.reduce((n, f) => n + routes.filter((r) => r.file === f).length, 0);
  const wh = b.routes.reduce((n, f) => n + (webHits.get(f) ?? 0), 0);
  const commits = [...b.routes, ...b.services, ...b.agents].reduce((n, f) => n + commits90('api/src/' + f), 0);
  md += `| ${g} | ${GROUPS.find((x) => x.name === g)?.note ?? ''} | ${b.routes.length} / ${rc}（${wh}） | ${b.services.length} | ${b.agents.length} | ${commits} | ${suggest(g)} |\n`;
}

md += `\n## 路由文件\n\n| 文件 | 组 | 挂载前缀 | 条数 | 前端在用 | 近 90 天提交 | 表 |\n|---|---|---|---|---|---|---|\n`;
for (const f of routeFiles.map(rel).sort()) {
  const rc = routes.filter((r) => r.file === f).length;
  md += `| \`${f}\` | ${fileGroup.get(f)} | ${mounted(f) ? '`' + (mountCache.get(f) || '/') + '`' : '**未挂载**'} | ${rc} | ${webHits.get(f) ?? 0} | ${commits90('api/src/' + f)} | ${cell(tablesOf(f))} |\n`;
}

md += `\n## services 与 agents（引用图）\n\n"被引"列：**M** = modules（v2 在用），**R** = 旧壳路由 / server.ts，**O** = 其它。三者皆空 = 疑似死代码。\n\n| 文件 | 组 | 被引 | 引用者（节选） | 近 90 天提交 | 判断 |\n|---|---|---|---|---|---|\n`;
for (const f of [...serviceFiles, ...agentFiles].map(rel).sort()) {
  const im = importersOf(join(SRC, f));
  const tags = [im.modules.length && 'M', im.routes.length && 'R', im.other.length && 'O'].filter(Boolean).join(' ');
  const who = [...im.modules, ...im.routes, ...im.other].slice(0, 3).join(', ');
  const verdict = !tags ? '疑似死代码' : im.modules.length && !im.routes.length ? 'v2 在用' : im.routes.length && !im.modules.length ? '仅旧壳' : '混合';
  md += `| \`${f}\` | ${fileGroup.get(f)} | ${tags || '—'} | ${who} | ${commits90('api/src/' + f)} | ${verdict} |\n`;
}

const unref = [...serviceFiles, ...agentFiles].map(rel).filter((f) => !importers.has(join(SRC, f)));
md += `\n**疑似死代码 ${unref.length} 个**：${unref.map((f) => '`' + f + '`').join(' ')}。\n`;

md += `\n## 前端页面\n\n| 页面 | App.tsx 路由 | 调用的路由文件 |\n|---|---|---|\n`;
for (const p of pages.sort((a, b) => a.file.localeCompare(b.file))) {
  md += `| \`${p.file}\` | ${p.app ? '`' + p.app + '`' : '**未挂 App.tsx（原型）**'} | ${cell(p.routeFiles)} |\n`;
}
const orphanPages = pages.filter((p) => !p.app).length;
md += `\n共 ${pages.length} 个页面，其中 ${orphanPages} 个未挂在 App.tsx（\`prototype/\` 未扶正或已死）。\n`;

// 冻结登记（ADR-007 G2.3）：frozen = 文件 → 非空非注释行数基线；mergePending = 并入组文件（Phase 5 搬迁，不受行数约束）；
// moduleImports = modules/、kernel/ 当前对冻结文件的 import 基线（只能减不能增）。守卫：tests/unit/architecture/frozen-legacy.test.ts
const legacyFiles = [...routeFiles, ...serviceFiles, ...agentFiles];
const frozen: Record<string, number> = {};
const mergePending: string[] = [];
for (const f of legacyFiles) {
  const r = rel(f); const g = fileGroup.get(r) ?? groupOf(r);
  if (isFrozen(g)) frozen[r] = nonBlankLines(f); else mergePending.push(r);
}
const moduleImports: string[] = [];
for (const f of legacyFiles) {
  const r = rel(f);
  if (!isFrozen(fileGroup.get(r) ?? groupOf(r))) continue;
  for (const m of importersOf(f).modules) moduleImports.push(`${rel(m)} -> ${r}`);
}
writeFileSync(join(REPO_ROOT, '03-architecture/frozen-legacy.json'), JSON.stringify({
  _doc: 'ADR-007 G2.3 冻结登记。由 api/scripts/audit/legacy-inventory.ts 生成，不要手改；tests/unit/architecture/frozen-legacy.test.ts 守卫。' +
    'frozen：冻结文件 → 非空非注释行数上限；mergePending：待 Phase 5 搬目录的旧壳文件；moduleImports：modules/、kernel/ 对冻结文件的 import（只减不增）。',
  frozen, mergePending: mergePending.sort(), moduleImports: moduleImports.sort(),
}, null, 2) + '\n');
md += `\n## 冻结登记\n\n冻结 ${Object.keys(frozen).length} 个文件（行数上限、模块 import 基线见 \`03-architecture/frozen-legacy.json\`），并入待搬 ${mergePending.length} 个。\n`;

const out = join(REPO_ROOT, '03-architecture/legacy-inventory.md');
writeFileSync(out, md);
console.log(`路由文件 ${routeFiles.length}（${routes.length} 条）· services ${serviceFiles.length} · agents ${agentFiles.length} · 页面 ${pages.length}（未挂 ${orphanPages}）· 疑似死代码 ${unref.length}`);
console.log(`→ 03-architecture/legacy-inventory.md`);
