import type { MomentDraft, MomentSource } from './types.js';

// 摘录保留标点与说话轮次，且必须是原文的精确子串。短笺只提出读法或问题，不补写事实、因果或人名。
type Note = Pick<MomentDraft, 'kind' | 'title' | 'body'>;
type Reading = {
  match: RegExp;
  maxHit?: number;
  guard?: (norm: string) => boolean;
  bonus?: (norm: string) => number;
  note: (hit: string, norm: string) => Note;
};

const glimmerNoise =
  /阳光(?:融资|信贷|贷款|食堂|政务|采购|保险|理财|招采)|掌声欢迎|热烈掌声|灯光秀|打卡|光线追踪|[\p{Unified_Ideograph}]{2,6}(?:苑|大厦|小区|花园)|曝光|等距视角|低多边形|3D|生图|提示词|渲染|像素|亿元|万元|利率报到|股票代码/iu;
const highlightNegative =
  /没有|未能|并未|尚未|仍未|待明确|待定|待确认|拟|将于|初步规划|目前处于|准备阶段|如果|希望|计划|预计|争取|能否|是否|[?？]/u;
const bureaucratic = /先(?:核清|通读|梳理|收集|汇总|报送).{2,24}再(?:选择|按本|开展|推进|上报)/u;

// 先选高辨识度细节、边界论断与时间对账信号；同类候选优先选干净完整、适合独立阅读的一句。
const readings: Reading[] = [
  {
    match: /[零一二三四五六七八九十百两半\d]+(?:分钟|小时|天|周)(?=.{0,5}留给)/u,
    maxHit: 12,
    note: (hit) => ({
      kind: 'highlight',
      title: '留出来的' + hit,
      body: '一张日程表上，最容易被挤掉的，往往就是这' + hit + '。下次还想把它留给谁？',
    }),
  },
  {
    match: /第二(?=.{1,28}第二)/u,
    maxHit: 12,
    // 「第二主卡」「第二张年费」是序数，不是两次落子；只有「第二个 / 第二次 / 第二间」这类量词才是。
    guard: (norm) => !/第三个|第四个|不也是|第[一二三四五六七八九十]+季度/u.test(norm) && !/第二(?![个次间遍步轮天周句声眼面站家份封本页行字章节幕场所遍])[\p{Unified_Ideograph}]/u.test(norm),
    note: () => ({
      kind: 'echo',
      title: '两个「第二」',
      body: '读到第二个「第二」，再折回去看第一个。两件事的先后，藏着怎样的取舍？',
    }),
  },
  {
    match:
      /(?:下次|下一次|明年|明天|来年|下周|下个月|[一二三四五六七八九十两半\d]+(?:天|周|年|个月)后)(?=.{0,18}(?:再看|记得|别忘|回(?:头|来)(?=.{0,6}(?:再)?(?:看|读))|重读|写给|试着|再问|再来))/u,
    maxHit: 12,
    note: (hit) => ({
      kind: 'letter',
      title: '写给' + hit + '的你',
      body: '重读这句话时，先别急着往下翻。' + hit + '，你最想把哪一点变化写回来？哪怕只有一行。',
    }),
  },
  {
    match:
      /证伪条件[:：]|则本文.{1,18}判断错|未来不是.{2,28}而是.{4,42}(?:优势|胜出|留存)|时刻准备迎接变化/u,
    maxHit: 80,
    guard: (norm) => !cutOff(norm),
    note: () => ({
      kind: 'letter',
      title: '留待时间对账',
      body: '把今天的判断封存起来。等走到验证节点再拆开对照，哪条假设立住了，哪条该亲手修正？',
    }),
  },
  {
    match:
      /可以执行[，,]但不能成为|只有.{4,42}才称得上.{2,16}[；;，,]否则只是|谁没.{2,10}[，,]谁才是真正的|害怕被.{1,12}替代[，,]本质是因为|容忍.{2,16}[，,]不接受|是.{2,12}的结果[，,]?不是手段|不是农场[—\-]+不用急着/u,
    maxHit: 90,
    bonus: () => 1.2,
    note: () => ({
      kind: 'echo',
      title: '立住的边界',
      body: '一句话把模糊的地带切出了清晰的棱角。拿它去量眼下的事，哪一步最该守住分寸？',
    }),
  },
  {
    match:
      /不抢戏但永远在|一起坚持了\s*[零一二三四五六七八九十百\d]+\s*天|两人一起登顶|只凭运气[，,]?可不容易|家里最大的一笔决定|不是带看[，,]是做诊断/u,
    maxHit: 32,
    bonus: () => 0.8,
    note: () => ({
      kind: 'glimmer',
      title: '细处的一束光',
      body: '宏大的结论之外，真正让人记住的往往是这一处具体的落点。再读一遍，最触动你的是哪个词？',
    }),
  },
  {
    match:
      /光(?=.{0,8}(?:照|落|洒|透|移|斜))|阳光|日光|灯光|树影|晚霞|晨光|一盏灯|一杯[茶水]|笑声|掌声|松了[一口]+气|露出笑|轻声|笑了|停顿了|沉默了/u,
    maxHit: 12,
    // A glimmer is a scene, not a market report: no institutions, no figures, at most one enumeration.
    guard: (norm) =>
      !glimmerNoise.test(norm) && !/[\p{Unified_Ideograph}]{1,6}(?:部门|企业|项目|市场|政策|行业)|同比|增长|[%％]|\d{2,}/u.test(norm) &&
      (norm.match(/、/gu)?.length ?? 0) <= 1,
    note: (hit) => ({
      kind: 'glimmer',
      title: /了$|轻声/u.test(hit) ? '停在这一刻' : '那一刻的' + hit,
      body:
        '如果只记结论，这一笔很容易被略过。再读一遍，' +
        (/光|影|灯|霞/u.test(hit) ? '试着想一想，当时的光落在哪里。' : '你还记得那一刻身边有什么声音吗？'),
    }),
  },
  {
    match:
      /终于(?:等到|做到|完成|解决|达成|通过|找到|成功|实现|能)|首次(?:完成|实现|突破|达成|通过|成功|省级立法)|第一次(?:做到|成功|完成|收到|实现|独立)|由.{2,14}转为直接运营|真正的时机窗口是.{2,20}[，,]不是|达成一致|如期交付|提前完成|正式上线|顺利通过|下轮再加/u,
    maxHit: 36,
    guard: (norm) => norm.length >= 14 && !highlightNegative.test(norm),
    note: (hit) => ({
      kind: 'highlight',
      title: /第一次|首次/u.test(hit) ? '第一次，值得记下' : '往前走了一步',
      body: '把这一句单独留出来。回头看，是哪一个小小的动作，让事情从那时起有了变化？',
    }),
  },
  {
    match:
      /(?:从来|根本)?不是(?=.{1,42}而是)|并非(?=.{1,42}而是)|不在于(?=.{1,36}而在于)|不该再当(?=.{1,24}而要当)|不再是(?=.{1,24}而是)/u,
    maxHit: 16,
    guard: (norm) => !/(?:而是|而在于|而要当)[^。！？!?…”」』]*$/u.test(norm),
    bonus: (norm) =>
      (/本质|真正|放大|重构|入口|诊断|忠实|履约|授权|信任|跳跃|长期/u.test(norm) ? 1.1 : 0) +
      (bureaucratic.test(norm) ? -1.5 : 0),
    note: (_hit, norm) =>
      /本质|忠实|放大|跳跃/u.test(norm)
        ? {
            kind: 'echo',
            title: '看清底牌',
            body: '把表象轻轻拨开，底下露出来的是真正起作用的逻辑。换这个视角再看，手头的题会怎么解？',
          }
        : /从来|不再是|不该再当/u.test(norm)
          ? {
              kind: 'echo',
              title: '换一道锚点',
              body: '旧的习惯说法被轻轻划掉，新的锚点落在了后半句。若按后半句重排优先级，第一步先改什么？',
            }
          : {
              kind: 'echo',
              title: '一念之辨',
              body: '前一半是容易滑过去的惯性，后一半才是真正的落点。对照眼下，我们停在哪一边？',
            },
  },
  {
    match: /与其(?=.{1,36}不如)|宁可(?=.{1,36}也)|从来在落地[，,]规划只是开头|先(?=.{2,32}[，,]再)/u,
    maxHit: 24,
    guard: (norm) => /[。！？…”」』）)]$/u.test(norm),
    bonus: (norm) => (bureaucratic.test(norm) ? -2 : 0),
    note: () => ({
      kind: 'echo',
      title: '取舍的次序',
      body: '先后之间藏着真正的轻重。如果只能先保住前半步，眼下最该放下哪一件？',
    }),
  },
  {
    match:
      /凭什么.{6,48}[？?]|在找规律.{1,20}还是.{2,20}[？?]|真正(?:重要|在意|想要|需要|不可替代).{0,24}[？?]?|衡量.{2,18}是否真的.{2,18}而不是|最怕|最难的|忘不了|一直记得|有没有想过/u,
    maxHit: 64,
    note: () => ({
      kind: 'echo',
      title: '留给自己的追问',
      body: '好问题比现成结论更耐读。合上这一页之前，不妨先用一句话试着回答它。',
    }),
  },
  {
    match: /写给.{0,6}自己|希望自己|提醒自己|别忘了|记得给|给未来|回头看|如果重来|下次我会/u,
    maxHit: 16,
    note: () => ({
      kind: 'letter',
      title: '寄给日后重读的你',
      body: '把这句话寄到下一次翻开这页的时候。那时的你，还愿意照着今天的想法试一试吗？',
    }),
  },
];

