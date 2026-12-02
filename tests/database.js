import { PGlite } from '@electric-sql/pglite';
import knex from 'knex';
import ClientPG from 'knex/lib/dialects/postgres/index.js';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
// Test-only embedded PostgreSQL. Production always uses the real pg driver.
export async function testDatabase() {
  const pg = new PGlite();
  const schema = (await fs.readFile(new URL('./fixtures/website-schema.sql', import.meta.url), 'utf8'))
    .replace(/^\\.*$/gm, '').replace(/^SET .*;$/gm, '').replace(/^SELECT pg_catalog.set_config.*;$/gm, '');
  await pg.exec(schema);
  await pg.exec(await fs.readFile(new URL('../migrations/004_field_app.sql', import.meta.url), 'utf8'));
  class EmbeddedPG extends ClientPG {
    async acquireRawConnection() { return {}; }
    async destroyRawConnection() {}
    async _query(connection, query) {
      const result = await pg.query(query.sql, query.bindings || []);
      query.response = { rows: result.rows, rowCount: result.affectedRows, command: query.sql.trim().split(/\s+/)[0].toUpperCase() };
      return query;
    }
  }
  const db = knex({ client: EmbeddedPG, connection: {}, pool: { min: 0, max: 1 } });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = `scrypt$${salt}$${(await promisify(crypto.scrypt)('test-only-password', salt, 64)).toString('hex')}`;
  await db('pillar').insert({ pillarid: 1, pillarname: 'Education' });
  for (const id of [1, 2, 3]) {
    await db('user_account').insert({ accountid: id, userfirstname: `Worker ${id}`, userlastname: 'Test', useremail: `worker${id}@example.test`, country: 'Solomon Islands', passwordhash: hash });
    await db('staff_user').insert({ userid: id, staffrole: id === 3 ? 'visitor' : 'field worker', mfa_enabled: false });
  }
  await db.transaction(async trx => {
    await trx('project').insert({ project_id: 1, pillar_id: 1, name: 'Test school', description: 'Synthetic test fixture', project_type: 'field', publication_status: 'published' });
    await trx('field_project').insert({ project_id: 1 });
  });
  await db('project_contact').insert([1, 2].map(id => ({ project_id: 1, account_id: id, relationship_type: 'field worker' })));
  await db('business').insert({ business_id: 1, pillar_id: 1, name: 'Test business', description: 'Synthetic fixture' });
  await db('business_contact').insert({ business_id: 1, account_id: 1, relationship_type: 'field worker' });
  await db('task').insert({ taskid: 1, field_project_id: 1, taskname: 'Test field report', taskduedate: '2026-12-10', taskworkerid: 1, taskstatus: 'Not Started' });
  await db('task_item').insert({ task_id: 1, item_text: 'Record synthetic test results', sort_order: 1 });
  return { db, pg, close: async () => { await db.destroy(); await pg.close(); } };
}
export function entry(overrides = {}) {
  return { id: crypto.randomUUID(), baseVersion: 0, taskId: null, subjectKind: 'project', subjectId: 1, pillarId: 1,
    type: 'people served', date: '2026-12-01', latitude: -9.43, longitude: 159.95,
    metrics: { 'people served': 10 }, description: 'Synthetic visit', note: '', photos: [], storyConsents: [], ...overrides };
}
