import type { Daily, Evidence } from './contracts.js';

const clean = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
const grams = (s: string) => new Set(Array.from({length: Math.max(0, s.length-1)},(_,i)=>s.slice(i,i+2)));
function similarity(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let common=0;
  for (const k of a) if (b.has(k)) common++;
  return 2*common/(a.size+b.size);
}
function describe(title:string, content:string) {
  const head=clean(title.replace(/\s*[-_|｜]\s*[^-|｜_]{1,12}$/, ''));
  const body=clean(content.slice(0,500));
  const raw=content.normalize('NFKC').slice(0,500);
  const numbers=raw.match(/\d+(?:\.\d+)?(?:%|亿|万|家|期|笔|年|月|日|元)?/g)??[];
  const phases=(s:string)=>[...new Set(s.match(/挂牌|成交|流拍|撤回|终止|征求意见|生效|实施|暂停|恢复|下调|上调/g))].sort().join(',');
  const banks=[...new Set(raw.match(/[\u4e00-\u9fff]{1,5}银行/g)??[])].sort().join(',');
  const amounts=[...new Set(raw.match(/\d+(?:\.\d+)?(?:亿元|万元|万亿|%|笔|家|期)/g)??[])];
  return {head,body,banks,amounts,numbers:numbers.join(','),phase:phases(raw),titlePhase:phases(title),h:grams(head),b:grams(body)};
}
type Description=ReturnType<typeof describe>;
function similar(a:Description,b:Description) {
  if (a.banks && b.banks && a.banks!==b.banks) return false;
  if (a.body.length<16 || b.body.length<16 || a.phase!==b.phase || a.numbers!==b.numbers) return false;
  if (a.titlePhase && b.titlePhase && a.titlePhase!==b.titlePhase) return false;
  if (a.body===b.body) return true;
  const score=similarity(a.b,b.b);
  return score>=0.92 || (score>=0.73 && similarity(a.h,b.h)>=0.78);
}

// Only compare to the first member, so weak links cannot chain distinct events together.
export function groupNews(items: Evidence[]) {
  const groups: {anchor:Description; time:number; rows:Evidence[]}[]=[];
  for(const e of items) {
    if (!e.sourceId || e.confidentiality!=='public') continue;
    const current=describe(e.title??'',e.quote??'');
    const time=Date.parse(e.observedAt);
    const existing=groups.find(g=>Math.abs(time-g.time)<=72*3600000 && similar(g.anchor,current));
    if (existing) existing.rows.push(e);
    else groups.push({anchor:current,time,rows:[e]});
  }
  const rank=(e:Evidence)=>e.verification==='verified'?2:e.verification==='single'?1:0;
  return groups.map(g=>g.rows.sort((a,b)=>rank(b)-rank(a)));
}

export function eventContext(items: Evidence[]) {
  return groupNews(items).filter(g=>g.length>1).map(g=>g.map(e=>e.id));
}

export function trackDaily(d: Daily, previous: string[]): Daily {
  const past=previous.map(s=>describe('',s));
  const tracking:Daily['sections'][number]={title:'持续追踪（前期已报）',items:[]};
  const updated:typeof tracking={title:'追踪更新（有新增信息）',items:[]};
  const sections:Daily['sections']=[];
  const selected:{description:Description;item:typeof tracking.items[number]}[]=[];
  for (const section of d.sections) {
    const items:typeof tracking.items=[];
    for (const raw of section.items) {
      const description=describe(raw.title,raw.fact);
      const existing=selected.find(x=>similar(x.description,description));
      if (existing) {
        existing.item.evidenceIds=[...new Set([...existing.item.evidenceIds,...raw.evidenceIds])];
        continue;
      }
      const item={...raw};
      selected.push({description,item});
      if (past.some(p=>similar(p,description))) tracking.items.push(item);
      else if (past.some(p=>p.phase && p.phase===description.phase &&
        (!p.banks || !description.banks || p.banks===description.banks) &&
        p.amounts.filter(v=>description.amounts.includes(v)).length>=2 &&
        description.numbers!==p.numbers && similarity(p.b,description.b)>=0.42))
        updated.items.push(item);
      else items.push(item);
    }
    if (items.length) sections.push({...section,items});
  }
  if (updated.items.length) sections.push(updated);
  if (tracking.items.length) sections.push(tracking);
  return {...d,sections};
}
