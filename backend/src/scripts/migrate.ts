import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closePools, getOwnerPool } from '../db/pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

export async function runMigrations(): Promise<void> {
  const pool = getOwnerPool();
  const client = await pool.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename    VARCHAR(255) PRIMARY KEY,
        sha256      CHAR(64) NOT NULL,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const fullPath = path.join(MIGRATIONS_DIR, file);
      const sql = fs.readFileSync(fullPath, 'utf8');
      const sha256 = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');

      const existing = await client.query<{ sha256: string }>(
        'SELECT sha256 FROM schema_migrations WHERE filename = $1',
        [file]
      );

      if (existing.rowCount && existing.rows[0].sha256 === sha256) {
        console.log(`[migrate] Already applied (checksum verified): ${file}`);
        continue;
      }

      if (existing.rowCount && existing.rows[0].sha256 !== sha256) {
        throw new Error(
          `Migration checksum mismatch for ${file}! Expected ${existing.rows[0].sha256}, found ${sha256}`
        );
      }

      console.log(`[migrate] Applying ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename, sha256) VALUES ($1, $2)',
          [file, sha256]
        );
        await client.query('COMMIT');
        console.log(`[migrate] Applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(() => closePools())
    .catch((err) => {
      console.error('[migrate] Failed:', err);
      process.exit(1);
    });
}
