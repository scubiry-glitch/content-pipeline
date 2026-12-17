import { encodeLocal } from '../../../kernel/semantic/localEncoder.js';
import { digest } from './issues.js';

// 仅允许服务端配置的离线编码器。哈希校验由 local-encoder.py 完成。不落盘，不缓存正文。
type Encoding = { mode: 'local' | 'stage' | 'fallback'; vectors: Map<string, number[]> };
export function createIssueEncoder(encode: typeof encodeLocal) {
  const cache = new Map<string, number[]>();
  let running: Promise<void> | undefined;
  let current: string | undefined;
  return async (ws: string, root: string | undefined, texts: string[]): Promise<Encoding> => {
    const empty = (mode: Encoding['mode']): Encoding => ({ mode, vectors: new Map() });
    if (!root || !texts.length) return empty('stage');
    const unique = [...new Set(texts)].sort();
    if (unique.length > 512) return empty('fallback');
    const entries = unique.map((text) => ({ text, key: digest([ws, root, text]) }));
    const missing = entries.filter((e) => !cache.has(e.key));
    try {
      if (missing.length) {
        const batch = digest(missing.map((e) => e.key));
        if (running && current !== batch) return empty('fallback');
        if (!running) {
          current = batch;
          running = encode(
            root,
            missing.map((e) => e.text.slice(0, 240)),
            5500,
          )
            .then((output) => {
              if (output.length !== missing.length || output.some((row) => !row[0]?.length))
                throw Error('empty embedding');
              for (const [i, e] of missing.entries()) {
                cache.set(e.key, output[i][0]);
                if (cache.size > 4096) cache.delete(cache.keys().next().value!);
              }
            })
            .finally(() => {
              running = undefined;
              current = undefined;
            });
        }
        await running;
      }
      const vectors = new Map<string, number[]>();
      for (const e of entries) {
        const vec = cache.get(e.key);
        if (!vec) return empty('fallback');
        vectors.set(e.text, vec);
      }
      return { mode: 'local', vectors };
    } catch {
      return empty('fallback');
    }
  };
}
export const encodeIssues = createIssueEncoder(encodeLocal);
