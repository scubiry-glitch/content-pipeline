import { citationSummary } from './citationSummary.js';
// 选题单 PDF 专用版式：中文标题、研究漏斗、门控卡与淘汰台账的 A4 排版。
// QA 链路沿用 render.ts 的契约：data-pages、data-overflow、每页页脚 P.N、无 U+FFFD。
import type { Run } from './store.js';
import { gateNames, topicsSchema, type Topic } from './contracts.js';

const esc = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const ACCENT = '#1f4e63';
const GOLD = '#bc9d61';

const dayOf = (v: unknown) => {
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).replaceAll('/', '-')
    : String(v);
};

const scoreCard = (t: Topic) => {
  const s = t.scores;
  const cells = s
    ? [
        ['密度', s.density],
        ['动量', s.momentum],
        ['重要性', s.importance],
        ['可操作性', s.actionability],
      ]
        .map(
          ([label, value]) =>
            '<div class="kpi"><b>' + esc(value) + '</b><small>' + label + '</small></div>',
        )
        .join('')
    : '';
  return (
    (s
      ? '<div class="kpis">' +
        cells +
        '<div class="kpi total"><b>' +
        esc(s.weighted) +
        '</b><small>四维加权</small></div></div>'
      : '') +
    (t.density
      ? '<p class="meta">内部密度 · <b>N=' + esc(t.density.N) + '</b> S=' + esc(t.density.S) +
        ' L=' + esc(t.density.L) + ' R=' + esc(t.density.R) +
        (t.indexHits != null ? '　本地索引命中 · <b>' + esc(t.indexHits) + '</b>' : '') + '</p>'
      : t.indexHits != null
        ? '<p class="meta">本地索引命中 · <b>' + esc(t.indexHits) + '</b></p>'
        : '') +
    (t.counterClaim ? '<div class="callout warn"><b>反方观点</b>' + esc(t.counterClaim) + '</div>' : '') +
    (t.lossIfWrong ? '<div class="callout"><b>误判损失</b>' + esc(t.lossIfWrong) + '</div>' : '')
  );
};

