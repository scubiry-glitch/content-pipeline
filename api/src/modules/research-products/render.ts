import { recoverStage } from './recovery.js';
import { citationSummary } from './citationSummary.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import pdfParse from 'pdf-parse';
import type { Artifact, Run } from './store.js';
import { dailySchema, gateNames, studySchema, topicsSchema } from './contracts.js';
import { buildTopicsHtml } from './topicsReportHtml.js';
import { annexSchema } from './composition.js';
import { fullBody, type FullReport } from './fullReport.js';

const exec = promisify(execFile);
async function pagePreviews(dir: string, pdf: string, total: number, name: string): Promise<Artifact[]> {
  const prefix = join(dir, 'preview');
  let generated: string[];
  try {
    await exec('pdftoppm', ['-png', '-r', '72', pdf, prefix], { timeout: 60000 });
    const digits = String(total).length;
    generated = Array.from(
      { length: total },
      (_, i) => prefix + '-' + String(i + 1).padStart(digits, '0') + '.png',
    );
  } catch (e) {
    if (process.platform !== 'darwin' || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    const script = join(dir, 'raster.swift');
    await writeFile(
      script,
      [
        'import AppKit',
        'import PDFKit',
        'let doc = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1]))!',
        'for i in 0..<doc.pageCount {',
        ' let page = doc.page(at:i)!',
        ' let image = page.thumbnail(of:page.bounds(for:.mediaBox).size, for:.mediaBox)',
        ' let png = NSBitmapImageRep(data:image.tiffRepresentation!)!.representation(using:.png,properties:[:])!',
        ' try png.write(to:URL(fileURLWithPath:CommandLine.arguments[2]+"-"+String(i+1)+".png"))',
        '}',
      ].join('\n'),
    );
    await exec('swift', [script, pdf, prefix], { timeout: 120000 });
    generated = Array.from({ length: total }, (_, i) => prefix + '-' + (i + 1) + '.png');
  }
  return Promise.all(
    generated.map(async (path, i) => ({
      name: name + '-page-' + (i + 1) + '.png',
      mime: 'image/png',
      data: await readFile(path),
    })),
  );
}
const esc = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
type Block = {
  heading: string;
  lines: string[];
  stats?: { value: string; label: string; source: string }[];
  steps?: string[];
};
export function reportBlocks(r: Run, result: Record<string, any>, annex = false) {
  const evidence = new Map((r.input.evidence ?? []).map((e) => [e.id, e]));
  const references = new Map<string, number>();
  const cite = (ids: string[]) =>
    [...new Set(ids)]
      .map((id) => {
        const e = evidence.get(id);
        if (!e) throw new Error('引用缺少证据');
        if (!references.has(id)) references.set(id, references.size + 1);
        return '〔' + references.get(id) + '〕';
      })
      .join(' / ');
  const blocks: Block[] = [];
  let title = '';
  if (r.kind === 'topics') {
    title = '深度学习选题';
    const data = topicsSchema.parse(result);
    for (const t of data.topics) {
      blocks.push(
        {
          heading: t.tier + ' · ' + t.title,
          lines: [
            t.mechanism,
            ...(t.incremental ? ['本期增量 · ' + t.incremental] : []),
            t.responsible + ' · ' + t.action,
            cite(t.evidenceIds),
          ],
        },
        {
          heading: '选题验收',
          lines: gateNames.map((k) => k + ' ' + t.gates[k].status + ' · ' + t.gates[k].reason),
        },
        ...(t.scores || t.density
          ? [
              {
                heading: '门控卡',
                lines: [
                  t.scores
                    ? '四维评分 · 密度 ' + t.scores.density + ' / 动量 ' + t.scores.momentum + ' / 重要性 ' + t.scores.importance + ' / 可操作性 ' + t.scores.actionability + ' → 加权 ' + t.scores.weighted
                    : '',
                  t.density
                    ? '内部密度 · N=' + t.density.N + ' S=' + t.density.S + ' L=' + t.density.L + ' R=' + t.density.R
                    : '',
                  t.indexHits != null ? '本地索引命中 · ' + t.indexHits : '',
                  t.counterClaim ? '反共识 · ' + t.counterClaim : '',
                  t.lossIfWrong ? '误判损失 · ' + t.lossIfWrong : '',
                ].filter(Boolean),
              },
            ]
          : []),
      );
    }
    if (data.rejected.length)
      blocks.push({ heading: '观察及淘汰记录', lines: data.rejected.map((t) => t.title + ' · ' + t.reason) });
    if (data.funnel)
      blocks.push({
        heading: '研究漏斗',
        lines: [
          '候选 ' + data.funnel.candidates + ' → 入选 ' + data.funnel.selected + '，淘汰 ' + data.funnel.rejectedCount,
          '四维加权：最高 ' + (data.funnel.maxWeighted ?? '—') + '，平均 ' + (data.funnel.avgWeighted ?? '—') +
            '；零内部命中机制 ' + data.funnel.zeroInternalHits + ' 个',
          data.funnel.momentumChannels.length
            ? '动量渠道（近三日多日命中）：' + data.funnel.momentumChannels.join('、')
            : '近三日无多日命中的动量渠道',
        ],
      });
  } else if (r.kind === 'daily') {
    title = '消费信贷 · 信用卡行业日报';
    const d = dailySchema.parse(result);
    if (d.date !== r.issue_date) throw new Error('日报内容报期不符');
    const summary = citationSummary(r,result);
    if (summary) blocks.push({heading:'核验状态',lines:[summary]});
    if (d.dateNote) blocks.push({ heading: '报期注记', lines: [d.dateNote] });
    if (d.keyData.length)
      blocks.push({
        heading: '关键数据',
        lines: [],
        stats: d.keyData.map((k) => ({ label: k.label, value: k.value, source: cite([k.evidenceId]) })),
      });
    for (const s of d.sections)
      for (const item of s.items)
        blocks.push({
          heading: s.title + ' · ' + item.title,
          lines: [item.fact, item.interpretation, cite(item.evidenceIds)].filter(Boolean),
        });
    if (d.insights.length)
      blocks.push({
        heading: '对我行启示',
        lines: d.insights.map((i) => i.text + '　' + cite(i.evidenceIds)),
      });
    if (d.gaps.length) blocks.push({ heading: '待核验与采集缺口', lines: d.gaps });
    if (d.sourceNote) blocks.push({ heading: '原刊来源注记', lines: [d.sourceNote] });
  } else if (annex) {
    title = '专题研究 · 逻辑附件';
    const a = annexSchema.parse(result.annex);
    blocks.push({ heading: '逻辑速览', lines: a.cards.map((c) => c.title + ' · ' + c.summary) });
    for (const c of a.cards)
      blocks.push({
        heading: c.title,
        steps: c.steps,
        lines: [c.summary, '替代解释 · ' + c.alternative, '验证设计 · ' + c.validation, cite(c.evidenceIds)],
      });
    blocks.push({ heading: '主要发现', lines: a.takeaways }, { heading: '补数协议', lines: [a.supplement] });
  } else {
    const s = studySchema.parse(result.draft);
    title = s.title;
    for (const [heading, ps] of [
      ['判断', [s.summary]],
      ['假设', s.assumptions],
      ['推导', s.reasoning],
      ['未来预演', s.scenarios],
      ['反方检验', s.counterarguments],
      ['行动', s.actions],
    ] as const)
      blocks.push({ heading, lines: ps.map((p) => p.text + '　' + cite(p.evidenceIds)) });
    if (s.newFacts.length)
      blocks.push({
        heading: '新增事实',
        lines: s.newFacts.map((f) => f.fact + '　' + cite([f.evidenceId])),
      });
    if (s.gaps.length) blocks.push({ heading: '待补证', lines: s.gaps });
  }
  if (references.size)
    blocks.push({
      heading: '来源与核验',
      lines: [...references.entries()].map(([id, n]) => {
        const e = evidence.get(id)!;
        return (
          '〔' +
          n +
          '〕' +
          e.origin +
          ' · ' +
          e.locator +
          ' · ' +
          { verified: '已核验', single: '单源', pending: '待核验' }[e.verification]
        );
      }),
    });
  return { title, blocks };
}
export function buildHtml(r: Run, title: string, blocks: Block[], full?: FullReport) {
  if (full) {
    const evidence = new Map((r.input.evidence ?? []).map((e) => [e.id, e]));
    const cite = (ids: string[]) =>
      ids
        .map((id) => {
          const e = evidence.get(id);
          if (!e) throw new Error('专题引用缺失');
          return (e.publisher ?? e.title).slice(0, 22) + ' ' + e.observedAt.slice(0, 10);
        })
        .join(' / ');
    const body = fullBody(full, title, esc, cite);
    return (
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' +
      esc(title) +
      '</title><style>' +
      '@page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0;color:#173446;font:10.5pt/1.56 "Noto Sans CJK SC","PingFang SC",sans-serif}h1{font-size:25pt}h2{border-bottom:2px solid #bc9d61;padding-bottom:7px}.page{height:297mm;width:210mm;padding:15mm;display:flex;flex-direction:column;break-after:page}.page:last-child{break-after:auto}main{flex:1;min-height:0}p{overflow-wrap:anywhere}footer,small{font-size:8pt;color:#526978}figure,.stats{margin:12px 0;background:#eff3f5;padding:10px}.stats{display:grid;grid-template-columns:1fr 1fr;gap:10px}.stats b,.stats small{display:block}.stats b{font-size:18pt}.flow{display:flex;gap:16px;flex-wrap:wrap}table{border-collapse:collapse;width:100%}th,td{border:1px solid #8996a2;padding:3px}dt{font-weight:bold}</style>' +
      body +
      '<script>function check(){document.documentElement.dataset.pages=String(document.querySelectorAll(".page").length);document.documentElement.dataset.overflow=String([...document.querySelectorAll("main")].some(b=>b.scrollHeight>b.clientHeight+1||b.scrollWidth>b.clientWidth+1)||document.querySelectorAll("[data-kpi]").length!==4||document.querySelectorAll(".topic-visual").length!==11)}check();document.fonts.ready.then(check);</script></html>'
    );
  }
  const pieces = blocks.flatMap((b) =>
    b.stats
      ? [
          '<section><h2>' +
            esc(b.heading) +
            '</h2><div class="stats">' +
            b.stats
              .map(
                (s) =>
                  '<div><b>' +
                  esc(s.value) +
                  '</b><small>' +
                  esc(s.label) +
                  ' ' +
                  esc(s.source) +
                  '</small></div>',
              )
              .join('') +
            '</div></section>',
        ]
      : b.lines.flatMap((line, index) => {
          // Split long content into readable pieces so a single quote cannot overflow an A4 sheet.
          const parts = Array.from(line);
          const html = [];
          for (let i = 0; i < parts.length; i += 360)
            html.push(
              '<section>' +
                (i === 0 && index === 0
                  ? '<h2>' +
                    esc(b.heading) +
                    '</h2>' +
                    (b.steps
                      ? '<ol class="flow">' + b.steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>'
                      : '')
                  : '') +
                '<p>' +
                esc(parts.slice(i, i + 360).join('')) +
                '</p></section>',
            );
          return html;
        }),
  );
  const accent = r.kind === 'daily' ? '#963b36' : '#234f66';
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' +
    esc(title) +
    '</title><style>' +
    ':root{--accent:' +
    accent +
    '}.flow{display:flex;gap:8px;flex-wrap:wrap;list-style:none;padding:0}.flow li{background:#e9f0f4;padding:2px 7px}.flow li+li:before{content:"→ "}.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:5px 0 10px}.stats div{padding:8px;border-top:2px solid var(--accent);background:#f5f6f7}.stats b{display:block;color:var(--accent);font-size:15pt}.stats small{overflow-wrap:anywhere}' +
    '@page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0;background:#eceff1;color:#172637;font:11pt/1.6 "Noto Sans CJK SC","PingFang SC",sans-serif}.page{width:210mm;height:297mm;background:white;display:flex;flex-direction:column;padding:14mm 16mm;break-after:page}.page:last-child{break-after:auto}header{border-bottom:2px solid #34596b}h1{font-size:18pt;margin:0 0 6px}h2{font-size:13pt;color:#234f66;margin:9px 0 2px}p{margin:3px 0;overflow-wrap:anywhere}header,footer{flex:none}main{flex:1;min-height:0;padding:4mm 0}footer{border-top:1px solid #80919c;font-size:9pt}small{color:#4f6471}</style>' +
    '<template id="head"><header style="border-color:' +
    accent +
    '"><h1 style="color:' +
    accent +
    '">' +
    esc(title) +
    '</h1><small>' +
    esc(r.input.config.scope) +
    ' · ' +
    esc(r.issue_date) +
    ' · v' +
    r.version +
    '</small></header></template>' +
    '<template id="body">' +
    pieces.join('') +
    '</template><div id="pages"></div><script>' +
    "function paginate(){var p=document.querySelector('#pages');p.replaceChildren();var total=0,box;function page(){var a=document.createElement('article');a.className='page';a.append(document.querySelector('#head').content.cloneNode(true));box=document.createElement('main');a.append(box);var f=document.createElement('footer');f.textContent='P.'+(++total);a.append(f);p.append(a)}page();for(const src of document.querySelector('#body').content.children){const item=src.cloneNode(true);box.append(item);if(box.scrollHeight>box.clientHeight+1&&box.childElementCount>1){item.remove();page();box.append(item)}}document.documentElement.dataset.flowCount=String(p.querySelectorAll('ol.flow').length);document.documentElement.dataset.pages=String(total);document.documentElement.dataset.overflow=String([...p.querySelectorAll('main')].some(b=>b.scrollHeight>b.clientHeight+1||b.scrollWidth>b.clientWidth+1))}paginate();document.fonts.ready.then(paginate);</script></html>"
  );
}
export async function render(r: Run, result: Record<string, any>, annex = false): Promise<Artifact[]> {
  const name = annex ? 'annex' : 'report';
  const { title, blocks } = reportBlocks(r, result, annex);
  const completeMain = r.kind === 'study' && r.input.config.fullPackage && !annex;
  if (completeMain && !result.main) throw new Error('完整包缺少分章主文');
  const html = r.kind === 'topics'
    ? buildTopicsHtml(r, result)
    : buildHtml(r, title, blocks, completeMain ? result.main : undefined);
  const dir = await mkdtemp(join(tmpdir(), 'tenant-research-'));
  try {
    const file = join(dir, 'index.html'),
      pdf = join(dir, 'result.pdf');
    await writeFile(file, html);
    const browser =
      process.env.RESEARCH_CHROME_BIN ||
      (process.platform === 'darwin'
        ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
        : 'google-chrome');
    const args = [
      '--headless',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--no-first-run',
      '--no-default-browser-check',
      '--virtual-time-budget=1200',
    ];
    if (process.getuid?.() === 0) args.push('--no-sandbox');
    const url = pathToFileURL(file).href;
    const launch = (phase: string, flags: string[]) =>
      recoverStage('chrome', attempt => exec(browser, [
        ...args, '--user-data-dir=' + join(dir, phase + '-' + attempt), ...flags, url,
      ], { timeout: 60000, maxBuffer: 12 * 1024 * 1024 }));
    const dom = await launch('layout', ['--dump-dom']);
    const pages = Number(dom.stdout.match(/data-pages="(\d+)"/)?.[1]);
    if (!pages || !dom.stdout.includes('data-overflow="false"')) throw new Error('A4 DOM 分页或溢出检查失败');
    if (completeMain && pages !== 12) throw new Error('完整主文需要封面与十一章');
    if (annex && !dom.stdout.includes('data-flow-count="15"')) throw new Error('逻辑附件缺少推导图');
    await launch('print', ['--no-pdf-header-footer', '--print-to-pdf=' + pdf]);
    const data = await readFile(pdf);
    const texts: string[] = [];
    const parse = pdfParse as unknown as (
      input: Uint8Array,
      options: Parameters<typeof pdfParse>[1],
    ) => ReturnType<typeof pdfParse>;
    const parsed = await parse(new Uint8Array(data), {
      pagerender: async (page: any) => {
        const content = await page.getTextContent();
        const t = content.items.map((i: { str: string }) => i.str).join('');
        texts.push(t);
        return t;
      },
    });
    if (
      parsed.numpages !== pages ||
      texts.some((t, i) => !t.replace(/\s/g, '').includes('P.' + (i + 1)) || t.includes('\uFFFD'))
    )
      throw new Error('PDF页数、页脚或字形验收失败');
    return [
      { name: name + '.html', mime: 'text/html; charset=utf-8', data: Buffer.from(html) },
      { name: name + '.pdf', mime: 'application/pdf', data },
      ...(await pagePreviews(dir, pdf, pages, name)),
      {
        name: name + '-qa.json',
        mime: 'application/json',
        data: Buffer.from(
          JSON.stringify({
            pages,
            overflow: false,
            pagesChecked: texts.map((t, i) => ({ page: i + 1, characters: t.length })),
          }),
        ),
      },
    ];
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
