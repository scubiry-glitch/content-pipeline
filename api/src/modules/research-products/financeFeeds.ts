import Parser from 'rss-parser';
import type { EvidenceEntry } from './contracts.js';
import type { Run, Tx } from './store.js';

import { logger } from '../../db/logger.js';

const sources = [
  { name: '马上消费金融', url: 'https://www.msxf.com/services/front/news/listnewsbyyear?serachYear=&page=0&size=20&cat_code=ZYGG_NEW', format: 'msxf' },
  { name: '兴业银行信用卡中心', url: 'https://creditcard.cib.com.cn/news/notice/', format: 'cib' },
  { name: '中信银行信用卡中心', url: 'https://main.citiccardcdn.citicbank.com/gonggao/', format: 'citic' },
  { name: '移动支付网', url: 'https://www.mpaypass.com.cn/news/', format: 'pay' },
  { name: '移动支付网', url: 'https://www.mpaypass.com.cn/bank.html', format: 'pay' },
  { name: '中国人民银行', url: 'https://www.pbc.gov.cn/goutongjiaoliu/113456/113469/index.html', format: 'pbc' },
  { name: '中国银行银行卡公告', url: 'https://www.boc.cn/bcservice/bi2/', format: 'boc' },
  { name: '中新网财经', url: 'https://www.chinanews.com.cn/rss/finance.xml', format: 'rss' },
  { name: '香港金融管理局', url: 'https://www.hkma.gov.hk/chi/other-information/rss/rss_press-release.xml', format: 'rss' },
] as const;
type Source = typeof sources[number];
type Reader = (url: string) => Promise<string>;
type Item = { entry: EvidenceEntry; publication: { url: string; publisher: string; publishedAt: string; content: string } };
type Listing = { url: string; title: string; date: string; description?: string; body?: string };
const consumer = /消费金融|消费贷|消费信贷|信用卡|银行卡|持卡人|金融消保|金融消费者|消費者保障|催收|个人贷款|个人信贷|個人貸款|個人信貸|信用貸款|信用咭|收单|收單|银联|銀聯|二维码支付|二維碼支付|零售支付|反诈|詐騙/;
const market = /银行|銀行|金融|货币|貨幣|央行|人民币|人民幣|汇率|外匯|逆回购|融资|融資|信贷|贷款|经济数据|经济运行|经济工作会议|国民经济|宏观经济|消费税|支付|利率|理财|基金|存款|外汇|金管局|按揭|债券|财政|保险|征信/;
const feedNames = ['公开订阅 · 银行与金融','公开订阅 · 消费信贷'];

function classify(origin: string, title: string, summary: string) {
  if (['马上消费金融','兴业银行信用卡中心','中信银行信用卡中心','中国银行银行卡公告'].includes(origin) || consumer.test(title) ||
      (origin === '中新网财经' && consumer.test(summary))) return feedNames[1];
  if (origin === '中国人民银行' || market.test(title)) return feedNames[0];
}

// 已入库的旧分类也需复核，避免泛消费和市场结算进入消金日报。
export function eligibleFeed(kind: Run['kind'], entry: Pick<EvidenceEntry,'channel'|'origin'|'title'|'quote'>) {
  if (!feedNames.includes(entry.channel)) return true;
  const channel = classify(entry.origin, entry.title, entry.quote);
  return !!channel && feedChannels(kind, true).includes(channel);
}

export function financeChannels(kind: Run['kind'], enabled = false) {
  if (!enabled || kind === 'study') return [];
  return kind === 'daily'
    ? ['消费金融公司 个人不良贷款 转让 成交 公告','信用卡 权益调整 收费 公告','金融消费者保护 处罚 通报']
    : ['商业银行 零售 存款利率 调整','银行理财 净值 赎回 规模','金融科技 银行 支付 风险管理','商业银行 监管 政策 发布'];
}
export function feedChannels(kind: Run['kind'], enabled = false) {
  if (!enabled || kind === 'study') return [];
  return kind === 'daily' ? feedNames.slice(1) : feedNames;
}

