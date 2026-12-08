import { z } from 'zod';
import type { DailyFocusItem, PlanningBundle } from './types.js';

const confidence = z.enum(['high', 'medium', 'low']);
const sentence = z.string().trim().min(1).max(600);
const itemOutput = z.object({ brief: sentence, action: sentence, confidence });
const rollupOutput = z.object({ headline: sentence, actions: z.array(sentence).min(1).max(5) });
export function validateFocusOutput(stage: 'item' | 'summary', raw: string) {
  (stage === 'item' ? itemOutput : rollupOutput).parse(JSON.parse(raw));
}
type Confidence = z.infer<typeof confidence>;
type Method = 'model' | 'rule' | 'fallback';
export type FocusModel = (stage: 'item' | 'summary', payload: string) => Promise<string | null>;

function canSend(item: DailyFocusItem) {
  return item.confidentiality === 'public' && item.dependencies.every((d) => d.confidentiality === 'public');
}
async function generate<T>(
  schema: z.ZodType<T>,
  fallback: T,
  request?: () => Promise<string | null>,
): Promise<{ value: T; method: Method }> {
  if (request) {
    try {
      const raw = await request();
      if (raw !== null) return { value: schema.parse(JSON.parse(raw)), method: 'model' };
    } catch {
      return { value: fallback, method: 'fallback' };
    }
  }
  return { value: fallback, method: 'rule' };
}

export async function dailyFocusReport(
  bundle: Pick<PlanningBundle, 'dailyFocus' | 'memberHash' | 'generatedAt'>,
  model?: FocusModel,
) {
  const items: (Pick<DailyFocusItem, 'id' | 'sourceKey' | 'rank' | 'title' | 'priority' | 'basisChanged'> &
    z.infer<typeof itemOutput> & { method: Method })[] = [];
  for (const item of bundle.dailyFocus) {
    const rule = { brief: item.rationale, action: item.actionHint, confidence: 'medium' as Confidence };
    const input = {
      title: item.title,
      priority: item.priority,
      rationale: item.rationale,
      actionHint: item.actionHint,
      basisChanged: item.basisChanged,
    };
    const { value, method } = await generate(
      itemOutput,
      rule,
      model && canSend(item) ? () => model('item', JSON.stringify(input)) : undefined,
    );
    items.push({
      id: item.id,
      sourceKey: item.sourceKey,
      rank: item.rank,
      title: item.title,
      priority: item.priority,
      basisChanged: item.basisChanged,
      brief: value.brief,
      action: value.action,
      method,
      confidence: method === 'fallback' ? ('low' as const) : value.confidence,
    });
  }
  const rule = {
    headline: items.length ? '优先跟进「' + items[0].title + '」' : '今日暂无待跟进焦点',
    actions: items.slice(0, 3).map((i) => i.action),
  };
  const { value, method } = await generate(
    rollupOutput,
    rule,
    model && items.length && bundle.dailyFocus.every(canSend)
      ? () =>
          model(
            'summary',
            JSON.stringify(
              items.map(({ priority, title, brief, action, confidence, basisChanged }) => ({
                priority,
                title,
                brief,
                action,
                confidence,
                basisChanged,
              })),
            ),
          )
      : undefined,
  );
  const low = items.filter((i) => i.confidence === 'low').length;
  const overall: Confidence =
    method === 'fallback' || (low > 0 && low === items.length)
      ? 'low'
      : method === 'model' && items.every((i) => i.confidence === 'high')
        ? 'high'
        : 'medium';
  return {
    schemaVersion: 'ceo.daily_focus.v2' as const,
    generatedAt: bundle.generatedAt,
    memberHash: bundle.memberHash,
    ...value,
    method,
    confidence: overall,
    items,
  };
}
