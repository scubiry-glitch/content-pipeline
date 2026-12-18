import { bellaArtwork } from '../infographics/bellaArtwork.js';
import type { MomentKind } from './types.js';
import type { MomentTransaction } from './worker.js';
import { scenes, staticArtStyle, contentTaskId, type ContentCompute } from '../remotePrompts.js';
import { readRaster } from '../infographics/renderer.js';

export const momentKinds = Object.keys(scenes) as MomentKind[];
const artwork = bellaArtwork('source-moments', staticArtStyle, scenes);
export const momentArtDigest = artwork.digest;
function approvedArtwork(env: NodeJS.ProcessEnv, compute?: ContentCompute) {
  return artwork.bind(env, env.MOMENTS_ART_APPROVAL, env.MOMENTS_ART_CONFIRMED_BY,
    compute && (async (workspaceId, scene, attempt) => readRaster(await compute('art', {
      workspaceId, taskId: contentTaskId(workspaceId, 'art', scene, momentArtDigest, attempt),
      subtype: 'catalog', scene, digest: momentArtDigest,
    }))));
}
export const artApproved = (env: NodeJS.ProcessEnv, compute?: ContentCompute) => Boolean(approvedArtwork(env, compute));

// The catalog is independent of source material, even the order of requests is fixed.
// A 15-minute lease exceeds the renderer timeout. Retry after 15, 30 and 60 minutes.
export async function generateMomentArt(
  tx: MomentTransaction,
  workspaceId: string,
  kind: MomentKind,
  env: NodeJS.ProcessEnv,
  opts?: { failoverDelaySeconds?: number; remoteCompute?: ContentCompute },
) {
  const authorize = approvedArtwork(env, opts?.remoteCompute);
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
    const send = await authorize(db, workspaceId, kind, row.attempts);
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