const hardReject =
  /https?:|www\.|@|<[^>]+>|!\[[^\]]*\]\(|[/\\](?:root|Users|var|tmp)[/\\]|99wiki[/\\]|INDEX\s*#\d|[|{}]|说话人\s*\d|\[\d{1,2}:\d{2}(?::\d{2})?\]|\(\d{1,2}:\d{2}(?::\d{2})?\)|→|⇒|^\p{L}[\p{L}\p{N}·]{0,15}(?:\([^)\n]{0,24}\)){1,3}\s*[:：]|这个这个|(?:这个|那个){2,}|对对对|呃.{0,8}呃|题外话|玩一圈|归档于|接手后应|详见附件|请查收|以下简称|股票代码|\*\*|\\n|\u0000|`|[◆■►✦✓]|翻船|淹死|毒死|遇难|遗体|跳楼|自杀|见各章|见附录/iu;
const truncatedTail = /[；;]\s*(?:同时|另外|此外|并且|而且|其中|后续|已请|详见)[^。！？!?]*$/u;
const chatterCount = (norm: string) => (norm.match(/然后|就是|其实|的话|嘛|呢|那么|那个|对吧/gu)?.length ?? 0);
// Five or more commas before any full stop, or an immediately repeated 2-8 character phrase, marks pasted ASR
// transcript rather than a written sentence.
// A conversational opener plus two or more spoken-register words marks pasted meeting transcript.
const spoken = (norm: string) =>
  /^(?:应该|那么|那么就是|然后|就是|我觉得|咱们|这个|那个|反正|好吧)/u.test(norm) &&
  (norm.match(/我觉得|咱们|聊|搞|弄|干明白|弄明白|咋|啥|吧/gu)?.length ?? 0) >= 2;
const runOn = (norm: string) =>
  /,[^。!??]*,[^。!??]*,[^。!??]*,[^。!??]*,[^。!??]*,/u.test(norm) || /([\p{Unified_Ideograph}]{2,8})\1/u.test(norm);

/** 仅通过索引切片剥离行首项目符号与标签，确保返回字符串永远是原文的精确连续子串 */
// A PDF line that ends without a full stop in the middle of a sentence, or whose first clause is a stray
// character left over from the previous line, is a fragment rather than a sentence.
// 「…则本文判断错」 states a falsification condition and legitimately ends without a full stop.
const cutOff = (norm: string) => !/[。！？!?”』）)]$|(?:判断错|不成立)$/u.test(norm);
// norm is NFKC, so a full-width comma arrives as ",".
// 「决，理由是…」「个部门的，应…」 begin with a stray fragment of the previous PDF line; short openers
// (「因此，」「只凭运气，」) are a legitimate first clause.
// Code identifiers, file extensions and build-tool vocabulary belong to engineering notes, not to a sentence worth
// keeping. hardReject is case-insensitive, so these live apart from it to tell `base_prompt` from `Token`.
const engineering =
  /[A-Za-z]+_[A-Za-z]+|\b[a-z]+[A-Z][A-Za-z]+\b|\.(?:html|pdf|md|ts|json)\b|\bDOM\b|\bCLI\b|\bWAF\b|\bAPI\b|\bUE\b|preflight|build[A-Z]|\bHTML\b|\bLLM\b/u;
