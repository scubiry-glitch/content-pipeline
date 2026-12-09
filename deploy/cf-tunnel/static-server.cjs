#!/usr/bin/env node
// deploy/cf-tunnel/static-server.js
// webapp/dist 静态服务（供 Cloudflare Tunnel 入口使用）
// - 只绑 127.0.0.1:8080，由本机 cloudflared 回源，不暴露局域网
// - SPA fallback：无扩展名的未命中路径回退 index.html
// - 带 hash 的 assets 长缓存；index.html no-cache
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = path.resolve(__dirname, '..', '..', 'webapp', 'dist');
const API_ORIGIN = process.env.API_ORIGIN || 'http://127.0.0.1:3000';
const apiURL = new URL(API_ORIGIN);
if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error(`[pipeline-webapp-static] FATAL: ${DIST}/index.html 不存在，请先构建 webapp`);
  process.exit(1);
}

// /api/* 反向代理到 API 服务（含流式响应与 WebSocket 升级透传）
function proxyApi(req, res) {
  const proxied = http.request(
    { host: apiURL.hostname, port: apiURL.port, path: req.url, method: req.method, headers: { ...req.headers, host: apiURL.host } },
    (upstream) => {
      res.writeHead(upstream.statusCode || 502, upstream.headers);
      upstream.pipe(res); // 流式透传，兼容 SSE
      upstream.on('error', () => res.destroy());
    },
  );
  proxied.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Bad Gateway', message: 'API upstream unavailable' }));
  });
  req.pipe(proxied);
}
const PORT = Number(process.env.PORT || 8080);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json',
};

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) {
    proxyApi(req, res);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const rel = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST, rel);
  if (filePath !== DIST && !filePath.startsWith(DIST + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {
    /* miss */
  }
  if (stat?.isDirectory()) {
    filePath = path.join(filePath, 'index.html');
    try {
      stat = fs.statSync(filePath);
    } catch {
      stat = null;
    }
  }
  const isAsset = path.extname(filePath) !== '' && path.basename(filePath) !== 'index.html';
  if (!stat) {
    if (isAsset) {
      res.writeHead(404).end('not found');
      return;
    }
    filePath = path.join(DIST, 'index.html'); // SPA fallback
    try {
      stat = fs.statSync(filePath);
    } catch {
      res.writeHead(404).end('dist missing');
      return;
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
});

// WebSocket / Upgrade 请求透传到 API
server.on('upgrade', (req, clientSocket, head) => {
  if (!req.url.startsWith('/api/')) {
    clientSocket.destroy();
    return;
  }
  const upstream = http.request(
    { host: apiURL.hostname, port: apiURL.port, path: req.url, method: req.method, headers: { ...req.headers, host: apiURL.host } },
  );
  upstream.on('upgrade', (upRes, upSocket, upHead) => {
    const lines = [`HTTP/1.1 101 ${upRes.statusMessage || 'Switching Protocols'}`];
    for (const [k, v] of Object.entries(upRes.headers)) lines.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
    clientSocket.write(lines.join('\r\n') + '\r\n\r\n');
    if (upHead?.length) clientSocket.write(upHead);
    upSocket.pipe(clientSocket);
    clientSocket.pipe(upSocket);
    const bye = () => { upSocket.destroy(); clientSocket.destroy(); };
    upSocket.on('error', bye); clientSocket.on('error', bye);
  });
  upstream.on('error', () => clientSocket.destroy());
  upstream.end(head);
});

server.listen(PORT, HOST, () => {
  console.log(`[pipeline-webapp-static] serving ${DIST} at http://${HOST}:${PORT} (API ${API_ORIGIN} 挂在 /api/)`);
});
