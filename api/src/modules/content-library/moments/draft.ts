import type { MomentDraft, MomentSource } from './types.js';

// 摘录保留标点与说话轮次。短笺只提出读法或问题，不补写事实、因果或人名。
type Note = Pick<MomentDraft, 'kind' | 'title' | 'body'>;
type Reading = { match: RegExp; note: (hit: string) => Note };

// 先选有具体细节的信号。同类候选优先选适合独立阅读的一句。
const readings: Reading[] = [
  {
    match: /[零一二三四五六七八九十百两半\d]+(?:分钟|小时|天|周)(?=.{0,5}留给)/u,
    note: hit => ({
      kind: 'highlight', title: '留出来的' + hit,
      body: '一张日程表上，最容易被挤掉的，往往就是这' + hit + '。下次还想把它留给谁？',
    }),
  },
  {
    match: /第二(?=.{1,28}第二)/u,
    note: () => ({
      kind: 'echo', title: '两个「第二」',
      body: '读到第二个「第二」，再折回去看第一个。两件事的先后，藏着怎样的取舍？',
    }),
  },
  {
    match: /(?:下次|下一次|明年|明天|来年|下周|下个月|[一二三四五六七八九十两半\d]+(?:天|周|年|个月)后)(?=.{0,18}(?:再看|记得|别忘|回[到来头]|重读|写给|试着|再问|再来))/u,
    note: hit => ({
      kind: 'letter', title: '写给' + hit + '的你',
      body: '重读这句话时，先别急着往下翻。' + hit + '，你最想把哪一点变化写回来？哪怕只有一行。',
    }),
  },
  {
    match: /光(?=.{0,8}(?:照|落|洒|透|移|斜))|阳光|日光|灯光|树影|晚霞|晨光|一盏灯|一杯[茶水]|笑声|掌声|松了[一口]+气|露出笑|轻声|笑了|停顿了|沉默了/u,
    note: hit => ({
      kind: 'glimmer', title: /了$|轻声/.test(hit) ? '停在这一刻' : '那一刻的' + hit,
      body: '如果只记结论，这一笔很容易被略过。再读一遍，' +
        (/光|影|灯|霞/.test(hit) ? '试着想一想，当时的光落在哪里。' : '你还记得那一刻身边有什么声音吗？'),
    }),
  },
  {
    match: /终于(?:等到|做到|完成|解决|达成|通过|找到|成功|实现|能)|首次(?:完成|实现|突破|达成|通过|成功)|第一次(?:做到|成功|完成|收到|实现|独立)|达成一致|如期交付|提前完成|正式上线|顺利通过|(?:决定|敲定|确定)了|下轮再加/u,
    note: hit => ({
      kind: 'highlight', title: /第一次|首次/.test(hit) ? '第一次，值得记下' : '往前走了一步',
      body: '把这一句单独留出来。回头看，是哪一个小小的动作，让事情从那时起有了变化？',
    }),
  },
  {
    match: /不是(?=.{1,36}而是)|与其(?=.{1,36}不如)|宁可(?=.{1,36}也)|先(?=.{2,32}[，,]再)|真正(?:重要|在意|想要|需要)|最怕|最难的|忘不了|一直记得|有没有想过|为什么.{2,24}[？?]/u,
    note: () => ({
      kind: 'echo', title: '想再读一遍的话',
      body: '读到这里，先停一停。如果明天还记得这句话，最先浮上心头的会是哪几个字？',
    }),
  },
  {
    match: /写给.{0,6}自己|希望自己|提醒自己|别忘了|记得给|给未来|回头看|如果重来|下次我会/u,
    note: () => ({
      kind: 'letter', title: '写给后来读到这里的你',
      body: '把这句话寄到下一次翻开这页的时候。那时的你，还愿意照着今天的想法试一试吗？',
    }),
  },
];

export function draftMoment(passages: MomentSource['passages']): MomentDraft | null {
  let best: MomentDraft | null = null;
  let score = 0;
  for (const { text, turn } of passages) {
    for (const line of text.split(/(?<=[。！？!?])|[\r\n]/u)) {
      const quote = line.trim();
      if (quote.length < 9 || quote.length > 108 || /https?:|www\.|@|<[^>]+>|\u0000/i.test(quote)) continue;
      for (const [i, { match, note }] of readings.entries()) {
        const hit = match.exec(quote);
        if (!hit || hit[0].length > 12) continue;
        const value = readings.length - i + (quote.length >= 14 && quote.length <= 60 ? 0.5 : 0);
        if (value <= score) continue;
        const draft = note(hit[0]);
        if (draft.kind === 'highlight' && /没有|未能|并未|尚未|如果|希望|计划|预计|争取|能否|是否|[?？]/.test(quote)) continue;
        best = { ...draft, quote, turn };
        score = value;
      }
    }
  }
  return best;
}
