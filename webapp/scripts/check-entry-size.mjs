// 在内存中构建，不覆盖正在提供服务的 dist。按浏览器需要下载的文件逐个 gzip，去重共享依赖。
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const budget = 200_000;
const { output } = await build({ root, build: { write: false }, logLevel: 'error' });
const chunks = output.filter(file => file.type === 'chunk');
const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]));

function measure(path, modules) {
  const files = new Set();
  function add(chunk) {
    if (files.has(chunk)) return;
    files.add(chunk);
    for (const file of chunk.imports) {
      if (byName.has(file)) add(byName.get(file));
    }
  }
  for (const chunk of chunks.filter(c => c.isEntry)) add(chunk);
  for (const module of modules) {
    const chunk = chunks.find(c => c.moduleIds.some(id => id.endsWith('/src/apps/' + module + '.tsx')));
    if (!chunk) throw new Error('未找到页面模块 ' + module);
    add(chunk);
  }
  const bytes = [...files].reduce((sum, chunk) => sum + gzipSync(chunk.code).length, 0);
  const heavy = [...files].flatMap(c => c.moduleIds)
    .find(id => /\/node_modules\/(echarts|recharts|pdfjs-dist|react-pdf)\//.test(id));
  console.log(path, files.size, 'JS files, gzip', bytes, 'bytes');
  if (heavy) console.error('首屏引入图表或 PDF 依赖', heavy);
  if (bytes > budget) console.error('首屏脚本超出预算', budget);
  if (heavy || bytes > budget) process.exitCode = 1;
}

measure('/meeting/today', ['meeting/MeetingShell', 'meeting/today/MeetingToday']);
measure('/kb', ['knowledge/KnowledgeShell', 'knowledge/KnowledgeOverviewPage']);
