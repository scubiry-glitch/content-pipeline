import { createHash } from 'node:crypto';
import { z } from 'zod';

export const product = z.enum(['learning', 'credit-daily']);
export type Product = z.infer<typeof product>;
const text = z.string().trim().min(1).max(4000);
export const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(s + 'T12:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Invalid issue date');
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const configSchema = z
  .object({
    enabled: z.boolean(),
    owner: text,
    scope: text,
    rules: text,
    timezone: z.string().refine((s) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: s });
        return true;
      } catch {
        return false;
      }
    }),
    scheduledAt: time.nullable(),
    cutoff: time,
    lookbackDays: z.number().int().min(1).max(90).default(7),
    channels: z.array(z.string().trim().min(1).max(300)).max(12),
    primaryDomains: z
      .array(z.string().regex(/^[a-z0-9.-]+$/))
      .max(60)
      .default([]),
    minHotSources: z.number().int().min(1).max(10).default(1),
    minTopicWeight: z.number().min(0).max(10).default(0),
    financeFeeds: z.boolean().optional(),
    internalDiscovery: z.boolean().optional(),
    requireInternalForHot: z.boolean().default(false),
    topicCandidates: z.number().int().min(2).max(12).default(4),
    minCardFacts: z.number().int().min(0).max(50).default(0),
    minNewFacts: z.number().int().min(0).max(50),
    minAnalysisShare: z.number().min(0).max(1),
    fullPackage: z.boolean(),
    approverRoles: z.array(z.enum(['admin', 'owner', 'member'])).min(1),
    delivery: z
      .object({
        mode: z.enum(['shadow', 'live']),
        account: z
          .string()
          .regex(/^[a-zA-Z0-9_-]+$/)
          .nullable(),
        chat: z
          .string()
          .regex(/^oc_[a-zA-Z0-9]+$/)
          .nullable(),
      })
      .refine((d) => d.mode === 'shadow' || (d.account && d.chat)),
  })
  .strict();
