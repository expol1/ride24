import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { migrations } from '../partner-e2e/schema.mjs';

test('local partner E2E payment schema and transaction run twice', async () => {
  const db = new PGlite();
  const sql = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const migration of migrations.slice(0, 2)) await db.exec(await sql(migration));
    const scenario = await sql('tests/partner-e2e/payment.sql');
    await db.exec(scenario);
    await db.exec(scenario);
  } finally { await db.close(); }
});
