import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ADR-007 G1.2：路由认证守卫。
// 清单来源：03-architecture/route-auth-inventory.md（npx tsx scripts/audit/route-auth-inventory.ts 重跑可复核）。
// 这里只守住本次决定：这些文件整组需要登录；这些路由保持公开。

const apiRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const src = (p: string) => readFileSync(resolve(apiRoot, 'src', p), 'utf8');

// 整个插件挂 authenticate 的文件（G1.2 决定：全部需要登录）
const PLUGIN_AUTH_FILES = [
  'modules/content-library/router.ts',
  'modules/expert-library/router.ts',
  'routes/communityTopics.ts',
  'routes/streamingOutline.ts',
  'routes/streamingBlueTeam.ts',
  'routes/streamingSequential.ts',
  'routes/v45-i18n.ts',
  'routes/sentiment.ts',
  'routes/llm.ts',
  'routes/langgraph.ts',
  'routes/taxonomy.ts',
];

// 保持公开的路由及理由；新增公开路由必须在这里登记
const PUBLIC_ROUTES: { file: string; route: string; why: string }[] = [
  { file: 'server.ts', route: "fastify.get('/health'", why: '健康检查' },
  { file: 'modules/meeting-notes/router.ts', route: "fastify.get('/health'", why: '模块健康检查' },
  { file: 'modules/meeting-notes/router.ts', route: "fastify.get('/shared/:token'", why: '凭 token 访问的分享链接' },
  { file: 'routes/auth.ts', route: "fastify.post('/login'", why: '登录入口' },
  { file: 'routes/auth.ts', route: "fastify.get('/oauth/status'", why: 'OAuth 发现' },
  { file: 'routes/auth.ts', route: "fastify.get('/oauth/:provider/start'", why: 'OAuth 入口' },
  { file: 'routes/auth.ts', route: "fastify.get('/oauth/:provider/callback'", why: 'OAuth 回调' },
  { file: 'routes/public-api.ts', route: "fastify.get('/health'", why: '健康检查' },
  { file: 'routes/public-api.ts', route: "fastify.get('/rss/", why: '/api/v3 公开只读 API：RSS、热点、质量分、情感指数' },
  { file: 'routes/public-api.ts', route: "fastify.get('/hot-topics", why: '/api/v3 公开只读 API' },
  { file: 'routes/public-api.ts', route: "fastify.get('/quality/score'", why: '/api/v3 公开只读 API' },
  { file: 'routes/public-api.ts', route: "fastify.get('/sentiment/", why: '/api/v3 公开只读 API' },
];

describe('路由认证守卫（ADR-007 G1.2）', () => {
  it.each(PLUGIN_AUTH_FILES)('%s 整个插件挂了 authenticate', (file) => {
    expect(src(file)).toMatch(/\.addHook\(\s*['"]preHandler['"]\s*,\s*authenticate\s*\)/);
  });

  it('会花钱或有写操作的零散路由带了 preHandler: authenticate', () => {
    const publicApi = src('routes/public-api.ts');
    expect(publicApi).toMatch(/fastify\.post\('\/sentiment\/analyze',\s*\{\s*preHandler:\s*authenticate\s*\}/);
    const mn = src('modules/meeting-notes/router.ts');
    expect(mn).toMatch(/fastify\.get\('\/',\s*\{\s*preHandler:\s*authenticate\s*\}/);
    expect(mn).toMatch(/fastify\.get\('\/config\/axis-recompute',\s*\{\s*preHandler:\s*authenticate\s*\}/);
  });

  it('保持公开的路由仍然没有认证（防止有人顺手加上，或登记表失真）', () => {
    for (const { file, route } of PUBLIC_ROUTES) {
      const text = src(file);
      const i = text.indexOf(route);
      expect(i, `${file} 找不到 ${route}`).toBeGreaterThan(-1);
      expect(text.slice(i, i + route.length + 60), `${file} ${route}`).not.toMatch(/authenticate/);
    }
  });

  it('公开登记表之外，server.ts 直挂的路由只有 /health', () => {
    const server = src('server.ts').replace(/^\s*\/\/.*$/gm, '');
    const direct = [...server.matchAll(/fastify\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g)].map((m) => `${m[1].toUpperCase()} ${m[3]}`);
    expect(direct).toEqual(['GET /health']);
  });
});
