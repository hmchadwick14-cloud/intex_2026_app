import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { inspectDatabase } from '../scripts/inspect-database.js';
import { testDatabase } from './database.js';

test('read-only inspection detects migration 003 gaps without applying changes', async t => {
  const database = new PGlite();
  t.after(() => database.close());
  const schema = (await fs.readFile(new URL('./fixtures/website-schema.sql', import.meta.url), 'utf8'))
    .replace(/^\\.*$/gm, '').replace(/^SET .*;$/gm, '').replace(/^SELECT pg_catalog.set_config.*;$/gm, '');
  await database.exec(schema);
  const queries = [];
  const report = await inspectDatabase({ query: async sql => {
    queries.push(sql);
    return database.query(sql);
  } });
  assert.equal(report.readOnly, true);
  assert.ok(report.missing.some(m => m.table === 'field_session' && !m.column));
  assert.ok(report.missing.some(m => m.table === 'field_entry' && m.column === 'business_id'));
  assert.ok(queries.every(sql => /^(SELECT|SET LOCAL|BEGIN READ ONLY|ROLLBACK)/.test(sql)));
  assert.equal((await database.query("SELECT to_regclass('public.field_session') AS name")).rows[0].name, null);
});

test('compatible schema inspection exports role counts but never account credentials', async t => {
  const fixture = await testDatabase();
  t.after(fixture.close);
  const report = await inspectDatabase(fixture.pg);
  assert.deepEqual(report.missing, []);
  const workers = report.staff.find(row => row.role === 'field worker');
  assert.equal(workers.accounts, 2);
  assert.equal(workers.compatible_passwords, 2);
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('worker1@example.test'));
  assert.ok(!serialized.includes('test-only-password'));
  assert.ok(!serialized.includes('scrypt$'));
});
