// Both entry points run only on the Mac mini, against its local primary.
import pg from 'pg';

export async function withLocalAuthor<T>(readOnly: boolean, work: (client: pg.Client) => Promise<T>) {
  const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
  const host = url?.hostname || process.env.DB_HOST || 'localhost';
  const database = url?.pathname.slice(1) || process.env.DB_NAME;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host) || database !== 'author')
    throw Error('Expected local author');
  const db = new pg.Client({
    host,
    database,
    port: Number(url?.port || process.env.DB_PORT || 5432),
    user: url ? decodeURIComponent(url.username) : process.env.DB_USER,
    password: url ? decodeURIComponent(url.password) : process.env.DB_PASSWORD,
  });
  await db.connect();
  try {
    await db.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
    const state = await db.query('SELECT current_database() AS db,pg_is_in_recovery() AS replica');
    if (state.rows[0].db !== 'author' || state.rows[0].replica) throw Error('Expected local primary');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}
