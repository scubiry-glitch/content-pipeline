// api/src/middleware/corsConfig.ts
// 可配置的 CORS 白名单（ADR-006 P1.7：为前端私有部署跨域访问做准备）

export function parseCorsAllowedOrigins(raw: string | undefined = process.env.CORS_ALLOWED_ORIGINS): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: ReadonlyArray<string>,
): boolean {
  // 非浏览器请求（无 Origin 头）放行
  if (!origin) return true;
  // 未配置白名单时维持开发期兼容（全放行）
  if (allowedOrigins.length === 0) return true;
  return allowedOrigins.includes(origin);
}

export function buildCorsOptions(rawOrigins?: string) {
  const allowed = parseCorsAllowedOrigins(rawOrigins);
  return {
    origin: (origin: string | undefined, cb: (err: Error | null, allow: boolean) => void) => {
      cb(null, isOriginAllowed(origin, allowed));
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'X-API-Key', 'Authorization'],
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  };
}