export function buildTopicsHtml(r: Run, result: Record<string, any>): string {
  const data = topicsSchema.parse(result);
  const day = dayOf(r.issue_date);
  const evidence = new Map((r.input.evidence ?? []).map((e) => [e.id, e]));
  const refs = new Map<string, number>();
  const cite = (ids: string[]) =>
    ids
      .map((id) => {
        if (!evidence.has(id)) return '';
        if (!refs.has(id)) refs.set(id, refs.size + 1);
        return '〔' + refs.get(id) + '〕';
      })
      .filter(Boolean)
      .join(' ');

  const funnel = data.funnel;
  const summary = citationSummary(r,result);
  const topicsHtml = data.topics
    .flatMap((t, i) => {
      const n = data.topics.length > 1 ? '题' + (i + 1) + ' · ' : '';
      return [
        '<section class="topic"><div class="tier">' + esc(t.concern?.resonance ? '内外共振 · '+t.tier : t.concern ? '内部关切 · '+t.tier : '外部观察 · '+t.tier) + '</div><h2>' + n + esc(t.title) + '</h2>' +
        (t.density?.S===0 && (!t.concern || t.concern.resonance)
          ? '<p class="callout warn">待核验 · 缺少已核验的外部原始来源，仅作研究线索</p>' : '') +
        '<p><b>机制</b>' + esc(t.mechanism) + '</p>' +
        (t.concern ? '<p><b>内部问题</b>'+esc(t.concern.question)+' '+cite(t.concern.evidenceIds)+'</p>'+
          (t.concern.whyNow ? '<p><b>为何现在看</b>' + esc(t.concern.whyNow) + '</p>' : '') +
          '<p><b>外部对标</b>'+esc(t.concern.reference)+'</p>' +
          (t.concern.leads ?? []).map(id=>evidence.get(id)).filter(Boolean).map(e=>
            '<p class="meta"><b>本地对标线索（待核对，未计入引用）</b>' + esc(e!.title) + '</p>').join('') +
          (t.concern.reconsider ? '<p><b>何时改变判断</b>' + esc(t.concern.reconsider) + '</p>' : '') : '') +
        (t.incremental ? '<p class="meta"><b>本期增量</b>' + esc(t.incremental) + '</p>' : '') +
        '<p class="meta"><b>对口</b>' + esc(t.responsible) + ' · <b>动作</b>' + esc(t.action) +
        (t.evidenceIds.length ? '　' + cite(t.evidenceIds) : '') + '</p></section>',
        ...(t.tier === '加速趋势' && t.trend ? t.trend.points.map((point, index) =>
          '<section class="cardbox"><b>' + (index ? '后续观测' : '基线') + ' · ' + esc(t.trend?.metric) +
          '</b><p>' + esc(point.day) + '　' + esc(point.excerpt) + ' ' + cite([point.evidenceId]) + '</p></section>') : []),
        ...(t.tier === '前瞻' && t.forecast ? [
          '<section class="cardbox"><b>未来 ' + t.forecast.months + ' 个月 · 复查日 ' + esc(t.forecast.reviewOn) +
          '</b><p>先行信号　' + esc(t.forecast.signal) + '</p><p>反证条件　' + esc(t.forecast.disproof) + '</p></section>',
        ] : []),
        '<section class="cardbox"><h3>门控卡</h3>' + scoreCard(t) + '</section>',
        '<section class="cardbox"><table class="gates"><tr><th>门</th><th>结论</th><th>理由</th></tr>' +
        gateNames
          .map(
            (k) =>
              '<tr><th>' + esc(k) + '</th><td class="' +
              (t.gates[k].status === 'pass' ? 'pass' : 'hold') + '">' + esc(t.gates[k].status) +
              '</td><td>' + esc(t.gates[k].reason) + '</td></tr>',
          )
          .join('') +
        '</table></section>',
      ];
    })
    .join('');

  // The paginator moves top-level nodes. Keep the heading with the first entry.
  const rejectedHtml = data.rejected.map((x,i) =>
    '<section>' + (i ? '' : '<h2>观察及淘汰记录（' + data.rejected.length + ' 项）</h2>') +
    '<ol class="reject"><li><b>' + (i+1) + '. ' + esc(x.title) + '</b><span>' + esc(x.reason) +
    '</span></li></ol></section>',
  ).join('');

  const funnelHtml = funnel
    ? '<section class="funnel"><h2>研究漏斗</h2><div class="kpis">' +
      '<div class="kpi"><b>' + esc(funnel.candidates) + '</b><small>候选</small></div>' +
      '<div class="kpi"><b>' + esc(funnel.selected) + '</b><small>入选</small></div>' +
      '<div class="kpi"><b>' + esc(funnel.rejectedCount) + '</b><small>淘汰</small></div>' +
      '<div class="kpi"><b>' + esc(funnel.maxWeighted ?? '—') + '</b><small>加权最高</small></div>' +
      '</div>' +
      (summary ? '<p class="meta">'+esc(summary)+'</p>' : '') +
      '<p class="meta">外部选题四维加权平均 ' + esc(funnel.avgWeighted ?? '—') + ' · 无内部引用选题 ' +
      esc(funnel.zeroInternalHits) + ' 个</p>' +
      (funnel.momentumChannels.length
        ? '<div class="chips"><b>动量渠道</b>' +
          funnel.momentumChannels.map((c) => '<span>' + esc(c) + '</span>').join('') + '</div>'
        : '') +
      '</section>'
    : '';

  const gaps = [...(r.input.gaps ?? []),...(result.candidateGaps as string[] ?? [])];
  const gapsHtml = gaps.map((g,i)=>'<section>'+(i?'':'<h3>本期缺口</h3>')+'<p>'+esc(g)+'</p></section>').join('');
  const sourcesHtml = [...refs.entries()].map(([id,n]) => {
    const e = evidence.get(id)!;
    return '<section>' + (n===1 ? '<h2>证据来源</h2>' : '') + '<ol class="sources"><li><b>〔' + n + '〕</b>' +
      esc(e.verification==='pending'?'待核验':e.sourceId===null?'内部记录':e.verification==='single'?'单源':'已核验') + ' · ' + esc(e.publisher ?? '') + ' · ' + esc(e.title) + ' · ' +
      esc(new Date(e.observedAt).toLocaleDateString('sv-SE',{timeZone:r.input.config.timezone})) +
      ' <span class="url">' + esc(e.sourceUrl ?? e.originalUrl ?? e.locator) + '</span></li></ol></section>';
  }).join('');

  const header =
    '<template id="head"><header style="border-color:' + ACCENT + '">' +
    '<div class="brand">99wiki · 深度学习选题单</div>' +
    '<div class="issue">' + esc(day) + ' · v' + esc(r.version) + ' <span class="level">密级：内部</span></div>' +
    '<div class="scope">' + esc(r.input.config.scope) + '</div>' +
    '</header></template>';

  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>深度学习选题单 ' +
    esc(day) + '</title><style>' +
    ':root{--accent:' + ACCENT + ';--gold:' + GOLD + '}' +
    '@page{size:A4;margin:0}*{box-sizing:border-box}' +
    'body{margin:0;background:#eceff1;color:#172637;font:10.5pt/1.62 "Noto Sans CJK SC","PingFang SC",sans-serif}' +
    '.page{width:210mm;height:297mm;background:white;display:flex;flex-direction:column;padding:13mm 16mm;break-after:page}.page:last-child{break-after:auto}' +
    'header{flex:none;border-bottom:2.5px solid var(--accent);padding-bottom:6px}' +
    '.brand{font-size:17pt;font-weight:700;color:var(--accent);letter-spacing:.5px}' +
    '.issue{float:right;font-size:9.5pt;color:#42576b}.issue .level{background:#fdf6e7;color:#8a6d1f;border:1px solid var(--gold);padding:1px 7px;border-radius:9px;margin-left:5px}' +
    '.scope{font-size:9pt;color:#526a7c;margin-top:2px}' +
    'main{flex:1;min-height:0;padding:3mm 0;overflow-wrap:anywhere}' +
    'footer{flex:none;border-top:1px solid #80919c;font-size:8.5pt;color:#5c7080;display:flex;justify-content:space-between}' +
    'h2{font-size:12.5pt;color:var(--accent);margin:10px 0 4px;padding-left:8px;border-left:4px solid var(--gold)}' +
    'h3{font-size:10pt;color:#38586c;margin:8px 0 3px}' +
    'p{margin:3px 0;overflow-wrap:anywhere}p b{color:var(--accent);margin-right:6px}' +
    '.meta{font-size:9.5pt;color:#42576b}.meta b{color:var(--accent)}' +
    '.kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px;margin:6px 0}' +
    '.kpi{padding:7px 4px;border-top:2.5px solid var(--accent);background:#f2f6f8;text-align:center}' +
    '.kpi b{display:block;color:var(--accent);font-size:15pt}' +
    '.kpi small{color:#526a7c}.kpi.total{border-top-color:var(--gold);background:#fdf9ef}.kpi.total b{color:#8a6d1f}' +
    '.chips{margin:4px 0}.chips b{font-size:9.5pt;color:var(--accent);margin-right:7px}' +
    '.chips span{display:inline-block;max-width:100%;background:#e9f0f4;color:#29506a;border:1px solid #c8d8e2;border-radius:10px;padding:1px 9px;margin:2px 3px 2px 0;font-size:8.5pt}' +
    '.topic{border:1px solid #d4dee5;border-radius:6px;padding:8px 11px;margin:9px 0 4px;background:#fbfcfd}' +
    '.cardbox{border:1px solid #d4dee5;border-top:none;border-radius:0 0 6px 6px;margin:0 0 4px;padding:8px 11px;background:#fbfcfd}' +
    '.cardbox h3{margin-top:0}' +
    '.tier{display:inline-block;background:var(--accent);color:white;font-size:8.5pt;padding:1px 9px;border-radius:3px;margin-bottom:3px}' +
    '.topic h2{margin-top:3px;border-left-color:var(--accent)}' +
    '.callout{border-left:3px solid #c8d8e2;background:#f2f6f8;padding:4px 9px;margin:5px 0;font-size:9.5pt}' +
    '.callout.warn{border-left-color:#b76a3c;background:#faf1ea}.callout b{display:block;color:#38586c;font-size:8.5pt}' +
    'table.gates{border-collapse:collapse;width:100%;font-size:8.8pt;margin-top:3px}' +
    'table.gates th,table.gates td{border:1px solid #c8d8e2;padding:2.5px 6px;text-align:left;vertical-align:top}' +
    'table.gates th{background:#eef3f6;color:#38586c;white-space:nowrap;font-weight:600}' +
    'td.pass{color:#1c6b48;font-weight:700}td.hold{color:#9a5a2b;font-weight:700}' +
    'ol.reject{padding-left:0;margin:0;list-style:none}' +
    'ol.reject li{border-bottom:1px dashed #d4dee5;padding:4px 0;font-size:9.3pt}' +
    'ol.reject li b{color:#24404f;display:block}' +
    'ol.reject li span{color:#526a7c}' +
    'ol.sources{padding-left:0;margin:0;list-style:none;font-size:8.6pt;color:#42576b}' +
    'ol.sources li{padding:2.5px 0;border-bottom:1px dashed #e2e9ee}' +
    'ol.sources .url{color:#7f93a3;overflow-wrap:anywhere}' +
    '</style>' +
    header +
    '<template id="body">' + funnelHtml + topicsHtml + gapsHtml + rejectedHtml + sourcesHtml + '</template>' +
    '<div id="pages"></div><script>' +
    "function paginate(){var p=document.querySelector('#pages');p.replaceChildren();var total=0,box;function page(){var a=document.createElement('article');a.className='page';a.append(document.querySelector('#head').content.cloneNode(true));box=document.createElement('main');a.append(box);var f=document.createElement('footer');f.textContent='密级：内部 · 99wiki 参谋部 · P.'+(++total)+' · '+new Date().toLocaleDateString('zh-CN');a.append(f);p.append(a)}page();for(const src of document.querySelector('#body').content.children){const item=src.cloneNode(true);box.append(item);if(box.scrollHeight>box.clientHeight+1&&box.childElementCount>1){item.remove();page();box.append(item)}}document.documentElement.dataset.pages=String(total);document.documentElement.dataset.overflow=String([...p.querySelectorAll('main')].some(b=>b.scrollHeight>b.clientHeight+1||b.scrollWidth>b.clientWidth+1))}paginate();document.fonts.ready.then(paginate);" +
    '</script></html>'
  );
}
