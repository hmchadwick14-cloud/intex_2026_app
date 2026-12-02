import pg from 'pg';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Only metadata and aggregate account compatibility counts are collected.
// No passwords, hashes, MFA secrets, emails, names or beneficiary rows are saved.
const expected = {
  user_account: ['accountid', 'userfirstname', 'userlastname', 'useremail', 'passwordhash', 'accountisactive'],
  staff_user: ['userid', 'staffrole', 'mfa_enabled'],
  staff_mfa_factor: ['staff_user_id', 'encrypted_totp_secret', 'verified_at', 'last_totp_step'],
  task: ['taskid', 'field_project_id', 'taskname', 'taskduedate', 'taskworkerid', 'taskstatus'],
  task_item: ['task_id', 'item_text', 'sort_order'],
  project: ['project_id', 'name', 'pillar_id'],
  field_project: ['project_id'],
  business: ['business_id', 'name', 'pillar_id'],
  pillar: ['pillarid', 'pillarname'],
  project_contact: ['project_id', 'account_id', 'relationship_type'],
  business_contact: ['business_id', 'account_id', 'relationship_type'],
  field_entry: ['entryid', 'client_entry_uuid', 'field_project_id', 'business_id', 'task_id', 'version', 'updated_at', 'upload_complete', 'reviewstatus', 'reviewfeedback', 'recordedbyuserid', 'is_public'],
  field_entry_metric: ['entryid', 'metrictype', 'metricvalue', 'currencycode'],
  field_entry_photo: ['photoid', 'entryid', 'storagepath', 'alt_text', 'client_photo_uuid', 'content_hash', 'image_data', 'withdrawn'],
  field_entry_photo_consent: ['photoid', 'personname', 'consentobtained', 'consentrecordedat', 'giver_name', 'guardian', 'is_child', 'publication_allowed', 'withdrawn'],
  field_entry_story_consent: ['entryid', 'personname', 'consentobtained', 'consentrecordedat', 'giver_name', 'guardian', 'is_child', 'publication_allowed', 'withdrawn'],
  audit_log: ['actor_user_id', 'action_name', 'table_name', 'record_key', 'details'],
  field_session: ['sid', 'sess', 'expire'],
  field_login_attempt: ['bucket_hash', 'window_start', 'attempts'],
  field_sync_operation: ['operation_id', 'actor_id', 'request_hash', 'response'],
  field_entry_expected_photo: ['entryid', 'client_photo_uuid', 'metadata'],
  field_entry_revision: ['entryid', 'actor_id', 'snapshot'],
  field_entry_conflict: ['conflict_id', 'entryid', 'actor_id', 'mine', 'theirs', 'resolved_at', 'resolved_by']
};

export async function inspectDatabase(client) {
  try {
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout = '10s'");
  const identity = (await client.query('SELECT current_database() AS database, current_user AS username, current_setting(\'server_version\') AS version')).rows[0];
  const columns = (await client.query("SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position")).rows;
  const constraints = (await client.query(`SELECT c.relname AS table_name, con.conname AS name,
    con.contype AS type, pg_get_constraintdef(con.oid) AS definition
    FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
    ORDER BY c.relname, con.conname`)).rows;
  const triggers = (await client.query(`SELECT event_object_table AS table_name, trigger_name, action_timing, event_manipulation
    FROM information_schema.triggers WHERE trigger_schema='public' ORDER BY event_object_table, trigger_name`)).rows;
  const missing = [];
  for (const [table, names] of Object.entries(expected)) {
    const present = columns.filter(c => c.table_name === table).map(c => c.column_name);
    if (!present.length) missing.push({ table, reason: 'Table missing' });
    else for (const column of names) if (!present.includes(column)) missing.push({ table, column, reason: 'Column missing' });
  }
  let staff = [];
  if (!missing.some(m => ['user_account', 'staff_user'].includes(m.table))) {
    staff = (await client.query(`SELECT s.staffrole AS role, u.accountisactive AS active,
      s.mfa_enabled, count(*)::integer AS accounts,
      count(*) FILTER (WHERE u.passwordhash ~ '^scrypt\\$[a-f0-9]{32}\\$[a-f0-9]{128}$')::integer AS compatible_passwords
      FROM user_account u JOIN staff_user s ON s.userid=u.accountid
      GROUP BY s.staffrole,u.accountisactive,s.mfa_enabled ORDER BY s.staffrole`)).rows;
  }
  const report = { inspectedAt: new Date().toISOString(), connected: true, readOnly: true, identity, columns, constraints, triggers, staff, missing };

    return report;
  } finally {
    await client.query('ROLLBACK').catch(() => {});
  }
}

async function main() {
const client = new pg.Client({
  host: process.env.PGHOST,
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD || undefined,
  connectionTimeoutMillis: 5000,
  application_name: 'srca-field-readonly-inspection'
});
const destination = new URL('../.local/database-inspection.json', import.meta.url);
await fs.mkdir(new URL('../.local/', import.meta.url), { recursive: true });
try {
  await client.connect();
  const report = await inspectDatabase(client);
  const { identity, staff, missing } = report;
  await fs.writeFile(destination, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(`Connected to ${identity.database} as ${identity.username}; PostgreSQL ${identity.version}.`);
  console.log('Read-only inspection saved to .local/database-inspection.json (ignored by Git).');
  console.log('No schema or application data was changed.');
  if (staff.length) console.table(staff);
  if (missing.length) {
    console.log(`The current Field App requires ${missing.length} missing tables/columns. No migration was applied.`);
    console.table(missing);
    process.exitCode = 2;
  } else {
    console.log('Required table/column names are present. Constraints and permissions still need review.');
  }
} catch (error) {
  const code = error.code || 'CONNECTION_FAILED';
  const explanations = {
    '28P01': 'PostgreSQL rejected the supplied password.',
    '28000': 'PostgreSQL authentication is required.',
    '3D000': 'The configured database does not exist. No database was created.',
    ECONNREFUSED: 'PostgreSQL did not accept a connection on the configured host/port.',
    '42501': 'The configured account does not have permission to inspect the schema.'
  };
  await fs.writeFile(destination, JSON.stringify({ inspectedAt: new Date().toISOString(), connected: false, code }, null, 2), { mode: 0o600 });
  console.error(explanations[code] || `Database inspection could not complete (${code}). Use the masked password launcher and check local PostgreSQL settings.`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}

}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
