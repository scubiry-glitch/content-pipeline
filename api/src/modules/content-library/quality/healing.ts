import type { ModelJobInput } from '../model/jobs.js';
import { fallbackScore, generateQuality, parseQualityJson, scoreNodes, type Generate, type Score, type ScoreNode } from './scoring.js';

export const enrichmentFields = ['factCheck', 'expertView', 'consensusMap', 'fiveW2H'] as const;
type Field = typeof enrichmentFields[number];
type Quote = { quote: string; finding?: string };
type Enrichment = Partial<Record<Field, Quote[]>>;
type Verdict = 'split_error' | 'under_enriched' | 'no_substance';
type Action = 'pass' | 'resplit-queued' | 'downgrade' | 'enriched-pass' | 'enriched-still-low' | 'flag-human';
interface Audit {
  at: string;
  action: Action;
  score5: number;
  round: number;
  reason: string;
  verdict?: Verdict;
}
export interface Review {
  basis: string;
  action: Action;
  score: Score;
  rounds: number;
  audit: Audit[];
  enrichment: Enrichment;
  needsHuman?: boolean;
  needsResplit?: boolean;
  subjectHint?: string;
  archivedBySelfHeal?: boolean;
}
export interface HealNode extends ScoreNode {
  body: string;
  basis: string;
  enabled: boolean;
  protected: boolean;
  subjects: string[];
  concepts: string[];
  existingFields: readonly Field[];
  priorScore5?: number;
  review: Review | null;
}
export interface HealResult {
  status: Action | 'disabled' | 'protected' | 'limited' | 'in_flight';
  write: boolean;
  llmCalls: number;
  review: Review | null;
}
interface Diagnosis { verdict: Verdict; reason: string; weakDims: Field[]; suggestedSubject?: string }

function diagnosis(raw: string): Diagnosis {
  const data = parseQualityJson(raw);
  if (!['split_error', 'under_enriched', 'no_substance'].includes(data?.verdict) || typeof data.reason !== 'string') {
    throw Error('判因须包含有效的类别与原因');
  }
  return {
    verdict: data.verdict, reason: data.reason.slice(0, 300),
    weakDims: enrichmentFields.filter(k => Array.isArray(data.weakDims) && data.weakDims.includes(k)),
    suggestedSubject: typeof data.suggestedSubject === 'string' ? data.suggestedSubject.trim().slice(0, 200) : undefined
  };
}

function supportedFields(raw: string, body: string, missing: Field[]): Enrichment {
  const fields = parseQualityJson(raw)?.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw Error('富化结果缺少 fields');
  const supported: Enrichment = {};
  for (const field of missing) {
    if (!Array.isArray(fields[field])) continue;
    const quotes: Quote[] = [];
    for (const item of fields[field]) {
      const quote = typeof item?.quote === 'string' ? item.quote.trim() : '';
      if (!quote || quote.length > 600 || !body.includes(quote) || quotes.some(q => q.quote === quote)) continue;
      const finding = typeof item.finding === 'string' ? item.finding.trim().slice(0, 240) : '';
      quotes.push(finding ? { quote, finding } : { quote });
      if (quotes.length === 4) break;
    }
    if (quotes.length) supported[field] = quotes;
  }
  return supported;
}

