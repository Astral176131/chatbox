import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// Parse PostgreSQL NUMERIC as exact JS numbers for read-only reporting or keep string precision where needed
pg.types.setTypeParser(1700, (val: string) => Number(val));

let appPool: pg.Pool | null = null;
let ownerPool: pg.Pool | null = null;

/**
 * Runtime least-privilege connection pool (`chatbox_app` per G2-1).
 * Has SELECT-only on business tables and INSERT-only on audit_logs/request_logs.
 */
export function getAppPool(): pg.Pool {
  if (!appPool) {
    appPool = new pg.Pool({
      host: process.env.PGHOST || '127.0.0.1',
      port: Number(process.env.PGPORT || 5434),
      database: process.env.PGDATABASE || 'chatbox_admin',
      user: process.env.PGUSER || 'chatbox_app',
      password: process.env.PGPASSWORD,
      max: 10,
      idleTimeoutMillis: 30_000,
    });
  }
  return appPool;
}

/**
 * Migration / Staging Import connection pool (`chatbox_owner` per G2-1).
 * NEVER used by runtime chatbot tools or API routes.
 */
export function getOwnerPool(): pg.Pool {
  if (!ownerPool) {
    ownerPool = new pg.Pool({
      host: process.env.PGHOST || '127.0.0.1',
      port: Number(process.env.PGPORT || 5434),
      database: process.env.PGDATABASE || 'chatbox_admin',
      user: process.env.PG_MIGRATE_USER || 'chatbox_owner',
      password: process.env.PG_MIGRATE_PASSWORD,
      max: 4,
      idleTimeoutMillis: 15_000,
    });
  }
  return ownerPool;
}

export async function closePools(): Promise<void> {
  if (appPool) {
    await appPool.end();
    appPool = null;
  }
  if (ownerPool) {
    await ownerPool.end();
    ownerPool = null;
  }
}