const strayHead = (norm: string) => /^[^，,。！？][，,]|^[^，,。！？]{1,4}的[，,]/u.test(norm);
// Two or more spaces inside Chinese text mark a table cell or a heading skeleton.
const spacedFragment = (norm: string) => (norm.match(/\p{Unified_Ideograph} \p{Unified_Ideograph}/gu) ?? []).length >= 2;
const doubled = (norm: string) => (norm.match(/([\p{Unified_Ideograph}])\1/gu)?.length ?? 0) >= 3;
// 「阅读结论：」「①【反常识】」「9.3 / 10 · 结论：」 are the document's labels, not the sentence.
const genericLabel =
  /^(?:\d?【[^】\n]{1,8}】\s*[:：]?|[\p{Unified_Ideograph}A-Za-z0-9 .·/\-—]{2,14}?[:：])\s*/u;
const stripGenericLabel = (norm: string) => {
  let out = norm;
  for (let i = 0; i < 2; i++) {
    const hit = genericLabel.exec(out);
    if (!hit || out.length - hit[0].length < 16) break;
    out = out.slice(hit[0].length);
  }
  return out;
};

function extractCleanQuoteSlice(rawLine: string): string | null {
  if (/^\s*#{1,6}\s/u.test(rawLine) || /^\s*P\d+\s/iu.test(rawLine)) return null;
  let start = 0;
  let end = rawLine.length;
  while (start < end && /\s/u.test(rawLine[start])) start++;
  while (end > start && /\s/u.test(rawLine[end - 1])) end--;
  if (end - start < 9) return null;

  const prefixNorm = rawLine.slice(start, Math.min(end, start + 28)).normalize('NFKC');
  const bulletMatch = /^(?:[>\-*•●▪]+\s*|\d{1,2}[.、）)]\s*|[（(]\d{1,2}[)）]\s*|[一二三四五六七八九十]{1,3}\s+|\d{1,2}[\p{Unified_Ideograph}]{0,10}[:：]\s*)+/u.exec(prefixNorm);
  if (bulletMatch && bulletMatch[0].length < end - start) {
    start += bulletMatch[0].length;
  }
  const afterBulletNorm = rawLine.slice(start, Math.min(end, start + 24)).normalize('NFKC');
  const labelMatch =
    /^(?:\*\*\s*)?(?:核心判断|总判断|战略判断|补充判断|核心观点|核心论点|核心结论|核心战略方向|对AI替代的观点|一句话)\s*(?:[（(][^）)]{1,8}[)）])?\s*[:：]\s*(?:\*\*\s*)?/u.exec(
      afterBulletNorm,
    );
  if (labelMatch && labelMatch[0].length < end - start) {
    start += labelMatch[0].length;
  }
  if (rawLine.slice(start, start + 2) === '**' && rawLine.slice(end - 2, end) === '**' && end - start > 12) {
    start += 2;
    end -= 2;
  } else if (rawLine.slice(end - 2, end) === '**' && !rawLine.slice(start, end - 2).includes('**')) {
    end -= 2;
  }
  while (start < end && /\s/u.test(rawLine[start])) start++;
  while (end > start && /\s/u.test(rawLine[end - 1])) end--;
  const quote = rawLine.slice(start, end);
  return quote;
}