export async function healDiscussion(workspaceId: string, node: HealNode, generate: Generate = generateQuality): Promise<HealResult> {
  let llmCalls = 0;
  let write = false;
  const prior = node.review;
  const current = prior?.basis === node.basis ? prior : undefined;
  const unchanged = (status: HealResult['status']): HealResult => ({ status, llmCalls, review: current ?? null, write: false });
  if (!node.enabled) return unchanged('disabled');
  if (node.protected) return unchanged('protected');
  if (current && current.action !== 'enriched-still-low') return unchanged(current.action);
  if (!current && node.priorScore5 !== undefined && node.priorScore5 >= 4) return unchanged('pass');

  const enrichment = { ...current?.enrichment };
  let score = current?.score ?? fallbackScore(node);
  let rounds = current?.rounds ?? 0;
  const audit = [...(prior?.audit ?? [])];
  let review = current ?? null;
  function record(action: Action, reason: string, verdict?: Verdict, extra: Partial<Review> = {}): HealResult {
    audit.push({ at: new Date().toISOString(), action, verdict, reason, score5: score.score5, round: rounds });
    review = { basis: node.basis, action, score, rounds, audit, enrichment, ...extra };
    write = true;
    return { status: action, review, llmCalls, write };
  }
  function downgrade(reason: string) {
    const value = Math.min(score.score, 0.19);
    score = { ...score, score: value, score5: Math.round(value * 50) / 10, tier: 'low' };
    return record('downgrade', reason, 'no_substance', { archivedBySelfHeal: true });
  }
  const substantive = node.body.replace(/^#{1,6}\s.*$/gm, '').replace(/[#>*\-\s]/g, '');
  const bodySignal = fallbackScore({ ...node, title: '', summary: substantive });
  if (substantive.length < 40 && bodySignal.reasons.length === 1 && !node.existingFields.length) {
    return downgrade('去除排版后不足 40 字，且没有可核对的定量、决策、争议或已有富化证据');
  }
  if (!current) {
    const initial = await scoreNodes(workspaceId, [node], generate);
    llmCalls += initial.llmCalls;
    score = initial.scores[0];
    if (score.score5 >= 4) return record('pass', '节点评分已达 4 分');
  }

  const input = (revision: string, system: string, prompt: object): ModelJobInput => ({
    workspaceId, job: 'self_heal', revision: revision + ':' + node.basis, system, prompt: JSON.stringify(prompt),
    options: { temperature: 0, maxTokens: 2200, responseFormat: 'json' },
  });
  const diagnostic = await generate(input('heal-diagnosis-v1',
    '诊断低分节点：主体或议题错误选 split_error，原文有事实但加工不足选 under_enriched，原文缺少实质选 no_substance。输出 JSON {verdict,reason,weakDims,suggestedSubject}，weakDims 只取 factCheck、expertView、consensusMap、fiveW2H。',
    { title: node.title, subjects: node.subjects, concepts: node.concepts, body: node.body.slice(0, 1500) }), raw => { diagnosis(raw); });
  llmCalls += diagnostic.calls;
  if (!('output' in diagnostic) && diagnostic.status !== 'failed') return unchanged(diagnostic.status);
  const diag: Diagnosis = 'output' in diagnostic ? diagnosis(diagnostic.output)
    : { verdict: 'under_enriched', reason: '诊断失败，核查可补的原文证据', weakDims: [] };
  if (diag.verdict === 'no_substance') return downgrade(diag.reason);
  if (diag.verdict === 'split_error') return record('resplit-queued', diag.reason, diag.verdict,
    { needsResplit: true, ...(diag.suggestedSubject ? { subjectHint: diag.suggestedSubject } : {}) });

  while (rounds < 3) {
    const targeted = diag.weakDims.length ? diag.weakDims : enrichmentFields;
    const missing = targeted.filter(k => !node.existingFields.includes(k) && !enrichment[k]);
    if (!missing.length) return record('flag-human', '已有维度均有记录，证据仍未达标', diag.verdict, { needsHuman: true });
    const body = node.body.slice(0, 8000);
    const added = await generate(input('heal-enrich-v1-' + (rounds + 1),
      '用原文为指定缺项补证据。只输出 JSON {"fields":{"缺项名":[{"quote":"逐字原文","finding":"据此得出的判断"}]}}。缺少依据的项留空，不推测专家观点。',
      { title: node.title, missing, body }), raw => { supportedFields(raw, body, missing); });
    llmCalls += added.calls;
    if (!('output' in added) && added.status !== 'failed') return { status: added.status, review, llmCalls, write };
    const evidence = 'output' in added ? supportedFields(added.output, body, missing) : {};
    Object.assign(enrichment, evidence);
    rounds++;
    if (Object.keys(evidence).length) {
      const rescore = await scoreNodes(workspaceId, [{ ...node, evidence: enrichment }], generate);
      llmCalls += rescore.llmCalls;
      score = rescore.scores[0];
      if (score.score5 >= 4) return record('enriched-pass', diag.reason, diag.verdict);
    }
    if (rounds === 3) return record('flag-human', '三轮补充后仍未达到 4 分', diag.verdict, { needsHuman: true });
    record('enriched-still-low', diag.reason, diag.verdict);
  }
  return record('flag-human', '补充轮数已达上限', diag.verdict, { needsHuman: true });
}
