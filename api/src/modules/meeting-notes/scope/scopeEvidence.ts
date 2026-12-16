import { tokenized } from './projectAgenda.js';
import { meetingHeading, type MeetingClue } from './subjectGrowth.js';
type Scope = { kind: string; name: string; description?: string | null; status: string; id: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const deny = /不涉及|不参与|不属于|不归属|无关|排除|不包括|并非/;
const avoid = /仅提及|备选|举例|例如|比如/;
const generic =
  /^(?:技术支持|产品规划|项目管理|数据分析|工作安排|基础设施|业务发展|其他事项|日常工作|对外合作|沟通会议|项目|业务|产品|会议|平台|服务|公司|集团)$/;

export function scopeEvidence(m: MeetingClue, agendas: string[], scopes: Scope[]) {
  const heading = norm(meetingHeading(m.title));
  const clients = new Set<string>();
  const projects: (Scope & { technical: boolean })[] = [];
  if (!heading || deny.test(heading) || avoid.test(heading)) return { clients, projects };
  const body = norm(m.text.replace(/<!--[\s\S]*?-->/g, ''));
  const rows = [
    ...new Set(
      body
        .split(/[。!?;\n]/)
        .map((t) => t.trim())
        .filter((t) => t && t !== heading),
    ),
  ];
  const titles = [...new Set(agendas.map(norm).filter((t) => !deny.test(t) && !avoid.test(t)))];
  const headingTokens = tokenized(heading);
  const surface = [heading, ...titles].join(' ');
  const count = (key: string) => {
    if (!body.includes(key)) return 0;
    const found = rows.filter((t) => t.includes(key));
    if (found.some((t) => deny.test(t))) return 0;
    return found.filter((t) => !avoid.test(t) && !deny.test(t)).length;
  };
  for (const t of rows) {
    if (deny.test(t) || avoid.test(t)) continue;
    for (const hit of t.matchAll(
      /(?:对接|联系|给到|跟|向|和|与|到|给)([\p{Script=Han}]{2,5}?(?:研究院|大学|学院|银行|集团|中心))(?=那边|确认|沟通|合作|提供|协调|对接|一起|提交|获取|$|[\p{P}\s])/gu,
    )) {
      if (!/这个|那个|这些|我们|你们|整个|最后|就是|个人|现在|他们|一个|咱们/.test(hit[1])) clients.add(hit[1]);
    }
  }
  for (const s of scopes) {
    const key = norm(s.name);
    if (key.length < 2 || generic.test(key)) continue;
    const description = norm(s.description ?? '');
    const inTitle = headingTokens.has(key);
    const inAgenda = titles.some((t) => t.includes(key));
    if (s.kind === 'client') {
      if (!description || s.status !== 'active') continue;
      // 只对已有集团还原简称。需要明确自称或提取出的品牌项目多次出现。
      if (key.endsWith('集团') && key.length >= 4) {
        const brand = key.slice(0, -2);
        const ownsProduct = m.names.some(
          (n) =>
            n.kind === 'project' &&
            norm(n.name).startsWith(brand) &&
            norm(n.name) !== brand &&
            count(norm(n.name)) >= 3,
        );
        if (
          !generic.test(brand) &&
          count(brand) >= 3 &&
          (ownsProduct || rows.some((t) => !avoid.test(t) && !deny.test(t) && t.includes('我们' + brand)))
        )
          clients.add(s.name);
      }
      const activity = rows.filter(
        (t) =>
          t.includes(key) &&
          !deny.test(t) &&
          !avoid.test(t) &&
          /需求|预期|交付|合作|协调|沟通|授权|承诺|对接/.test(t),
      );
      const publicPartner = key === '政府' && /与.{1,6}(?:局|厅|委)沟通/.test(heading);
      const businessPair =
        /对接|合作|签约/.test(heading) &&
        [...description.matchAll(/(?=([\p{Script=Han}]{2})([\p{Script=Han}]{2}))/gu)].some(
          ([, a, b]) =>
            a !== b &&
            !generic.test(a) &&
            !generic.test(b) &&
            heading.includes(b + a) &&
            count(a) >= 3 &&
            count(b) >= 3 &&
            !scopes.some((other) => other.id !== s.id && norm(other.description ?? '').includes(a + b)),
        );
      const sharedProject =
        inTitle &&
        scopes.some(
          (p) =>
            p.kind === 'project' &&
            p.status === 'active' &&
            description.includes(norm(p.name)) &&
            !generic.test(norm(p.name)) &&
            count(norm(p.name)) >= 2 &&
            !rows.some((t) => t.includes(key) && deny.test(t)),
        );
      if (
        businessPair ||
        sharedProject ||
        ((inTitle || inAgenda || publicPartner) && count(key) >= 3) ||
        (activity.length >= 2 && count(key) >= 5)
      )
        clients.add(s.name);
      continue;
    }
    if (!description || deny.test(description) || rows.some((t) => t.includes(key) && deny.test(t))) continue;

    const phrases = new Set<string>();
    for (const v of description.match(/[\p{Script=Han}]{3,}/gu) ?? []) {
      const words = tokenized(v);
      for (let i = 0; i <= v.length - 3; i++) {
        const k = v.slice(i, i + 3);
        if (
          words.has(k) &&
          surface.includes(k) &&
          !generic.test(k) &&
          !/项目|产品|工作|管理|技术|支持|业务|方案|服务|基础|设施/.test(k)
        )
          phrases.add(k);
      }
    }
    const role = m.names.some(
      (n) => n.kind === 'project' && norm(n.name).includes(key) && body.includes(norm(n.name)),
    );
    const compound = (description.match(/[\p{Script=Han}]{4,}/gu) ?? []).some((v) => {
      for (let i = 0; i <= v.length - 4; i++) {
        const part = v.slice(i, i + 4);
        if (
          /产品|工作|管理|技术|支持|业务|方案|服务|基础|设施/.test(part) ||
          generic.test(part) ||
          !heading.includes(part)
        )
          continue;
        if (count(part.slice(0, 2)) >= 3 && count(part.slice(2)) >= 3) return true;
      }
      return false;
    });
    const suffix = key.slice(-2);
    const shortened =
      key.length >= 4 &&
      description.includes(suffix) &&
      !/(产品|合作|系统|平台|服务|项目|业务|管理|运营|技术|方案|数据|工作|服务)/.test(suffix) &&
      titles.some((t) => t.startsWith(suffix)) &&
      count(suffix) >= 4 &&
      count(key.slice(0, -2)) >= 3;
    const acronym = (description.match(/[a-z]{3,}/g) ?? []).some(
      (k) => titles.filter((t) => t.includes(k)).length >= 2 && count(k) >= 3,
    );
    const technical = [...description.matchAll(/([a-z]{3,})([\p{Script=Han}]{2})/gu)].some(
      ([, term, action]) =>
        !generic.test(action) &&
        titles.some((t) => t.includes(action)) &&
        count(term) >= 3 &&
        !scopes.some((other) => other.id !== s.id && norm(other.description ?? '').includes(term)),
    );
    const contextual =
      key.length >= 2 &&
      count(key) >= 3 &&
      [...segmenter.segment(description)].some(
        (w) =>
          w.isWordLike &&
          w.segment.length >= 2 &&
          !generic.test(w.segment) &&
          !key.includes(w.segment) &&
          heading.includes(w.segment) &&
          count(w.segment) >= 3,
      );
    if (
      ((inTitle || role) && count(key) >= 3) ||
      [...phrases].some((k) => count(k) >= 3) ||
      compound ||
      shortened ||
      technical ||
      acronym ||
      contextual
    )
      projects.push({ ...s, technical });
  }
  return { clients, projects };
}
