import { readFileSync } from 'node:fs';
import { workspaceTestDatabase } from './workspaceTestDatabase.js';

export async function modelJobDatabase(ids: string[]) {
  const db = await workspaceTestDatabase(ids);
  try {
    const ddl = readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8');
    await db.pool.query(ddl);
    await db.pool.query(ddl);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
