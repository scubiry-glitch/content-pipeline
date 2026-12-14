import { bellaArtwork } from '../infographics/bellaArtwork.js';
import type { MomentKind } from './types.js';
import type { MomentTransaction } from './worker.js';

const scenes: Record<MomentKind, string> = {
  glimmer: '窗下日光。江南旧书房，疏影透过木格窗，一片银杏落在有一束秋日暖光的长案中央。',
  letter: '案头书信。素纸折成一封未题字的家书，青瓷水盂旁横着一枝白梅，夕光照入窗棂。',
  echo: '江上回声。隔岸两叠黛山，一叶小舟过后，月色下江面正荡开两道水纹，远处一痕归雁。',
  highlight: '枝头新芽。雨霁，老枝的第一枚嫩芽沾着水珠，一只绣眼鸟停在枝头，背景是浅淡远山。',
};
export const momentKinds = Object.keys(scenes) as MomentKind[];
const artwork = bellaArtwork('source-moments',
  '宋代院体小景，绢本设色，细笔勾勒，低饱和石青、赭石与温润米白。横幅三比二，物象居中，画面通透留白。无人物、文字、题跋、印章、水印或边框。',
  scenes);
export const momentArtDigest = artwork.digest;
export const artApproved = (env:NodeJS.ProcessEnv) =>
  Boolean(artwork.bind(env,env.MOMENTS_ART_APPROVAL,env.MOMENTS_ART_CONFIRMED_BY));

// The catalog is independent of source material, even the order of requests is fixed.
// A 15-minute lease exceeds the renderer timeout. Retry after 15, 30 and 60 minutes.
export async function generateMomentArt(
  tx: MomentTransaction,
  workspaceId: string,
  kind: MomentKind,
  env: NodeJS.ProcessEnv,
  opts?: { failoverDelaySeconds?: number },
) {
  const authorize = artwork.bind(env, env.MOMENTS_ART_APPROVAL, env.MOMENTS_ART_CONFIRMED_BY);
  if (!authorize) return 'disabled';
  const job = await tx(workspaceId, async db => {
    const { rows: [row] } = await db.query(
      `INSERT INTO cl_moment_art AS art (workspace_id, kind, attempts, next_attempt_at)
       VALUES ($1, $2, 1, now() + interval '15 minutes')
       ON CONFLICT (workspace_id, kind) DO UPDATE SET
         attempts = art.attempts + 1,
         next_attempt_at = now() + interval '15 minutes' * power(2, art.attempts)
       WHERE art.workspace_id = $1 AND art.image_data IS NULL
         AND art.attempts < 4 AND art.next_attempt_at <= now()
       RETURNING attempts`, [workspaceId, kind],
    );
    if (!row) return null;
    const send = await authorize(db, workspaceId, kind);
    return { send, attempt: row.attempts };
  });
  if (!job) return 'skip';
  if (!job.send) return 'blocked';
  let image;
  try {
    image = await job.send();
  } catch (err) {
    if (opts?.failoverDelaySeconds && job.attempt < 4) {
      await tx(workspaceId, (db) =>
        db.query(
          `UPDATE cl_moment_art
              SET next_attempt_at = now() + ($4::int * interval '1 second')
            WHERE workspace_id = $1 AND kind = $2 AND attempts = $3 AND image_data IS NULL`,
          [workspaceId, kind, job.attempt, opts.failoverDelaySeconds],
        ),
      );
    }
    throw err;
  }
  await tx(workspaceId, db => db.query(
    `UPDATE cl_moment_art SET mime_type=$4, image_data=$5, created_at=now()
     WHERE workspace_id=$1 AND kind=$2 AND attempts=$3 AND image_data IS NULL`,
    [workspaceId, kind, job.attempt, image.mimeType, Buffer.from(image.data, 'base64')],
  ));
  return 'ready';
}
