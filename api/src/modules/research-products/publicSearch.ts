import { randomUUID } from 'node:crypto';
import type { SearchResult } from '../../services/webSearch.js';
import type { Tx } from './store.js';

const publicChannels = new Set(['宏观经济政策 权威通稿', '银行监管公告', '住房城乡建设政策']);
/** Private queries never enter the shared cache. Database transactions do not span provider calls. */
export async function searchChannel(
  tx: Tx,
  ws: string,
  channel: string,
  search: () => Promise<SearchResult[]>,
  now = new Date(),
) {
  if (!publicChannels.has(channel)) return search();
  const window = new Date(now);
  window.setUTCMinutes(0, 0, 0);
  const claim = randomUUID();
  for (let attempt = 0; attempt < 125; attempt++) {
    const batch = await tx(ws, async (db) => {
      const owner = await db.query(
        `INSERT INTO research_public_batches(channel,window_start,claim,available_at)
        VALUES($1,$2,$3,now()+interval '40 seconds') ON CONFLICT(channel,window_start) DO UPDATE
        SET claim=excluded.claim,available_at=excluded.available_at,failed=false
        WHERE research_public_batches.results IS NULL AND research_public_batches.available_at<=now()
        RETURNING claim`,
        [channel, window, claim],
      );
      if (owner.rowCount) return { owner: true, results: null };
      const r = await db.query(
        'SELECT results,failed FROM research_public_batches WHERE channel=$1 AND window_start=$2',
        [channel, window],
      );
      if (r.rows[0]?.failed) throw new Error('公开采集通道暂时不可用');
      return { owner: false, results: r.rows[0]?.results as SearchResult[] | null };
    });
    if (batch.results) return batch.results;
    if (batch.owner) {
      let results: SearchResult[];
      try {
        results = await search();
      } catch (e) {
        await tx(ws, (db) =>
          db.query(
            "UPDATE research_public_batches SET failed=true,available_at=now()+interval '1 minute' WHERE channel=$1 AND window_start=$2 AND claim=$3",
            [channel, window, claim],
          ),
        );
        throw e;
      }
      await tx(ws, (db) =>
        db.query(
          'UPDATE research_public_batches SET results=$4 WHERE channel=$1 AND window_start=$2 AND claim=$3',
          [channel, window, claim, JSON.stringify(results)],
        ),
      );
      return results;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('公开采集仍在进行');
}
