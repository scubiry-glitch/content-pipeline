import { visibleFields } from './visibility.js';
import { tokenized } from './projectAgenda.js';
import { meetingHeading, type MeetingClue } from './subjectGrowth.js';
type Scope = { kind: string; name: string; description?: string | null; status: string; id: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const deny = /不涉及|不参与|不属于|不归属|无关|排除|不包括|并非/;
const avoid = /仅提及|备选|举例|例如|比如/;
export const clientActivity = /需求|预期|交付|合作|协调|沟通|授权|承诺|对接/;
export const generic =
  /^(?:技术支持|产品规划|项目管理|数据分析|工作安排|基础设施|业务发展|其他事项|日常工作|对外合作|沟通会议|项目|业务|产品|会议|平台|服务|公司|集团)$/;

// 识别结算业务的不同表述，只对已经明确覆盖资金和分账的项目生效。
function settlementEvidence(heading: string, titles: string[], rows: string[]) {
  const focus = [heading, ...titles].join(' ');
  if (
    !/分佣|佣金分配|垫资|垫款|垫付|调剂|调拨/.test(focus) ||
    /薪酬|工资核算|(?:物资|设备|库存|人员|岗位|人力|货物|资源)(?:调剂|调拨)/.test(focus)
  )
    return false;
  const subject = /分账|结算|资金|佣金|分佣|垫资|调剂|调拨|分润|垫款|垫付|清算/;
  if (rows.some((t) => t.split(',').some((c) => deny.test(c) && subject.test(c)))) return false;
  const evidence = rows.filter((t) => !deny.test(t) && !avoid.test(t));
  const occurrences = (pattern: RegExp) => evidence.filter((t) => pattern.test(t)).length;
  if (occurrences(/合作|代理商|经销商/) < 2) return false;
  if (/分佣|佣金分配/.test(focus))
    return (
      occurrences(/提成|分佣/) >= 3 &&
      occurrences(/(?:贡献|分配|支付|签约|结算).{0,8}佣金|佣金.{0,8}(?:分配|支付|结算)/) > 0
    );
  if (occurrences(/资金/) < 3) return false;
  if (/垫资|垫款|垫付/.test(focus))
    return occurrences(/垫.{0,8}资金|资金.{0,8}垫/) > 0 && occurrences(/筹措|自有资金|资金.{0,5}缺口/) > 0;
  return occurrences(/分成(?!几|两|三|四|五|多|不同|以下)/) >= 3 && occurrences(/投资|利润|收益/) > 0;
}

// Keep title, agenda and repeated speech separate from directory descriptions.
// The replay can then test document length without fabricating descriptions.
export function mentionIndex(heading: string, text: string, agendas: string[]) {
  const body = norm(visibleFields(text));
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
  // 举例仅跳过所在分句。区分“不涉及报告”和“报告不涉及个人信息”。
  const counts = new Map<string, number>();
  const count = (key: string) => {
    if (!body.includes(key)) return 0;
    if (counts.has(key)) return counts.get(key)!;
    let total = 0;
    for (const row of rows) {
      if (!row.includes(key)) continue;
      let positive = false;
      for (const part of row.split(',')) {
        const at = part.lastIndexOf(key);
        if (at < 0) continue;
        if (
          deny.test(part.slice(0, at)) ||
          /无关|排除在外|不参与|不属于|不归属/.test(part.slice(at + key.length))
        ) {
          counts.set(key, 0);
          return 0;
        }
        if (!avoid.test(part)) positive = true;
      }
      if (positive) total++;
    }
    counts.set(key, total);
    return total;
  };
  function client(key: string, inTitle: boolean, inAgenda: boolean) {
    const mentions = count(key);
    if ((inTitle || inAgenda) && mentions >= 3) return true;
    if (mentions < 5) return false;
    return (
      rows.filter((t) => t.includes(key) && !deny.test(t) && !avoid.test(t) && clientActivity.test(t))
        .length >= 2
    );
  }
  return { body, rows, titles, headingTokens, surface, count, client };
}

export function scopeEvidence(m: MeetingClue, agendas: string[], scopes: Scope[]) {
  const heading = norm(meetingHeading(m.title));
  const clients = new Set<string>();
  const projects: (Scope & { technical: boolean; anchored: boolean; settlement: boolean })[] = [];
  if (!heading || deny.test(heading) || avoid.test(heading)) return { clients, projects };
  const { body, rows, titles, headingTokens, surface, count, client } = mentionIndex(
    heading,
    m.text,
    agendas,
  );
  for (const t of rows) {
    if (deny.test(t) || avoid.test(t)) continue;
    for (const hit of t.matchAll(
      /(?:对接|联系|给到|跟|向|和|与|到|给)([\p{Script=Han}]{2,5}?(?:研究院|大学|学院|银行|集团|中心))(?=那边|确认|沟通|合作|提供|协调|对接|一起|提交|获取|$|[\p{P}\s])/gu,
    )) {
      if (!/这个|那个|这些|我们|你们|整个|最后|就是|个人|现在|他们|一个|咱们/.test(hit[1]))
        clients.add(hit[1]);
    }
  }
  const settlementFocus = settlementEvidence(heading, titles, rows);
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
      if (businessPair || sharedProject || client(key, inTitle, inAgenda || publicPartner))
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
    // 仅拆分描述中独立列出的四字对象。两部分须按序在标题出现，正文分别验证。
    const listed = description
      .split(/[、,;:()/\n]/)
      .map((t) => t.trim().replace(/等.*$/, ''))
      .filter(Boolean);
    // 同一议程同时讨论项目列出的两个独有对象，至少一个在标题和正文中均出现。
    const objects = listed
      .map((t) => t.replace(/类.+$/, ''))
      .filter(
        (t) =>
          /^\p{Script=Han}{2,8}$/u.test(t) &&
          !generic.test(t) &&
          !/合作|数据|管理|平台|方案|服务|业务|产品|工作|项目/.test(t) &&
          !scopes.some(
            (other) =>
              other.kind === 'project' && other.id !== s.id && norm(other.description ?? '').includes(t),
          ),
      );
    const agendaPair = objects.some(
      (a) =>
        headingTokens.has(a) &&
        count(a) > 0 &&
        titles.some(
          (t) => t.includes(a) && objects.some((b) => !b.includes(a) && !a.includes(b) && t.includes(b)),
        ),
    );
    const paired = listed.some((term) => {
      if (!/^\p{Script=Han}{4}$/u.test(term) || generic.test(term)) return false;
      const first = term.slice(0, 2),
        last = term.slice(2);
      const at = heading.indexOf(first),
        end = heading.indexOf(last, at + 2);
      return at >= 0 && end >= at + 2 && end - at <= 8 && count(first) >= 3 && count(last) >= 3;
    });
    // 客户不能单独决定项目。要求项目与相关方互相指向，或具体业务也在标题中得到验证。
    const linked = scopes.some((c) => {
      if (c.kind !== 'client' || c.status !== 'active' || !c.description || deny.test(c.description))
        return false;
      const client = norm(c.name),
        detail = norm(c.description);
      if (client.length < 2 || generic.test(client) || !description.includes(client)) return false;
      if (
        scopes.some(
          (other) =>
            other.kind === 'project' && other.id !== s.id && norm(other.description ?? '').includes(client),
        )
      )
        return false;
      if (body.includes(client) && count(client) === 0) return false;
      if (headingTokens.has(client) && detail.includes(key) && count(key) >= 2) return true;
      if (!listed.includes(client) || client.length < 3) return false;
      const service = [...detail.matchAll(/(?=([\p{Script=Han}]{3}))/gu)].some(
        ([, word]) =>
          !client.includes(word) &&
          heading.includes(word) &&
          body.includes(word) &&
          !rows.some((t) => t.includes(word) && deny.test(t)),
      );
      return (
        (count(client) >= 3 && service) ||
        (headingTokens.has(client) &&
          count(client) >= 1 &&
          key.length >= 4 &&
          heading.includes(key.slice(-2)) &&
          count(key.slice(-2)) >= 3)
      );
    });
    const anchored =
      linked ||
      listed.some((t) => t.length >= 3 && !generic.test(t) && headingTokens.has(t) && count(t) >= 3);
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
    const settlement =
      settlementFocus &&
      /资金/.test(description) &&
      /分账|分润/.test(description) &&
      /结算|清算/.test(description);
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
      settlement ||
      compound ||
      linked ||
      paired ||
      agendaPair ||
      shortened ||
      technical ||
      acronym ||
      contextual
    )
      projects.push({ ...s, technical, anchored, settlement });
  }
  return { clients, projects };
}
