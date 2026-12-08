// Single-KR, loopback-only pilot. The caller supplies its own session on each read.
import { createServer } from 'node:http';

export async function openOkrPilotMirror(origin, workspaceId) {
  const upstream = new URL(origin);
  if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' ||
      upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash) {
    throw Error('Expected a loopback origin');
  }
  const id = 'BK-O2-KR1';
  const source = new URL('/api/v1/knowledge/okr-coverage/BK-O2/' + id, upstream);
  source.searchParams.set('workspaceId', workspaceId);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Authorization');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    const fail = code => { res.writeHead(code); res.end(); };
    if (req.url !== '/okr/' + id) return fail(404);
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return fail(405); }
    const authorization = req.headers.authorization;
    if (!authorization || !/^Bearer [A-Za-z0-9_-]+$/i.test(authorization)) return fail(401);
    try {
      const upstreamResponse = await fetch(source, {
        headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(30000),
      });
      if (!upstreamResponse.ok) {
        await upstreamResponse.body?.cancel();
        return fail([401, 403, 404].includes(upstreamResponse.status) ? upstreamResponse.status : 502);
      }
      const { data } = await upstreamResponse.json();
      if (data?.id !== id || !Number.isSafeInteger(data.linkCount) || data.linkCount < 0) return fail(502);
      res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + id +
        '</title><main><h1>' + id + '</h1><p>' + data.linkCount + ' 条链接</p></main></html>');
    } catch {
      fail(502);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}