export type Config = z.infer<typeof configSchema>;
const defaults = {
  enabled: false,
  timezone: 'Asia/Shanghai',
  scheduledAt: null,
  cutoff: '07:00',
  primaryDomains: [
    'gov.cn', 'pbc.gov.cn', 'cbirc.gov.cn', 'nfra.gov.cn', 'news.cn', 'xinhuanet.com',
    'people.com.cn', 'cctv.com', 'ce.cn', 'china.com.cn', 'chinanews.com', 'chinanews.com.cn',
    'gmw.cn', 'mrdx.cn', 'chinamoney.com.cn', 'financialnews.com.cn', 'cnfin.com',
    'cs.com.cn', 'cnstock.com', 'stcn.com', 'zqrb.cn', 'cls.cn', '21jingji.com', '21cbh.com',
    'sfccn.com', 'yicai.com', 'caixin.com', 'caijing.com.cn', 'thepaper.cn', 'ceweekly.cn',
    'bbtnews.com.cn', 'bjnews.com.cn', 'nbd.com.cn', 'jiemian.com', 'eeo.com.cn',
    'wallstreetcn.com', 'eastmoney.com', 'finance.sina.com.cn', 'finance.sina.cn',
    'finance.ifeng.com', 'hexun.com', 'cebnet.com.cn', 'cfca.com.cn', 'cf.cn', 'jingji.com',
  ],
  minHotSources: 1,
  minTopicWeight: 0,
  requireInternalForHot: false,
  topicCandidates: 4,
  lookbackDays: 7,
  fullPackage: false,
  minCardFacts: 0,
  minNewFacts: 0,
  minAnalysisShare: 0,
  approverRoles: ['owner', 'admin'] as Config['approverRoles'],
  delivery: { mode: 'shadow' as const, account: null, chat: null },
};
export function initialProducts(domain: '98wiki' | '99wiki'): Partial<Record<Product, Config>> {
  const bank = domain === '99wiki';
  const learning: Config = {
    ...defaults,
    owner: bank ? 'Neil' : '98wiki 编辑',
    scope: bank ? '江苏银行零售业务、信贷、财富与渠道' : '住房、房地产经纪与居住服务',
    rules: bank
      ? '按江苏银行责任部门、规模、质量、风险及可执行动作评估，近30天机制去重'
      : '按住房制度、经纪交易与居住服务影响机制分层，以本区选题历史去重',
    channels: bank
      ? ['宏观经济政策 权威通稿', '银行监管公告', '银行零售信贷公告', '银行财富管理政策']
      : ['宏观经济政策 权威通稿', '住房城乡建设政策', '房地产经纪政策', '居住服务市场'],
    minHotSources: bank ? 2 : 1,
    requireInternalForHot: bank,
    minCardFacts: bank ? 6 : 0,
    minNewFacts: bank ? 10 : 0,
    minAnalysisShare: bank ? 0.5 : 0,
  };
  if (!bank) return { learning };
  return {
    learning,
    'credit-daily': {
      ...defaults,
      owner: '一一',
      scope: '江苏银行消费金融与信用卡',
      rules: '一手信源优先，保留数字口径。新闻、解读和对我行启示分开，缺项标记待核验。',
      cutoff: '07:45',
      channels: [
        '消费贷 信用卡 贴息 监管',
        '银行信用卡活动 联名卡',
        '投诉 消保 反催收',
        'international credit card news',
        '消金公司 银登中心 不良转让',
        '当日农历 节日',
      ],
    },
  };
}
export const evidenceEntry = z
  .object({
    title: text,
    quote: text,
    locator: text,
    figure: z.string().max(1000).default(''),
    basis: z.string().max(1000).default(''),
    verification: z.enum(['verified', 'single', 'pending']),
    confidentiality: z.enum(['public', 'internal', 'secret']),
    channel: z.string().max(300).default(''),
    origin: text,
    originalUrl: z
      .string()
      .url()
      .regex(/^https?:\/\//)
      .optional(),
    observedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type EvidenceEntry = z.infer<typeof evidenceEntry>;
export interface Evidence extends EvidenceEntry {
  id: string;
  sourceId: string | null;
  digest: string;
  sourceUrl?: string;
  publisher?: string;
}
export const publication = z
  .object({
    url: z
      .string()
      .url()
      .regex(/^https?:\/\//),
    publisher: text,
    publishedAt: z.string().datetime({ offset: true }),
    content: z.string().min(1).max(200000),
  })
  .strict();
export function hash(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}
export function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}
export type Gate = { status: 'pass' | 'conditional' | 'fail' | 'unknown'; reason: string };
const gate = z.object({ status: z.enum(['pass', 'conditional', 'fail', 'unknown']), reason: text });
export const gateNames = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'] as const;
// 四维评分：密度/动量/重要性/可操作性，weighted = (density + momentum + 2*importance + actionability) / 5。
export const scoreSchema = z.object({
  density: z.number().int().min(0).max(10),
  momentum: z.number().int().min(0).max(10),
  importance: z.number().int().min(0).max(10),
  actionability: z.number().int().min(0).max(10),
  weighted: z.number().min(0).max(10),
});
// 内部密度计数（借鉴 vm46 研究漏斗门控卡）：N=内部材料命中、S=外部独立源、L=关联历史选题、R=近30天同机制次数。
export const densitySchema = z.object({
  N: z.number().int().min(0),
  S: z.number().int().min(0),
  L: z.number().int().min(0),
  R: z.number().int().min(0),
});
export const topicSchema = z.object({
  key: text,
  title: text,
  tier: z.enum(['当期高热', '加速趋势', '前瞻', '内部热点', '内部矛盾', '决策缺口']),
  concern: z.object({
    key: text, kind: z.enum(['内部热点','内部矛盾','决策缺口']), reference: text,
    leads: z.array(z.string().uuid()).max(3).optional(),
    whyNow: text.optional(), reconsider: text.optional(),
    question: text, sides: z.array(text).optional(), resonance:z.boolean(),
    evidenceIds:z.array(z.string().uuid()).min(1),
  }).optional(),
  mechanism: text,
  responsible: text,
  action: text,
  evidenceIds: z.array(z.string().uuid()).min(1),
  gates: z.record(gate).refine((g) => gateNames.every((k) => k in g)),
  incremental: z.string().max(2000).default(''),
  scores: scoreSchema.optional(),
  density: densitySchema.optional(),
  indexHits: z.number().int().min(0).optional(),
  trend: z.object({
    metric: z.string().max(120),
    points: z.array(z.object({
      day: z.string(), excerpt: z.string().max(160), evidenceId: z.string().uuid(),
    })).max(8),
  }).optional(),
  forecast: z.object({
    months: z.number(), signal: z.string().max(300), disproof: z.string().max(300), reviewOn: z.string(),
  }).optional(),
  counterClaim: z.string().max(2000).optional(),
  lossIfWrong: z.string().max(2000).optional(),
});
export type Topic = z.infer<typeof topicSchema>;
export const topicsSchema = z.object({
  topics: z.array(topicSchema).max(15),
  rejected: z
    .array(z.object({ title: text, reason: text, mechanism: z.string().max(2000).optional() }))
    .max(40),
  funnel: z
    .object({
      candidates: z.number().int(),
      selected: z.number().int(),
      rejectedCount: z.number().int(),
      maxWeighted: z.number().nullable(),
      avgWeighted: z.number().nullable(),
      zeroInternalHits: z.number().int(),
      momentumChannels: z.array(z.string()),
    })
    .optional(),
});
export const thesisSchema = z.object({
  claim: text,
  figures: z.array(z.object({ metric: text, basis: text, evidenceId: z.string().uuid() })).max(10),
  preliminaryFacts: z
    .array(z.object({ fact: text, excerpt: text.optional(), evidenceId: z.string().uuid() }))
    .default([]),
  gaps: z.array(text),
  counterargument: text,
  decision: z.enum(['GO', 'CONDITIONAL', 'NO-GO']),
});
export const dailySchema = z.object({
  date,
  dateNote: z.string().max(200).default(''),
  keyData: z.array(z.object({ label: text, value: text, evidenceId: z.string().uuid() })).max(4),
  sections: z
    .array(
      z.object({
        title: text,
        items: z
          .array(
            z.object({
              title: text,
              fact: text,
              interpretation: z.string().max(4000),
              evidenceIds: z.array(z.string().uuid()).min(1),
            }),
          )
          .min(1),
      }),
    )
    .min(1)
    .max(12),
  insights: z.array(z.object({ text, evidenceIds: z.array(z.string().uuid()).min(1) })).max(4),
  gaps: z.array(text),
  sourceNote: z.string().max(12000).optional(),
});
export type Daily = z.infer<typeof dailySchema>;
const paragraph = z.object({ text, evidenceIds: z.array(z.string().uuid()).min(1) });
export const studySchema = z.object({
  title: text,
  summary: paragraph,
  assumptions: z.array(paragraph).min(1),
  reasoning: z.array(paragraph).min(1),
  scenarios: z.array(paragraph).min(1),
  counterarguments: z.array(paragraph).min(2),
  actions: z.array(paragraph).min(1),
  newFacts: z.array(z.object({ fact: text, excerpt: text.optional(), evidenceId: z.string().uuid() })),
  gaps: z.array(text),
});
export type Study = z.infer<typeof studySchema>;
export function assertCitations(ids: string[], evidence: Evidence[]) {
  const known = new Set(evidence.map((e) => e.id));
  if (ids.some((id) => !known.has(id))) fail(422, '引用不属于本期工作区证据快照');
}
export function localClock(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  return { day: parts.slice(0, 10), time: parts.slice(11, 16) };
}
/** 报期截稿时刻的绝对时间：issueDate + cutoff(HH:MM) + 时区 → ISO。两轮校正收敛到目标本地钟点。 */
export function cutoffInstant(issueDate: string, cutoff: string, timezone: string) {
  const fmt = (ms: number) =>
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(ms));
  const target = issueDate + ' ' + cutoff;
  let t = Date.parse(issueDate + 'T' + cutoff + ':00Z');
  for (let i = 0; i < 2; i++) {
    const local = fmt(t);
    t += Date.parse(target.replace(' ', 'T') + 'Z') - Date.parse(local.replace(' ', 'T') + 'Z');
  }
  return new Date(t).toISOString();
}
