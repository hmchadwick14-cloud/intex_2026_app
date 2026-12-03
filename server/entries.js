import crypto from 'node:crypto';
import { validateEntry, uuid } from '../shared/validation.js';
import { digest } from './auth.js';
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const dateOnly = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const consentOut = c => ({ person: c.personname, giver: c.giver_name || '', obtained: c.consentobtained, at: c.consentrecordedat, child: c.is_child, guardian: c.guardian, publication: c.publication_allowed, withdrawn: c.withdrawn });
const consentIn = c => ({ personname: c.person, giver_name: c.giver, consentobtained: c.obtained, consentrecordedat: c.at, is_child: c.child, guardian: c.guardian, publication_allowed: c.publication, withdrawn: c.withdrawn });
export async function allowed(trx, user, row) {
  if (row.task_id) return !!await trx('task').where({ taskid: row.task_id, taskworkerid: user }).first();
  return row.recordedbyuserid === user;
}
export async function subjectAllowed(trx, user, e) {
  if (e.taskId) {
    const task = await trx('task').where({ taskid: e.taskId, taskworkerid: user }).first();
    if (!task || e.subjectKind !== 'project' || task.field_project_id !== e.subjectId) fail(403, 'This report is not assigned to you.');
  }
  let subject;
  if (e.subjectKind === 'project') {
    subject = await trx('project as p').join('field_project as f', 'f.project_id', 'p.project_id').where('p.project_id', e.subjectId).select('p.*').first();
    const assignment = await trx('task').where({ field_project_id: e.subjectId, taskworkerid: user }).first();
    const contact = await trx('project_contact').where({ project_id: e.subjectId, account_id: user, relationship_type: 'field worker' }).first();
    if (subject?.publication_status !== 'published' && !assignment && !contact) fail(403, 'Project access has changed. Contact your coordinator.');
  } else {
    subject = await trx('business').where('business_id', e.subjectId).first();
    if (!await trx('business_contact').where({ business_id: e.subjectId, account_id: user, relationship_type: 'field worker' }).first()) fail(403, 'Business access has changed. Contact your coordinator.');
  }
  if (!subject || subject.pillar_id !== e.pillarId) fail(400, 'The selected pillar does not match the project or business.');
}
export async function snapshot(trx, row) {
  const metrics = await trx('field_entry_metric').where('entryid', row.entryid);
  const photos = await trx('field_entry_photo').where({ entryid: row.entryid, withdrawn: false }).select('photoid', 'client_photo_uuid', 'alt_text');
  const project = row.field_project_id ? await trx('project').where('project_id', row.field_project_id).first() : await trx('business').where('business_id', row.business_id).first();
  const author = await trx('user_account').where('accountid', row.recordedbyuserid).select('userfirstname', 'userlastname').first();
  return {
    id: row.client_entry_uuid, serverId: row.entryid, version: row.version, baseVersion: row.version,
    taskId: row.task_id, subjectKind: row.business_id ? 'business' : 'project', subjectId: row.business_id || row.field_project_id,
    pillarId: project?.pillar_id, title: project?.name || 'Field report', type: row.entrytype, date: dateOnly(row.entrydate),
    latitude: row.latitude == null ? null : Number(row.latitude), longitude: row.longitude == null ? null : Number(row.longitude),
    description: row.story_text || '', note: row.note || '', metrics: Object.fromEntries(metrics.map(m => [m.metrictype, Number(m.metricvalue)])),
    photos: await Promise.all(photos.map(async p => ({ id: p.client_photo_uuid, alt: p.alt_text || '', noPeople: !(await trx('field_entry_photo_consent').where('photoid', p.photoid).first()), consents: (await trx('field_entry_photo_consent').where('photoid', p.photoid)).map(consentOut), remote: true }))),
    storyConsents: (await trx('field_entry_story_consent').where('entryid', row.entryid)).map(consentOut),
    reviewStatus: row.reviewstatus, feedback: row.reviewfeedback || '', uploadComplete: row.upload_complete,
    author: `${author?.userfirstname || ''} ${author?.userlastname || ''}`.trim(), updatedAt: row.updated_at, submittedAt: row.createdat
  };
}
export async function syncEntry(db, user, body) {
  const { operationId, entry: e, resolutionId } = body;
  if (!uuid(operationId)) fail(400, 'Invalid operation identifier.');
  const errors = validateEntry(e);
  if (errors.length) fail(422, errors.join(' '));
  if (!Number.isInteger(e.baseVersion) || e.baseVersion < 0) fail(400, 'Invalid base version.');
  const hash = digest(JSON.stringify(body));
  return db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [operationId]);
    const receipt = await trx('field_sync_operation').where('operation_id', operationId).first();
    if (receipt) {
      if (receipt.actor_id !== user || receipt.request_hash !== hash) fail(409, 'An operation identifier was reused with different content.');
      return receipt.response;
    }
    await subjectAllowed(trx, user, e);
    // Serializes creates for the same assignment as well as UUID retries.
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [e.taskId ? `task:${e.taskId}` : e.id]);
    let row = await trx('field_entry').where(e.taskId ? { task_id: e.taskId } : { client_entry_uuid: e.id }).forUpdate().first();
    if (row && !await allowed(trx, user, row)) fail(403, 'You cannot edit this report.');
    if (row && (row.task_id || null) !== (e.taskId || null)) fail(409, 'Assignment links cannot be changed by a field worker.');
    if (row?.reviewstatus === 'approved') fail(409, 'Approved reports are locked. Ask your coordinator for a new assignment.');
    if (row && !row.upload_complete) fail(409, 'The previous submission still has photos waiting to upload. Finish that upload before editing the report.');
    let conflict;
    if (resolutionId) {
      if (!uuid(resolutionId)) fail(400, 'Invalid conflict identifier.');
      conflict = await trx('field_entry_conflict').where({ conflict_id: resolutionId, actor_id: user }).forUpdate().first();
      if (!conflict || conflict.resolved_at || !row || conflict.entryid !== row.entryid) fail(409, 'This conflict is no longer available.');
    }
    const recordReceipt = async response => {
      await trx('field_sync_operation').insert({ operation_id: operationId, actor_id: user, request_hash: hash, response: JSON.stringify(response) });
      return response;
    };
    if (row && row.version !== e.baseVersion) {
      const theirs = await snapshot(trx, row);
      const id = crypto.randomUUID();
      await trx('field_entry_conflict').insert({ conflict_id: id, entryid: row.entryid, actor_id: user, mine: JSON.stringify(e), theirs: JSON.stringify(theirs) });
      if (conflict) await trx('field_entry_conflict').where('conflict_id', resolutionId).update({ resolved_at: trx.fn.now(), resolved_by: user });
      return recordReceipt({ conflict: { id, mine: e, theirs, at: new Date().toISOString() } });
    }
    if (!row && e.baseVersion !== 0) fail(409, 'The original report is unavailable.');
    if (row) await trx('field_entry_revision').insert({ entryid: row.entryid, actor_id: user, snapshot: JSON.stringify(await snapshot(trx, row)) });
    const data = { field_project_id: e.subjectKind === 'project' ? e.subjectId : null, business_id: e.subjectKind === 'business' ? e.subjectId : null,
      entrytype: e.type, entrydate: e.date, latitude: e.latitude, longitude: e.longitude, note: e.note, story_text: e.description,
      reviewstatus: 'pending', reviewfeedback: null, reviewedat: null, reviewedbyuserid: null, is_public: false,
      upload_complete: e.photos.length === 0, synced_at: e.photos.length ? null : trx.fn.now() };
    if (row) [row] = await trx('field_entry').where('entryid', row.entryid).update(data).returning('*');
    else [row] = await trx('field_entry').insert({ ...data, client_entry_uuid: e.id, recordedbyuserid: user, task_id: e.taskId || null }).returning('*');
    await trx('field_entry_metric').where('entryid', row.entryid).del();
    if (Object.keys(e.metrics).length) await trx('field_entry_metric').insert(Object.entries(e.metrics).map(([metrictype, metricvalue]) => ({ entryid: row.entryid, metrictype, metricvalue, currencycode: metrictype === 'monthly revenue' ? 'SBD' : null })));
    await trx('field_entry_story_consent').where('entryid', row.entryid).del();
    if (e.storyConsents.length) await trx('field_entry_story_consent').insert(e.storyConsents.map(c => ({ entryid: row.entryid, ...consentIn(c) })));
    await trx('field_entry_expected_photo').where('entryid', row.entryid).del();
    if (e.photos.length) await trx('field_entry_expected_photo').insert(e.photos.map(p => ({ entryid: row.entryid, client_photo_uuid: p.id, metadata: JSON.stringify(p) })));
    const existing = await trx('field_entry_photo').where('entryid', row.entryid);
    for (const p of existing) {
      const selected = e.photos.find(x => x.id === p.client_photo_uuid);
      await trx('field_entry_photo').where('photoid', p.photoid).update({ withdrawn: !selected });
      // Existing photo IDs are immutable including consent: don't revive withdrawn consent.
      if (selected && p.withdrawn) fail(422, 'A withdrawn photo cannot be reused. Capture a new photo with renewed consent.');
    }
    if (conflict) await trx('field_entry_conflict').where('conflict_id', resolutionId).update({ resolved_at: trx.fn.now(), resolved_by: user });
    await trx('audit_log').insert({ actor_user_id: user, action_name: conflict ? 'field.conflict.resolve' : 'field.submit', table_name: 'field_entry', record_key: String(row.entryid), details: JSON.stringify({ version: row.version, operationId }) });
    return recordReceipt({ accepted: true, serverId: row.entryid, canonicalId: row.client_entry_uuid, version: row.version, reviewStatus: 'pending' });
  });
}
export async function uploadPhoto(db, user, entryId, photo, bytes) {
  return db.transaction(async trx => {
    const row = await trx('field_entry').where('entryid', entryId).forUpdate().first();
    if (!row || !await allowed(trx, user, row)) fail(404, 'Report unavailable.');
    if (row.reviewstatus === 'approved') fail(409, 'Approved report is locked.');
    const expected = await trx('field_entry_expected_photo').where({ entryid: entryId, client_photo_uuid: photo.id }).first();
    if (!expected) fail(409, 'Photo is no longer part of this submission.');
    photo = expected.metadata;
    const hash = digest(bytes);
    const old = await trx('field_entry_photo').where('client_photo_uuid', photo.id).first();
    if (old) {
      if (old.entryid !== entryId || old.content_hash !== hash) fail(409, 'Photo identifier already belongs to different content.');
      return { received: true, id: photo.id };
    }
    const [created] = await trx('field_entry_photo').insert({ entryid: entryId, client_photo_uuid: photo.id, content_hash: hash, image_data: bytes, storagepath: `/api/field/photos/${photo.id}`, alt_text: photo.alt }).returning('photoid');
    if (photo.consents.length) await trx('field_entry_photo_consent').insert(photo.consents.map(c => ({ photoid: created.photoid, ...consentIn(c) })));
    return { received: true, id: photo.id };
  });
}
export async function completeEntry(db, user, id, version) {
  return db.transaction(async trx => {
    let row = await trx('field_entry').where('entryid', id).forUpdate().first();
    if (!row || !await allowed(trx, user, row)) fail(404, 'Report unavailable.');
    if (!row.upload_complete && row.version !== version) fail(409, 'Report changed while photos uploaded. Refresh before continuing.');
    const missing = await trx('field_entry_expected_photo as e').leftJoin('field_entry_photo as p', function () { this.on('p.entryid', 'e.entryid').andOn('p.client_photo_uuid', 'e.client_photo_uuid'); }).where('e.entryid', id).whereNull('p.photoid').first();
    if (missing) fail(409, 'Some photos have not arrived. Retry uploads.');
    if (!row.upload_complete) [row] = await trx('field_entry').where('entryid', id).update({ upload_complete: true, synced_at: trx.fn.now() }).returning('*');
    return { received: true, version: row.version, reviewStatus: row.reviewstatus };
  });
}
