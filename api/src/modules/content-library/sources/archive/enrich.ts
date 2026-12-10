// ADR-006 P6.4：文档分析，照搬 vm46 archive-document-enrich.mjs。
// 提示词、正文截断（12000 字）、JSON 修复重试、选取顺序（最早入库的先做）与写回字段（document_enrichment /
// document_enriched_at / updated_at）都与 vm46 相同；updated_at 变化会让自动发布把分析同步到知识库文档。
import type { PoolClient } from 'pg';

export const ENRICH_SYSTEM =
  '你是文档结构化分析器，只输出严格JSON，不编造原文没有的事实。字符串值内的英文双引号必须转义为 \\"。';

export function enrichPrompt(title: string, body: string) {
  return `分析以下文档。输出JSON：{"fiveW2H":{"what":"","why":"","who":"","when":"","where":"","how":"","howMuch":""},"factCheck":{"claims":[{"claim":"","status":"原文有据|待核验","evidence":""}]},"expertView":{"judgment":"","implications":[],"risks":[]},"consensusMap":{"consensus":[],"divergence":[],"tensions":[]}}。待核验内容必须标待核验。\n标题：${title}\n正文：${String(body).slice(0, 12000)}`;
}

export class EnrichJsonError extends Error {
  constructor(
    message: string,
    readonly modelOutput: string,
  ) {
    super(message);
  }
}

/** 与 vm46 extractJson 相同：取第一个 { 到最后一个 }。另外要求四个顶层字段都在（vm46 不查，这里更严）。 */
export function extractEnrichment(s: string): Record<string, unknown> {
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new EnrichJsonError('no_json', s);
  let parsed: unknown;
  try {
    parsed = JSON.parse(s.slice(a, b + 1));
  } catch (e) {
    throw new EnrichJsonError((e as Error).message, s);
  }
  const missing = ['fiveW2H', 'factCheck', 'expertView', 'consensusMap'].filter(
    (k) => !parsed || typeof parsed !== 'object' || !(k in (parsed as object)),
  );
  if (missing.length) throw new EnrichJsonError('missing_keys:' + missing.join(','), s);
  return parsed as Record<string, unknown>;
}

export type EnrichCall = (system: string, messages: { role: 'user' | 'assistant'; content: string }[]) => Promise<string>;

/** 每个通道最多两次：第一次不合法就把原输出和错误交回模型修复（vm46 的 repair 流程）。 */
export async function enrichOne(channels: { name: string; call: EnrichCall }[], title: string, body: string) {
  let lastErr: unknown;
  for (const ch of channels) {
    const messages: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: enrichPrompt(title, body) }];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return { channel: ch.name, enrichment: extractEnrichment(await ch.call(ENRICH_SYSTEM, messages)) };
      } catch (e) {
        lastErr = e;
        const output = e instanceof EnrichJsonError ? e.modelOutput : '';
        messages.push(
          { role: 'assistant', content: output.slice(0, 8000) },
          {
            role: 'user',
            content: `上面的输出不是严格合法的JSON（错误：${String((e as Error).message).slice(0, 150)}）。请修复它，只输出严格合法的JSON，不要任何其他文字或代码围栏。`,
          },
        );
      }
    }
  }
  throw lastErr ?? new Error('llm_all_failed');
}

export interface EnrichStats {
  selected: number;
  ok: number;
  failed: number;
  channels: Record<string, number>;
  errors: { documentId: string; error: string }[];
}

/** 一份一份提交，中途失败不影响已写回的。只做 extraction 成功、有正文、还没分析过的。 */
export async function runEnrichment(
  db: PoolClient,
  channels: { name: string; call: EnrichCall }[],
  options: { limit: number; apply: boolean; documentIds?: string[]; concurrency?: number },
): Promise<EnrichStats & { previews?: unknown[] }> {
  const rows = (
    await db.query<{ document_id: string; title: string; body_full: string }>(
      `SELECT document_id, title, body_full FROM archive_raw_records
       WHERE extraction_status = 'success' AND coalesce(body_full, '') <> ''
         AND ${options.documentIds ? 'document_id = ANY($2)' : 'document_enrichment IS NULL'}
       ORDER BY first_seen_at LIMIT $1`,
      options.documentIds ? [options.limit, options.documentIds] : [options.limit],
    )
  ).rows;
  const stats: EnrichStats & { previews?: unknown[] } = { selected: rows.length, ok: 0, failed: 0, channels: {}, errors: [] };
  if (!options.apply) stats.previews = [];
  // vm46 逐份串行；这里并发做模型调用（默认 1），写库仍是一份一条 UPDATE
  const queue = [...rows];
  const worker = async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      try {
        const { channel, enrichment } = await enrichOne(channels, row.title, row.body_full);
        if (options.apply)
          await db.query(
            `UPDATE archive_raw_records SET document_enrichment = $1::jsonb, document_enriched_at = now(), updated_at = now()
             WHERE document_id = $2`,
            [JSON.stringify(enrichment), row.document_id],
          );
        else stats.previews!.push({ documentId: row.document_id, title: row.title, enrichment });
        stats.ok++;
        stats.channels[channel] = (stats.channels[channel] ?? 0) + 1;
      } catch (e) {
        stats.failed++;
        stats.errors.push({ documentId: row.document_id, error: String((e as Error).message ?? e).slice(0, 220) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 1, 10)) }, worker));
  return stats;
}
