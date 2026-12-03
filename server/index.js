import express from 'express';
import session from 'express-session';
import pgSession from 'connect-pg-simple';
import knex from 'knex';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { verifyPassword, verifyMfa, limitLogin } from './auth.js';
import { HttpError, syncEntry, uploadPhoto, completeEntry, snapshot, allowed } from './entries.js';
import { positiveId, uuid } from '../shared/validation.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const production = process.env.NODE_ENV === 'production';
export function createApp({ db, store } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 0));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'geolocation=(self), camera=(self)',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'" });
    if (production) {
      res.set('Strict-Transport-Security', 'max-age=31536000');
      if (!req.secure) return res.redirect(308, `${process.env.APP_ORIGIN}${req.originalUrl}`);
    }
    next();
  });
  app.get('/health', (req, res) => res.json({ status: 'ok', apiConfigured: !!db }));
  // Explicit allowlist: source code, .env, tests and reference checkout are never public.
  for (const name of ['index.html', 'manifest.json', 'sw.js', 'icon.svg', 'privacy.html']) app.get(`/${name}`, (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(root, name)); });
  app.get('/', (req, res) => res.redirect('./index.html'));
  for (const dir of ['assets', 'client', 'shared']) app.use(`/${dir}`, express.static(path.join(root, dir), { maxAge: 0 }));
  const api = express.Router();
  app.use('/api/field', api);
  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  if (!db) {
    api.use((req, res) => res.status(503).json({ message: 'The SRCA database is not configured. Ask your coordinator to connect this server. Your saved device data is unchanged.' }));
  } else {
    if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters.');
    const Store = pgSession(session);
    api.use(session({ name: 'srca.field.sid', secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false,
      store: store || new Store({ conObject: db.client.config.connection, tableName: 'field_session', createTableIfMissing: false }),
      cookie: { httpOnly: true, secure: production, sameSite: 'strict', maxAge: 8 * 3600000, path: '/api/field' } }));
    api.use(express.json({ limit: '96kb' }));
    api.use((req, res, next) => {
      if (!req.session.csrf) req.session.csrf = crypto.randomBytes(32).toString('hex');
      if (!['GET', 'HEAD'].includes(req.method) && (req.get('Origin') !== process.env.APP_ORIGIN || req.get('X-CSRF-Token') !== req.session.csrf)) return res.status(403).json({ message: 'Request verification expired. Sign in again.' });
      next();
    });
    api.get('/session', (req, res) => res.json({ csrf: req.session.csrf }));
    const roles = (process.env.FIELD_ROLES || 'field worker').split(',').map(x => x.trim().toLowerCase());
    api.post('/login', async (req, res) => {
      const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
      if (!await limitLogin(db, `ip:${req.ip}`) || !await limitLogin(db, `email:${email}`)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
      const account = await db('user_account as u').join('staff_user as s', 's.userid', 'u.accountid').select('u.*', 's.staffrole', 's.mfa_enabled').whereRaw('lower(u.useremail) = ?', [email]).first();
      const password = typeof req.body.password === 'string' && req.body.password.length <= 128 ? req.body.password : '';
      const verified = await verifyPassword(password, account?.passwordhash);
      if (!verified || !account?.accountisactive || !roles.includes(String(account.staffrole).toLowerCase())) throw new HttpError(401, 'Sign-in failed. Check your account and credentials.');
      if (!await db.transaction(trx => verifyMfa(trx, account, req.body.code, process.env.MFA_ENCRYPTION_KEY))) throw new HttpError(401, 'A valid staff authenticator code is required. Contact your coordinator if MFA is not enrolled.');
      await new Promise((resolve, reject) => req.session.regenerate(e => e ? reject(e) : resolve()));
      req.session.accountId = account.accountid;
      req.session.mfaVerified = account.mfa_enabled;
      req.session.csrf = crypto.randomBytes(32).toString('hex');
      await db('audit_log').insert({ actor_user_id: account.accountid, action_name: 'field.login', table_name: 'user_account', record_key: String(account.accountid) });
      res.json({ csrf: req.session.csrf, user: { id: account.accountid, name: `${account.userfirstname} ${account.userlastname}` } });
    });
    api.post('/logout', (req, res, next) => req.session.destroy(err => { if (err) return next(err); res.clearCookie('srca.field.sid', { path: '/api/field' }); res.json({ signedOut: true }); }));
    api.use(async (req, res, next) => {
      const user = req.session.accountId && await db('user_account as u').join('staff_user as s', 's.userid', 'u.accountid').where({ 'u.accountid': req.session.accountId, 'u.accountisactive': true }).select('u.accountid', 'u.userfirstname', 'u.userlastname', 's.staffrole', 's.mfa_enabled').first();
      if (!user || !roles.includes(String(user.staffrole).toLowerCase()) || (user.mfa_enabled && !req.session.mfaVerified) || (production && !user.mfa_enabled)) throw new HttpError(401, 'Sign in again to synchronize. Device data has been retained.');
      req.worker = user.accountid;
      req.workerName = `${user.userfirstname} ${user.userlastname}`;
      next();
    });
    api.get('/me', (req, res) => res.json({ user: { id: req.worker, name: req.workerName }, csrf: req.session.csrf }));
    api.get('/reference', async (req, res) => {
      const projects = await db('project as p').join('field_project as f', 'f.project_id', 'p.project_id').where(function () {
        this.where('p.publication_status', 'published')
          .orWhereExists(db('task').select(db.raw('1')).whereRaw('task.field_project_id = p.project_id').where('taskworkerid', req.worker))
          .orWhereExists(db('project_contact').select(db.raw('1')).whereRaw('project_contact.project_id = p.project_id').where({ account_id: req.worker, relationship_type: 'field worker' }));
      }).select('p.project_id as id', 'p.name', 'p.pillar_id as pillarId')
        .select(db.raw(`(
          EXISTS (SELECT 1 FROM task t WHERE t.field_project_id = p.project_id AND t.taskworkerid = ?)
          OR EXISTS (SELECT 1 FROM project_contact pc WHERE pc.project_id = p.project_id AND pc.account_id = ? AND pc.relationship_type = ?)
        ) AS "assignedToYou"`, [req.worker, req.worker, 'field worker']))
        .orderBy('p.project_id').limit(501);
      const businesses = await db('business as b').join('business_contact as c', 'c.business_id', 'b.business_id').where({ 'c.account_id': req.worker, 'c.relationship_type': 'field worker' }).select('b.business_id as id', 'b.name', 'b.pillar_id as pillarId').limit(501);
      if (projects.length > 500 || businesses.length > 500) throw new HttpError(413, 'Too many assignments for this device. Ask your coordinator to narrow your assigned area.');
      const pillars = await db('pillar').select('pillarid as id', 'pillarname as name').orderBy('pillarid');
      res.json({ projects, businesses, pillars });
    });
    api.post('/projects', async (req, res) => {
      const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
      const pillarId = Number(req.body.pillarId);
      if (!name || name.length > 255 || !description || description.length > 10000 || !positiveId(pillarId)) {
        throw new HttpError(400, 'Enter a project name, description, and valid pillar.');
      }
      const project = await db.transaction(async trx => {
        const pillar = await trx('pillar').where('pillarid', pillarId).first();
        if (!pillar) throw new HttpError(400, 'Choose an existing pillar.');
        const [created] = await trx('project').insert({ pillar_id: pillarId, name, description, publication_status: 'published', project_type: 'field' }).returning(['project_id', 'pillar_id', 'name']);
        await trx('field_project').insert({ project_id: created.project_id });
        await trx('project_contact').insert({ project_id: created.project_id, account_id: req.worker, relationship_type: 'field worker' });
        await trx('audit_log').insert({ actor_user_id: req.worker, action_name: 'field.project.create', table_name: 'project', record_key: String(created.project_id) });
        return { id: created.project_id, pillarId: created.pillar_id, name: created.name };
      });
      res.status(201).json({ project });
    });
    api.get('/reports', async (req, res) => {
      const after = Number(req.query.after || 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, 'Invalid page.');
      const reports = await db('task as t').join('project as p', 'p.project_id', 't.field_project_id').where('t.taskworkerid', req.worker).where('t.taskid', '>', after).select('t.taskid as id', 't.taskname as title', 't.taskduedate as due', 't.taskstatus as status', 't.field_project_id as projectId', 'p.name as project', 'p.pillar_id as pillarId').orderBy('t.taskid').limit(50);
      for (const r of reports) {
        r.instructions = (await db('task_item').where('task_id', r.id).orderBy('sort_order')).map(i => i.item_text); r.worker = req.workerName;
        const entry = await db('field_entry').where('task_id', r.id).select('entryid', 'reviewstatus', 'upload_complete').first();
        if (entry) { r.entryId = entry.entryid; r.status = !entry.upload_complete ? 'Pending photo uploads' : ({ pending: 'Pending Review', approved: 'Approved', rejected: 'Revision Required' }[entry.reviewstatus]); }
      }
      res.json({ reports, next: reports.length === 50 ? reports.at(-1).id : null });
    });
    api.get('/entries', async (req, res) => {
      const after = Number(req.query.after || 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, 'Invalid page.');
      const since = req.query.since;
      if (since && (typeof since !== 'string' || !Number.isFinite(Date.parse(since)))) throw new HttpError(400, 'Invalid synchronization date.');
      const checkedAt = new Date().toISOString();
      const query = db('field_entry as e').where(function () { this.where(function () { this.whereNull('e.task_id').where('e.recordedbyuserid', req.worker); }).orWhereExists(db('task').select(db.raw('1')).whereRaw('task.taskid = e.task_id').where('taskworkerid', req.worker)); });
      if (after) query.where('e.entryid', '<', after);
      if (since) query.where('e.updated_at', '>=', since);
      const rows = await query.orderBy('e.entryid', 'desc').limit(5);
      res.json({ entries: await Promise.all(rows.map(row => snapshot(db, row))), next: rows.length === 5 ? rows.at(-1).entryid : null, checkedAt });
    });
    api.get('/entries/:id', async (req, res) => {
      if (!positiveId(Number(req.params.id))) throw new HttpError(400, 'Invalid entry.');
      const row = await db('field_entry').where('entryid', Number(req.params.id)).first();
      if (!row || !await allowed(db, req.worker, row)) throw new HttpError(404, 'Report unavailable.');
      res.json({ entry: await snapshot(db, row) });
    });
    api.post('/sync', async (req, res) => res.json(await syncEntry(db, req.worker, req.body)));
    api.post('/entries/:id/complete', async (req, res) => {
      if (!positiveId(Number(req.params.id))) throw new HttpError(400, 'Invalid entry.');
      res.json(await completeEntry(db, req.worker, Number(req.params.id), req.body.version));
    });
    api.put('/entries/:id/photos/:photoId', express.raw({ type: 'image/jpeg', limit: '220kb' }), async (req, res) => {
      if (!positiveId(Number(req.params.id)) || !uuid(req.params.photoId) || !Buffer.isBuffer(req.body)) throw new HttpError(400, 'Invalid photo upload.');
      let meta;
      try { meta = await sharp(req.body, { limitInputPixels: 2000000 }).metadata(); }
      catch { throw new HttpError(422, 'The uploaded file is not a readable JPEG photo.'); }
      if (meta.format !== 'jpeg' || !meta.width || Math.max(meta.width, meta.height) > 1280) throw new HttpError(422, 'Upload a resized JPEG photo.');
      // Decode and re-encode to reject malformed data and remove EXIF/GPS metadata.
      const bytes = await sharp(req.body, { limitInputPixels: 2000000 }).jpeg({ quality: 80 }).toBuffer();
      res.json(await uploadPhoto(db, req.worker, Number(req.params.id), { id: req.params.photoId }, bytes));
    });
    api.get('/photos/:id', async (req, res) => {
      if (!uuid(req.params.id)) throw new HttpError(400, 'Invalid photo.');
      const p = await db('field_entry_photo').where({ client_photo_uuid: req.params.id, withdrawn: false }).first();
      const row = p && await db('field_entry').where('entryid', p.entryid).first();
      if (!row || !await allowed(db, req.worker, row)) throw new HttpError(404, 'Photo unavailable.');
      res.type('jpeg').send(p.image_data);
    });
    api.post('/entries/:id/withdraw', async (req, res) => {
      if (!positiveId(Number(req.params.id))) throw new HttpError(400, 'Invalid entry.');
      await db.transaction(async trx => {
        const row = await trx('field_entry').where('entryid', Number(req.params.id)).forUpdate().first();
        if (!row || !await allowed(trx, req.worker, row)) throw new HttpError(404, 'Report unavailable.');
        await trx('field_entry').where('entryid', row.entryid).update({ is_public: false });
        await trx('field_entry_story_consent').where('entryid', row.entryid).update({ withdrawn: true, publication_allowed: false });
        await trx('field_entry_photo_consent').whereIn('photoid', trx('field_entry_photo').where('entryid', row.entryid).select('photoid')).update({ withdrawn: true, publication_allowed: false });
        await trx('audit_log').insert({ actor_user_id: req.worker, action_name: 'field.withdraw', table_name: 'field_entry', record_key: String(row.entryid) });
      });
      res.json({ withdrawn: true });
    });
  }
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || (err.type === 'entity.too.large' ? 413 : 503);
    res.status(status).json({ message: err instanceof HttpError ? err.message : status === 413 ? 'This report is too large. Shorten notes or reduce the number of photos/consent subjects, then correct the report and resubmit.' : 'Service unavailable. Saved data is retained; try again or contact your coordinator.' });
  });
  return app;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let db;
  if (process.env.PGHOST && process.env.PGDATABASE) {
    const connection = { host: process.env.PGHOST, port: Number(process.env.PGPORT || 5432), database: process.env.PGDATABASE, user: process.env.PGUSER, password: process.env.PGPASSWORD };
    if (production) {
      if (!process.env.APP_ORIGIN?.startsWith('https://') || !process.env.PGSSL_CA_FILE || !process.env.MFA_ENCRYPTION_KEY) throw new Error('Production requires HTTPS origin, database CA and existing MFA key.');
      connection.ssl = { ca: fs.readFileSync(process.env.PGSSL_CA_FILE, 'utf8'), rejectUnauthorized: true };
    }
    db = knex({ client: 'pg', connection, pool: { min: 0, max: 5 } });
  } else if (production) throw new Error('Production database is required.');
  createApp({ db }).listen(Number(process.env.PORT || 8081), process.env.HOST || '127.0.0.1', () => console.log(`SRCA Field App: http://localhost:${process.env.PORT || 8081}${db ? '' : ' (database not configured)'}`));
}
