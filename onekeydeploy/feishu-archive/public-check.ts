import { readFileSync } from 'node:fs';
import { withLocalAuthor } from './local-author';

const input = JSON.parse(readFileSync(0, 'utf8'));
withLocalAuthor(true, async (db) => {
  await db.query(
    "SELECT set_config('app.workspace_id',id::text,true) FROM workspaces WHERE slug=$1 AND NOT is_shared",
    [input.workspace],
  );
  const allowed = await db.query(
    `SELECT 1 FROM workspaces w JOIN assets a ON a.workspace_id=w.id
      WHERE w.slug=$1 AND NOT w.is_shared AND a.id=$2 AND a.confidentiality='public'
      AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND
      (a.document_sha256=$3 OR EXISTS(SELECT 1 FROM content_archive_imports i
       WHERE (i.workspace_id,i.asset_id)=(a.workspace_id,a.id) AND i.file_sha256=$3))`,
    [input.workspace, input.asset, input.sha],
  );
  return { public: allowed.rowCount === 1 };
})
  .then((result) => console.log(JSON.stringify(result)))
  .catch(() => {
    console.error('Archive clearance check failed');
    process.exitCode = 1;
  });
