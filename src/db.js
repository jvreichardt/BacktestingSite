import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbDir = path.resolve(__dirname, '../database');

const useSsl =
  process.env.DATABASE_SSL === 'true' ||
  Boolean(process.env.DATABASE_URL?.includes('sslmode=require'));

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
});

export function query(text, params) {
  return pool.query(text, params);
}

export async function initDb() {
  const maxAttempts = 10;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  const schemaSql = await fs.readFile(path.join(dbDir, 'schema.sql'), 'utf8');
  const seedSql = await fs.readFile(path.join(dbDir, 'seed.sql'), 'utf8');

  await pool.query(schemaSql);
  await pool.query(seedSql);
}