const CJK_SUPP_MAP: Readonly<Record<string, string>> = Object.freeze({
  '⺂': '乛', '⺇': '几', '⺞': '歹', '⺟': '母', '⺠': '民', '⺡': '氵', '⺰': '纟',
  '⻁': '虎', '⻄': '西', '⻅': '见', '⻆': '角', '⻈': '讠', '⻉': '贝', '⻋': '车',
  '⻓': '长', '⻔': '门', '⻘': '青', '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食',
  '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻨': '麦', '⻩': '黄',
  '⻬': '齐', '⻮': '齿', '⻰': '龙',
});
const normalizeLine = (s: string) =>
  s.replace(/[\u2e80-\u2fdf]/gu, (ch) => CJK_SUPP_MAP[ch] ?? ch).normalize('NFKC');

export function draftMoment(passages: MomentSource['passages']): MomentDraft | null {
  let best: MomentDraft | null = null;
  let score = 0;
  for (const { text, turn } of passages) {
    for (const rawLine of text.split(/(?<=[。！？!?])|[\r\n]/u)) {
      const clean = extractCleanQuoteSlice(rawLine);
      if (!clean || clean.length < 9 || clean.length > 108) continue;
      const labeled = normalizeLine(clean);
      // Prefer the sentence under its label; 「证伪条件」 itself is the rule keyword, so there the label stays.
      const stripped = stripGenericLabel(labeled);
      const keepsLabel = stripped !== labeled && /证伪/u.test(labeled.slice(0, labeled.length - stripped.length));
      for (const norm of [...new Set(keepsLabel ? [labeled, stripped] : [stripped, labeled])]) {
      const oddQuotes = ((norm.match(/"/gu) ?? []).length) % 2 === 1;
      if (hardReject.test(norm) || engineering.test(norm) || /^[的了着过地得]|^面的/u.test(norm) || oddQuotes || /[：:，,、]$/u.test(norm) || truncatedTail.test(norm) || /[,，][A-Za-z0-9]{1,6}$/u.test(norm) || chatterCount(norm) >= 4 || runOn(norm) || spoken(norm) || cutOff(norm) || strayHead(norm) || doubled(norm) || spacedFragment(norm)) continue;
      const quote = clean.slice(labeled.indexOf(norm));
      for (const [i, { match, maxHit = 12, guard, bonus, note }] of readings.entries()) {
        const hit = match.exec(norm);
        if (!hit || hit[0].length > maxHit) continue;
        if (guard && !guard(norm)) continue;
        const lengthBonus = norm.length >= 16 && norm.length <= 68 ? 0.6 : 0;
        const completeBonus = /[。！？!?”」』）)]$/u.test(norm) ? 0.3 : 0;
        const extra = bonus ? bonus(norm) : 0;
        const value = readings.length - i + lengthBonus + completeBonus + extra;
        if (value <= score) continue;
        const draft = note(hit[0], norm);
        if (draft.kind === 'highlight' && highlightNegative.test(norm)) continue;
        best = { ...draft, quote, turn };
        score = value;
      }
      }
    }
  }
  return best;
}