async function readPublic(url: string) {
  const response = await fetch(url, { redirect:'error', signal:AbortSignal.timeout(9000) });
  if (!response.ok || !response.body) throw Error('订阅源请求失败');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, out = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 2_000_000) throw Error('订阅源超出大小限制');
      out += decoder.decode(chunk.value,{stream:true});
    }
  } finally { await reader.cancel(); }
  return out + decoder.decode();
}
const plain = (s:string) => s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ')
  .replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();

async function listings(source:Source, text:string):Promise<Listing[]> {
  if (source.format==='msxf') {
    const rows=JSON.parse(text).content;
    if (!Array.isArray(rows)) throw Error('公告目录结构异常');
    return rows.flatMap(row=>{
      if (row?.display!==1 || row.cat_code!=='ZYGG_NEW' || !Number.isSafeInteger(row.id) || row.id<=0 ||
          typeof row.title!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.news_create_time)) return [];
      return [{url:'/news/xwxq/'+row.id,title:row.title,date:row.news_create_time+'T23:59:59+08:00',
        body:typeof row.content==='string'?plain(row.content):''}];
    });
  }
  if (source.format==='rss') {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('不支持的 XML 声明');
    const parsed=await new Parser().parseString(text);
    return parsed.items.slice(0,80).map(x=>({url:x.link??'', title:x.title??'',date:x.isoDate??'', description:x.contentSnippet}));
  }
  if (source.format==='pay') {
    const links=text.matchAll(/<h3 class="pl-title">\s*<a href="([^"]+)"[^>]*>([^]*?)<\/a>/gi);
    return Array.from(links, m=>({url:m[1],title:plain(m[2]),date:''}));
  }
  const rows=text.match(source.format==='pbc'?/<td\b[^>]*>[^]*?<\/td>/gi:/<li\b[^>]*>[^]*?<\/li>/gi)??[];
  return rows.flatMap(row=>{
    const anchor=row.match(/<a\b[^>]*?href=["']([^"']+)["'][^>]*>([^]*?)<\/a>/i);
    const date=source.format==='citic'
      ? row.match(/<dd>\s*\((\d{4}-\d{2}-\d{2})\)/i)?.[1]
      : row.match(/<span[^>]*>\s*\[?\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
    // Lists with day precision become eligible only after the entire Shanghai day.
    return anchor && date ? [{url:anchor[1],title:plain(anchor[2]),date:date+'T23:59:59+08:00'}] : [];
  });
}
function allowed(source:Source, path:string) {
  if (!path) return;
  try {
    const url=new URL(path,source.url);
    if (url.origin!==new URL(source.url).origin || url.username || url.password || url.search) return;
    if (source.format==='pbc' && !/^\/goutongjiaoliu\/113456\/113469\/\d+\/index\.html$/.test(url.pathname)) return;
    if (source.format==='boc' && !/^\/bcservice\/bi2\/\d+\/t\d+_\d+\.html$/.test(url.pathname)) return;
    if (source.format==='cib' && !/^\/news\/notice\/\d{4}\/\d{8}(?:_\d+)?\.html$/.test(url.pathname)) return;
    if (source.format==='citic' && !/^\/gonggao\/news_\d{6}(?:_\d+)?\.shtml$/.test(url.pathname)) return;
    if (source.format==='pay' && !/^\/news\/\d{6}\/\d{8}\.html$/.test(url.pathname)) return;
    url.hash='';
    return url.href;
  } catch { return; }
}
function noticeBody(format:Source['format'], html:string) {
  const selector={
    pbc:/<div[^>]*id=["']zoom["'][^>]*>([^]*?)<\/div>/i,
    boc:/<div class=["']trs_editor_view[^>]*>([^]*?)<\/div>/i,
    cib:/<div class="pd20">([^]*?)<\/div>/i,
    citic:/<div[^>]*id="list-detail"[^>]*>([^]*?)<div class="gg_page_btn"/i,
  };
  if (format==='rss' || format==='pay' || format==='msxf') return '';
  return plain(html.match(selector[format])?.[1]??'');
}

// 媒体目录只有日期，文章 URL 中的数字也不是发布时间。
async function paymentStory(url:string, title:string, read:Reader, now:Date):Promise<Item|undefined> {
  const html=await read(url);
  const stamp=html.match(/<meta property="article:published_time" content="([^"]+)"/i)?.[1];
  if (!stamp || !/(Z|[+-]\d\d:\d\d)$/.test(stamp) || !Number.isFinite(Date.parse(stamp))) throw Error('缺发布时间');
  const age=now.getTime()-Date.parse(stamp);
  if (age<0 || age>7*86400000) return;
  const body=html.match(/<div[^>]*id="artBody"[^>]*>([^]*?)<\/div>\s*<!--\s*免责/i)?.[1];
  const content=plain(body??'').slice(0,200000);
  if (!content) throw Error('缺正文');
  const publishedAt=new Date(stamp).toISOString();
  return {publication:{url,publisher:'移动支付网',publishedAt,content},
    entry:{title,quote:content.slice(0,4000),origin:'移动支付网',observedAt:publishedAt,
      channel:feedNames[1],confidentiality:'public',verification:'pending',
      locator:'行业媒体正文（待核对原始来源）',figure:'',basis:''}};
}

export async function scanFeeds(now:Date, read:Reader=readPublic) {
  const items: Item[] = [], gaps:string[]=[];
  const seenStories=new Set<string>();
  await Promise.all(sources.map(async source=>{
    try {
      const rows=await listings(source,await read(source.url));
      if (!rows.length) throw Error('未识别公告目录');
      let details=0;
      for (const row of rows) {
        const url=allowed(source,row.url);
        const age=now.getTime()-Date.parse(row.date);
        const title=plain(row.title).slice(0,500);
        if (!url || !title) continue;
        if (source.format==='pay') {
          if (!consumer.test(title) || /招聘|招标|中标|采购|供应商征集/.test(title) || seenStories.has(url)) continue;
          if (details++>=6) break;
          seenStories.add(url);
          try {
            const story=await paymentStory(url,title,read,now);
            if (story) items.push(story);
          } catch { gaps.push(source.name+'正文或发布时间未取得'); }
          continue;
        }
        if (!Number.isFinite(age) || age<0 || age>7*86400000) continue;
        const channel=classify(source.name,title,plain(row.description??'').slice(0,4000));
        if (!channel) continue;
        let body=row.body??'';
        if (source.format!=='rss' && source.format!=='msxf' && details++<6) {
          try {
            body=noticeBody(source.format,await read(url));
            if (!body) gaps.push(source.name+'正文未取得');
          } catch { gaps.push(source.name+'正文未取得'); }
        }
        const content=(body || plain(row.description??'') || title).slice(0,200000);
        const publishedAt=new Date(row.date).toISOString();
        items.push({publication:{url,publisher:source.name,publishedAt,content},
          entry:{title,quote:content.slice(0,4000),origin:source.name,observedAt:publishedAt,
            channel,confidentiality:'public',
            verification:body?'single':'pending',locator:body?'官方公告正文（日级日期）':row.description?'订阅摘要':'公告目录标题',
            figure:'',basis:''}});
      }
    } catch { gaps.push(source.name+'订阅不可用'); }
  }));
  return {items,gaps:[...new Set(gaps)]};
}

export function createFeedPoller() {
  const next=new Map<string,number>();
  return async (tx:Tx,ws:string,now:Date,scan=scanFeeds)=>{
    if ((next.get(ws)??0)>now.getTime()) return;
    const enabled = async () => (await tx(ws,db=>db.query(
      `SELECT product FROM research_products WHERE workspace_id=$1 AND config->>'enabled'='true'
       AND config->>'financeFeeds'='true' AND config->>'scheduledAt' IS NOT NULL`,[ws]))).rows;
    next.set(ws,now.getTime()+60000);
    if (!(await enabled()).length) return;
    const {items,gaps}=await scan(now);
    const products=await enabled();
    const channels=new Set(products.flatMap(p=>feedChannels(p.product==='learning'?'topics':'daily',true)));
    const { saveEvidence } = await import('./store.js');
    for (const item of items) {
      if (channels.has(item.entry.channel)) await tx(ws,db=>saveEvidence(db,ws,item));
    }
    if (gaps.length) logger.warn('[研究产品] 公开订阅',gaps.join('、'));
    next.set(ws,now.getTime()+ (gaps.length ? 10 : 30)*60000);
  };
}
