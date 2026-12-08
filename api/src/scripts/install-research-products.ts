import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getClient } from '../db/connection.js';
import { configSchema, initialProducts } from '../modules/research-products/contracts.js';

async function install() {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    let sql: string | undefined;
    for (const path of [
      'src/db/migrations/052-workspace-research.sql',
      'api/src/db/migrations/052-workspace-research.sql',
      'kernel-migrations/052-workspace-research.sql',
    ]) {
      try {
        sql = await readFile(resolve(path), 'utf8');
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
    if (!sql) throw new Error('找不到研究产品数据库迁移');
    await client.query(sql);
    const workspaces = await client.query(
      "SELECT id,slug FROM workspaces WHERE slug IN ('default','99wiki') AND NOT is_shared",
    );
    for (const { id, slug } of workspaces.rows) {
      await client.query("SELECT set_config('app.workspace_id',$1,true)", [id]);
      const configs = initialProducts(slug === 'default' ? '98wiki' : '99wiki');
      for (const [key, c] of Object.entries(configs)) {
        await client.query(
          'INSERT INTO research_products(workspace_id,product,config) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
          [id, key, configSchema.parse(c)],
        );
      }
    }
    await client.query('COMMIT');
    console.log('研究产品迁移已完成。核对到的工作区', workspaces.rows.map((w) => w.slug).join(', '));
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
install()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
