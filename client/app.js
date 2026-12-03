import * as store from './storage.js';
import { api, setCsrf, refresh, sync, syncing, loadOlder } from './sync.js';
import { compress } from './photos.js';
import { types, metricNames, validateEntry, mergeVersions } from '../shared/validation.js';
const main = document.querySelector('#main'), nav = document.querySelector('#navigation');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const button = (label, action, id = '', secondary = true) => `<button type="button" ${secondary ? 'class="secondary"' : ''} data-action="${action}" data-id="${esc(id)}">${label}</button>`;
const date = value => value ? String(value).slice(0, 10) : 'Not supplied';
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const typeLabels = { visit: 'Project Visit', 'people served': 'People Served', 'business metrics': 'Business Metrics', story: 'Story' };
let user, page = 'login', editor, editingStamp, dirty = false, processing = false, reference = { projects: [], businesses: [], pillars: [] }, reports = [], urls = [], conflictEntry, preview, registration, installPrompt;
function message(text = '') { document.querySelector('#notice').textContent = text; }
function connection() { document.querySelector('#connection').textContent = navigator.onLine ? 'Connection available' : 'Offline'; }
function render(html) { for (const url of urls) URL.revokeObjectURL(url); urls = []; main.innerHTML = html; }
function status(e) { return ({ draft: 'Draft · saved on device', queued: 'Waiting for sync', uploading: 'Uploading', failed: 'Sync failed · saved on device', conflict: 'Conflict · choose versions', synced: ({ approved: 'Approved', rejected: 'Revision required', pending: 'Received · pending review' }[e.reviewStatus] || 'Received by server') })[e.state] || 'Saved on device'; }
async function login() {
  page = 'login'; nav.hidden = true;
  const saved = await store.vaults();
  render(`<section class="login"><h1>Your field workspace</h1><p>Sign in online to download your assigned field reports.</p><form id="login-form"><label for="email">Staff email</label><input id="email" name="email" type="email" autocomplete="username" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="128" required><label for="code">Authenticator code, if enrolled</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"><button>Sign In</button></form>${saved.length ? `<h2>Previously signed in?</h2><p>Use your device passphrase to work offline.</p><form id="offline-form"><label for="workspace">Device workspace</label><select id="workspace" name="workspace">${saved.map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('')}</select><label for="offline-pass">Device passphrase</label><input id="offline-pass" name="passphrase" type="password" autocomplete="off" minlength="10" required><button class="secondary">Unlock offline workspace</button></form>` : ''}<p><a href="./privacy.html">Field data privacy</a></p><small>First use requires your authorized SRCA staff account. Facebook sign-in is not configured.</small></section>`);
}
async function unlockScreen(account) {
  const existing = (await store.vaults()).some(v => v.id === String(account.id));
  page = 'unlock';
  render(`<section class="login"><h1>${existing ? 'Unlock' : 'Protect'} this workspace</h1><p>Signed in as ${esc(account.name)}.</p><p>${existing ? 'Enter your device passphrase to access saved reports.' : 'Choose a separate device passphrase, at least 10 characters. It encrypts reports and photos. Keep it safe: it cannot be reset without losing unsynchronized data.'}</p><form id="unlock-form"><label for="device-pass">Device passphrase</label><input id="device-pass" name="passphrase" type="password" autocomplete="off" minlength="10" required>${existing ? '' : '<label for="confirm-pass">Confirm device passphrase</label><input id="confirm-pass" name="confirm" type="password" autocomplete="off" minlength="10" required>'}<button>Open workspace</button></form></section>`);
  user = account;
}
async function opened(profile) {
  user = profile; nav.hidden = false;
  reference = await store.get('cache', 'reference') || { projects: [], businesses: [], pillars: [] };
  reports = await store.get('cache', 'reports') || [];
  await go('home');
  navigator.storage?.persist?.().catch(() => {});
  await runSync();
}
async function go(next) {
  if (processing) throw new Error('Wait until the photos finish processing.');
  if (dirty && !confirm('Leave this form without saving the latest changes?')) return;
  dirty = false; editor = undefined; page = next;
  document.querySelectorAll('[data-page]').forEach(b => b.setAttribute('aria-current', b.dataset.page === next ? 'page' : 'false'));
  if (next === 'home') await home();
  else if (next === 'reports') await reportList();
  else if (next === 'new') await openEditor();
  else if (next === 'sync') await syncScreen();
  else if (next === 'records') await records();
  main.focus();
}
const reportCard = r => `<article><h3>${esc(r.title)}</h3><p>${esc(r.project)}</p><p>Due ${esc(date(r.due))} · ${esc(r.worker)}</p><span class="badge">${esc(r.status || 'Not Started')}</span><div class="actions">${button('Open Field Report', 'report', r.id)}</div></article>`;
async function home() {
  const entries = await store.all('entry');
  render(`<h1>Welcome, ${esc(user.name)}</h1><p>Your field work, ready wherever you are.</p><div class="summary"><div><strong>${reports.length}</strong>Assigned field reports</div><div><strong>${entries.filter(e => ['queued', 'failed', 'uploading'].includes(e.state)).length}</strong>Waiting for sync</div><div><strong>${entries.filter(e => e.state === 'conflict').length}</strong>Conflicts to resolve</div><div><strong>${entries.filter(e => e.state === 'draft').length}</strong>Saved drafts</div></div><div class="actions">${button('Record project update', 'new', '', false)}${button('Add a project', 'add-project')}${button('My records', 'records')}</div><h2>Upcoming field reports</h2>${reports.length ? [...reports].sort((a, b) => String(a.due).localeCompare(String(b.due))).slice(0, 5).map(reportCard).join('') : '<p>No downloaded assignments. Synchronize online to check with SRCA.</p>'}<h2>Recently saved</h2>${entries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 3).map(entryCard).join('') || '<p>No saved reports yet.</p>'}<div class="actions">${button('Sync now', 'sync-now')}${button('Lock and sign out', 'logout')}${installPrompt ? button('Install app', 'install') : ''}${registration?.waiting ? button('Apply app update', 'update') : ''}</div><small>On a shared phone, lock the workspace before handing it to anyone else.</small>`);
}
function addProjectScreen() {
  page = 'add-project';
  render(`<h1>Add a project</h1><p>This creates an active field project in the SRCA database and assigns it to your account.</p><form id="project-form"><label for="project-name">Project name</label><input id="project-name" name="name" maxlength="255" required><label for="project-pillar">Pillar</label><select id="project-pillar" name="pillarId" required><option value="">Select a pillar</option>${reference.pillars.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><label for="project-description">Project details</label><textarea id="project-description" name="description" rows="6" maxlength="10000" required></textarea><div class="actions"><button type="submit" ${!navigator.onLine || !reference.pillars.length ? 'disabled' : ''}>Create active project</button>${button('Cancel', 'home')}</div>${!reference.pillars.length ? '<p class="muted">No pillars are available. Contact your coordinator before creating a project.</p>' : ''}</form>`);
}
async function reportList() { render(`<h1>Assigned Field Reports</h1><div class="actions">${button('My records & review status', 'records')}</div>${reports.map(reportCard).join('') || '<p>No assignments downloaded. Connect and select Sync Now.</p>'}`); }
function entryCard(e) {
  return `<article><h3>${esc(e.title || reference[e.subjectKind === 'business' ? 'businesses' : 'projects'].find(p => p.id === e.subjectId)?.name || 'Field report')}</h3><p>${esc(date(e.date))} · ${esc(typeLabels[e.type] || 'Draft')}</p><span class="badge">${esc(status(e))}</span>${e.feedback ? `<p>Review feedback: ${esc(e.feedback)}</p>` : ''}${e.error ? `<p class="error">${esc(e.error)}</p>` : ''}<div class="actions">${e.state === 'conflict' ? button('Resolve conflict', 'conflict', e.id) : button('Open report', 'entry', e.id)}${e.state === 'failed' && !e.receipt && [400, 413, 422].includes(e.errorStatus) ? button('Correct report', 'correct', e.id) : ''}</div></article>`;
}
async function records() { render(`<h1>My records & review status</h1><p>Saved device reports and downloaded server records. Download older records before heading offline.</p>${(await store.all('entry')).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map(entryCard).join('') || '<p>No saved reports.</p>'}${await store.get('cache', 'olderEntries') ? `<div class="actions">${button('Download older records', 'older')}</div>` : ''}`); }
async function syncScreen() {
  const entries = await store.all('entry'), last = await store.get('cache', 'lastSync');
  render(`<h1>Sync status</h1><p>${navigator.onLine ? 'Connection available. Server receipt confirms delivery.' : 'Offline. Your saved work stays on this device.'}</p><p>Last successful server check: ${last ? esc(new Date(last).toLocaleString()) : 'Not yet'}</p><div class="summary"><div><strong>${entries.filter(e => ['queued', 'uploading', 'failed'].includes(e.state)).length}</strong>Pending reports</div><div><strong>${entries.filter(e => ['queued', 'uploading', 'failed'].includes(e.state)).reduce((n, e) => n + e.photos.filter(p => !p.remote && !e.uploaded?.includes(p.id)).length, 0)}</strong>Pending photos</div><div><strong>${entries.filter(e => e.state === 'synced').length}</strong>Received by server</div><div><strong>${entries.filter(e => e.state === 'failed').length}</strong>Failed uploads</div></div><div class="actions">${button(syncing() ? 'Synchronizing…' : 'Sync Now / Retry Failed', 'sync-now', '', false)}${button('Sign in again', 'reauth')}</div><p class="muted">Keep this app unlocked while photos upload. Interrupted photos retry individually. Reports stay on your device until delivery is confirmed.</p><h2>Conflicts, queue & drafts</h2>${entries.filter(e => e.state !== 'synced').map(entryCard).join('') || '<p>No work waiting on this device.</p>'}`);
}
const newEntry = () => ({ id: crypto.randomUUID(), baseVersion: 0, taskId: null, subjectKind: 'project', subjectId: null, pillarId: null, type: 'visit', date: today(), latitude: null, longitude: null, metrics: {}, description: '', note: '', photos: [], storyConsents: [], state: 'draft' });
async function openReport(id) {
  const report = reports.find(r => r.id === Number(id));
  if (!report) throw new Error('Download your assignments again.');
  let entry = (await store.all('entry')).find(e => e.taskId === report.id);
  if (!entry && report.entryId) {
    const result = await api(`/entries/${report.entryId}`);
    if (!result.entry.id) throw new Error('This older report needs a server identifier backfill. Contact your coordinator.');
    entry = { ...result.entry, state: 'synced' }; await store.put('entry', entry.id, entry);
  }
  await openEditor(entry || { ...newEntry(), taskId: report.id, subjectId: report.projectId, pillarId: report.pillarId, title: report.title });
}
async function openEditor(entry) {
  editor = structuredClone(entry || newEntry()); editingStamp = entry?.updatedAt;
  page = 'editor'; dirty = false;
  await drawEditor();
  if (editor.latitude == null && !readOnly()) captureGPS(false);
}
function readOnly() { return editor.reviewStatus === 'approved' || ['queued', 'uploading', 'failed', 'conflict'].includes(editor.state); }
function field(name, label, value, type = 'text', extra = '') { return `<label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" value="${esc(value)}" ${extra}>`; }
function consentForm(c, index, prefix) {
  const id = `${prefix}-${index}`;
  return `<fieldset data-consent="${prefix}"><legend>Person ${index + 1}</legend>${field(`${id}-person`, 'Person shown / story subject', c.person, 'text', 'maxlength="255"')}${field(`${id}-giver`, 'Consent giver', c.giver, 'text', 'maxlength="255"')}${field(`${id}-at`, 'Consent date and time', c.at ? new Date(new Date(c.at).getTime() - new Date(c.at).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '', 'datetime-local')}<label class="check"><input type="checkbox" name="${id}-obtained" ${c.obtained ? 'checked' : ''}>Consent obtained</label><label class="check"><input type="checkbox" name="${id}-child" ${c.child ? 'checked' : ''}>Subject is a child</label><label class="check"><input type="checkbox" name="${id}-guardian" ${c.guardian ? 'checked' : ''}>Consent giver is the child's guardian</label><label class="check"><input type="checkbox" name="${id}-publication" ${c.publication ? 'checked' : ''}>Permission for public use</label>${c.withdrawn ? '<p>Consent withdrawn. Do not republish.</p>' : ''}${button('Remove person', 'remove-consent', `${prefix}:${index}`)}</fieldset>`;
}
const blankConsent = () => ({ person: '', giver: '', at: new Date().toISOString(), obtained: false, child: false, guardian: false, publication: false, withdrawn: false });
async function drawEditor() {
  const e = editor, locked = readOnly(), report = reports.find(r => r.id === e.taskId);
  const options = [...reference.projects.map(p => ({ ...p, kind: 'project' })), ...reference.businesses.map(p => ({ ...p, kind: 'business' }))];
  render(`<h1>${esc(e.title || 'New project update')}</h1>${report ? `<p><strong>${esc(report.project)}</strong> · Due ${esc(date(report.due))}</p><h2>Instructions</h2><ul>${report.instructions.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}<p><span class="badge">${esc(status(e))}</span></p>${e.feedback ? `<p>Review feedback: ${esc(e.feedback)}</p>` : ''}${locked ? '<p>This report is locked while queued, conflicted, or approved. Open Sync to check its status.</p>' : ''}<form id="entry-form"><fieldset ${locked ? 'disabled' : ''}><legend>Report details</legend><label for="subject">Project or business</label><select name="subject" id="subject" ${e.taskId ? 'disabled' : ''}><option value="">Select…</option>${options.map(p => `<option value="${p.kind}:${p.id}" ${p.kind === e.subjectKind && p.id === e.subjectId ? 'selected' : ''}>${esc(p.name)}${p.kind === 'business' ? ' (Business)' : p.assignedToYou ? ' — assigned to you' : ''}</option>`).join('')}</select>${!options.length ? '<p>No authorized projects downloaded. Sync online before submitting.</p>' : ''}<label for="pillar">Pillar</label><select name="pillar" id="pillar" disabled><option value="">Select a project or business first</option>${reference.pillars.map(p => `<option value="${p.id}" ${p.id === e.pillarId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select><label for="type">Entry type</label><select name="type" id="type">${types.map(t => `<option value="${t}" ${t === e.type ? 'selected' : ''}>${typeLabels[t]}</option>`).join('')}</select>${field('date', 'Activity date', e.date, 'date')}<div class="row">${field('latitude', 'Latitude', e.latitude, 'number', 'min="-90" max="90" step="any"')}${field('longitude', 'Longitude', e.longitude, 'number', 'min="-180" max="180" step="any"')}</div>${button('Capture GPS Location', 'gps')}<small>You can enter verified coordinates if GPS is unavailable. Never guess a location.</small><div id="metrics">${metricNames.map((name, i) => `<div data-metric="${name}" ${metricVisible(name, e.type) ? '' : 'hidden'}>${field(`metric-${i}`, name === 'monthly revenue' ? 'Monthly revenue (SBD)' : name[0].toUpperCase() + name.slice(1), e.metrics[name], 'number', `min="0" max="9999999999.99" step="${['people served', 'employees'].includes(name) ? '1' : '0.01'}"`)}</div>`).join('')}</div><label for="description">Activity description / story</label><textarea id="description" name="description" rows="4" maxlength="10000">${esc(e.description)}</textarea><label for="note">Additional notes</label><textarea id="note" name="note" rows="3" maxlength="10000">${esc(e.note)}</textarea><section id="story-consent" ${e.type === 'story' ? '' : 'hidden'}><h2>Story consent</h2><p>Add every person described in the story.</p>${e.storyConsents.map((c, i) => consentForm(c, i, 'story')).join('')}${button('Add story subject', 'add-consent', 'story')}</section><h2>Photos</h2><p>Up to 10 photos; each is resized and compressed before saving. Record consent for every person shown.</p><label for="camera">Take a photo</label><input id="camera" type="file" accept="image/jpeg,image/png,image/webp" capture="environment"><label for="photos">Choose photos</label><input id="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple><div id="photo-list">${e.photos.map((p, i) => `<section class="photo"><h3>Photo ${i + 1}</h3><div id="preview-${p.id}"></div>${p.remote ? `<p>Uploaded photo and consent are preserved. ${button('View photo', 'view-photo', p.id)}</p>` : ''}${field(`alt-${p.id}`, 'Photo description', p.alt, 'text', `maxlength="500" ${p.remote ? 'disabled' : ''}`)}<label class="check"><input name="noPeople-${p.id}" type="checkbox" ${p.noPeople ? 'checked' : ''} ${p.remote ? 'disabled' : ''}>No people are shown</label>${p.remote ? `${p.noPeople ? '' : readableConsent(p.consents || [])}` : p.consents.map((c, index) => consentForm(c, index, p.id)).join('')}${!p.remote ? button('Add person shown', 'add-consent', p.id) : ''}${button('Remove photo', 'remove-photo', p.id)}</section>`).join('')}</div></fieldset>${!locked ? `<div class="actions"><button type="submit" name="intent" value="draft" class="secondary" formnovalidate>Save Draft</button><button type="submit" name="intent" value="submit" formnovalidate>${navigator.onLine ? 'Submit for Review' : 'Save and Queue for Sync'}</button></div>` : ''}</form>${e.serverId ? `<div class="actions">${button('Withdraw publication', 'withdraw', e.serverId)}</div><small>Requires a server connection. Withdrawal keeps the report private and records withdrawn consent.</small>` : ''}`);
  // Reading an uploaded image remains available when the report form is locked.
  if (locked) {
    const actions = document.createElement('div'); actions.className = 'actions';
    main.querySelectorAll('[data-action="view-photo"]').forEach((b, i) => { b.textContent = `View uploaded photo ${i + 1}`; actions.append(b); });
    if (actions.childElementCount) document.querySelector('#entry-form').after(actions);
  }
  for (const p of e.photos) { const blob = await store.get('photo', p.id); if (blob) showPhoto(p.id, blob, p.alt); }
}
function metricVisible(name, type) { return name === 'people served' ? ['visit', 'people served'].includes(type) : type === 'business metrics'; }
function showPhoto(id, blob, alt) { const target = document.getElementById(`preview-${id}`); if (!target) return; const img = document.createElement('img'); const url = URL.createObjectURL(blob); urls.push(url); img.src = url; img.alt = alt || 'Field report photo preview'; target.replaceChildren(img); }
function readEditor() {
  const form = document.querySelector('#entry-form'); if (!form || readOnly()) return;
  const f = new FormData(form), get = name => String(f.get(name) || ''), number = name => get(name) === '' ? null : Number(get(name));
  if (!editor.taskId) { const [kind, id] = get('subject').split(':'); editor.subjectKind = kind || 'project'; editor.subjectId = Number(id) || null; const p = reference[kind === 'business' ? 'businesses' : 'projects'].find(p => p.id === editor.subjectId); editor.pillarId = p?.pillarId || null; editor.title = p?.name || ''; }
  editor.type = get('type'); editor.date = get('date'); editor.latitude = number('latitude'); editor.longitude = number('longitude'); editor.description = get('description'); editor.note = get('note');
  editor.metrics = Object.fromEntries(metricNames.flatMap((name, i) => metricVisible(name, editor.type) && number(`metric-${i}`) != null ? [[name, number(`metric-${i}`)]] : []));
  const readConsent = (c, i, prefix) => { const id = `${prefix}-${i}`; return { ...c, person: get(`${id}-person`), giver: get(`${id}-giver`), at: get(`${id}-at`) && Number.isFinite(Date.parse(get(`${id}-at`))) ? new Date(get(`${id}-at`)).toISOString() : '', obtained: f.has(`${id}-obtained`), child: f.has(`${id}-child`), guardian: f.has(`${id}-guardian`), publication: f.has(`${id}-publication`) }; };
  editor.storyConsents = editor.storyConsents.map((c, i) => readConsent(c, i, 'story'));
  editor.photos = editor.photos.map(p => p.remote ? p : { ...p, alt: get(`alt-${p.id}`), noPeople: f.has(`noPeople-${p.id}`), consents: p.consents.map((c, i) => readConsent(c, i, p.id)) });
}
async function save(intent) {
  if (processing || syncing()) throw new Error('Wait until photo processing or synchronization finishes, then save.');
  readEditor();
  if (intent === 'submit') { const errors = validateEntry(editor); if (errors.length) throw new Error(errors.join(' ')); }
  const write = async () => {
    const existing = await store.get('entry', editor.id);
    if (existing?.updatedAt !== editingStamp) throw new Error('This report changed in another window. Reopen the saved version before editing.');
    editor.updatedAt = new Date().toISOString(); editor.state = intent === 'submit' ? 'queued' : 'draft';
    editor.receipt = undefined; editor.error = ''; editor.uploaded = []; editor.nextRetry = 0;
    if (intent === 'submit') editor.operation = { operationId: crypto.randomUUID(), entry: submission(editor) };
    await store.put('entry', editor.id, editor);
  };
  if (navigator.locks) await navigator.locks.request(`srca-sync-${store.currentOwner()}`, write); else await write();
  dirty = false; message(intent === 'submit' ? 'Saved on this device and queued. Server receipt will confirm delivery.' : 'Draft saved on this device.');
  await go('records');
  if (intent === 'submit') { registration?.sync?.register('srca-sync').catch(() => {}); runSync(); }
}
function submission(e) { const { id, baseVersion, taskId, subjectKind, subjectId, pillarId, type, date, latitude, longitude, metrics, description, note, photos, storyConsents } = e; return { id, baseVersion, taskId, subjectKind, subjectId, pillarId, type, date, latitude, longitude, metrics, description, note, photos, storyConsents }; }
function captureGPS(explicit = true) {
  if (!navigator.geolocation) { message('GPS is unavailable. Enter verified latitude and longitude, or save a draft and try another device.'); return; }
  const id = editor?.id; if (explicit) message('Finding your location…');
  navigator.geolocation.getCurrentPosition(p => {
    if (editor?.id !== id || !document.querySelector('#latitude')) return;
    document.querySelector('#latitude').value = p.coords.latitude.toFixed(6); document.querySelector('#longitude').value = p.coords.longitude.toFixed(6); dirty = true;
    message(`GPS captured (approximately ${Math.round(p.coords.accuracy)} m accuracy). Check that you are at the activity location.`);
  }, () => message('GPS could not be captured. Enable location permission and retry, enter verified coordinates, or save an incomplete draft.'), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}
async function addPhotos(files) {
  if (editor.photos.length + files.length > 10) throw new Error('A report can include up to 10 photos.');
  readEditor(); processing = true; message('Resizing and saving photos…');
  try {
    for (const file of files) { const blob = await compress(file), id = crypto.randomUUID(); await store.put('photo', id, blob); editor.photos.push({ id, alt: '', noPeople: false, consents: [] }); }
    dirty = true; await drawEditor(); message('Photos prepared. Add consent and save the report.');
  } finally { processing = false; }
}
const groups = [ ['Project information', ['subjectKind', 'subjectId', 'pillarId']], ['Activity date', ['date']], ['Entry type', ['type']], ['Location', ['latitude', 'longitude']], ['People served', ['metric:people served']], ['Employees', ['metric:employees']], ['Hours', ['metric:hours']], ['Monthly revenue', ['metric:monthly revenue']], ['Description and story consent', ['description', 'storyConsents']], ['Notes', ['note']], ['Photos and consent', ['photos']] ];
const groupData = (e, keys) => Object.fromEntries(keys.map(k => [k, k.startsWith('metric:') ? e.metrics[k.slice(7)] : e[k]]));
function readableConsent(consents = []) {
  if (!consents.length) return '<p>No consent records required or recorded.</p>';
  return consents.map((c, i) =>
    `<div class="report-detail"><strong>Consent ${i + 1}</strong>${Object.entries(c).map(([key, value]) => `<p>${esc(key.replace(/([A-Z])/g, ' $1'))}: ${esc(typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? 'Not recorded'))}</p>`).join('')}</div>`
  ).join('');
}

function readableGroup(e, keys) {
  const labels = {
    subjectKind: 'Category',
    subjectId: 'Project or business',
    pillarId: 'Pillar',
    date: 'Activity date',
    type: 'Entry type',
    latitude: 'Latitude',
    longitude: 'Longitude',
    description: 'Activity description',
    note: 'Additional notes',
    storyConsents: 'Story consent',
    photos: 'Photos and consent'
  };

  return `<div class="report-detail">${keys.map(k => {
    let value = k.startsWith('metric:') ? e.metrics?.[k.slice(7)] : e[k];
    const label = labels[k] || k.replace('metric:', '');

    if (k === 'subjectId') {
      const list = e.subjectKind === 'business' ? reference.businesses : reference.projects;
      value = list?.find(p => String(p.id) === String(value))?.name || 'Project or business #' + value;
    }

    if (k === 'pillarId') {
      value = reference.pillars?.find(p => String(p.id) === String(value))?.name || 'Pillar #' + value;
    }

    if (k === 'type') value = typeLabels[value] || value;

    if (k === 'storyConsents') {
      return `<strong>Story consent</strong>${readableConsent(value || [])}`;
    }

    if (k === 'photos') {
      return `<strong>Photos</strong><p>${value?.length || 0} attached</p>${(value || []).map((p, i) => `<p>Photo ${i + 1}: ${esc(p.alt || 'No description')}</p>${p.noPeople ? '<p>No people shown</p>' : readableConsent(p.consents || [])}`).join('')}`;
    }

    return `<strong>${esc(label)}</strong><p>${esc(String(value ?? 'Not recorded'))}</p>`;
  }).join('')}</div>`;
}

function readableReport(e) {
  return groups.map(([label, keys]) =>
    `<section><h2>${esc(label)}</h2>${readableGroup(e, keys)}</section>`
  ).join('');
}

async function conflictScreen(id) {
  conflictEntry = await store.get('entry', id); page = 'conflict';
  const c = conflictEntry?.conflict; if (!c) throw new Error('Conflict is not available.');
  render(`<h1>Resolve report conflict</h1><p>Compare both versions. Choose each section, then preview. Metrics are never added together.</p><p>Your base version: ${c.mine.baseVersion} · Server version: ${c.theirs.version}</p><p>Other version recorded by ${esc(c.theirs.author)} · ${esc(c.theirs.updatedAt)}</p><div class="actions">${button('Keep My Version', 'choose-mine')}${button('Keep Other Version', 'choose-theirs')}</div><form id="conflict-form">${groups.map(([label, keys], i) => `<fieldset><legend>${label}</legend><div class="compare"><div><strong>My version</strong>${readableGroup(c.mine, keys)}</div><div><strong>Other version</strong>${readableGroup(c.theirs, keys)}</div></div><label for="choice-${i}">Use for ${label.toLowerCase()}</label><select id="choice-${i}" name="choice-${i}"><option value="mine">My version</option><option value="theirs">Other version</option>${keys[0] === 'photos' ? '<option value="both">Photos from both versions</option>' : ''}</select></fieldset>`).join('')}<button>Preview combined report</button></form>`);
}
function previewConflict() {
  const c = conflictEntry.conflict, f = new FormData(document.querySelector('#conflict-form')), choices = {};
  groups.forEach(([, keys], i) => keys.forEach(k => { choices[k] = f.get(`choice-${i}`); }));
  preview = mergeVersions(c.mine, c.theirs, choices);
  preview.metrics = {};
  for (const name of metricNames) { const value = (choices[`metric:${name}`] === 'theirs' ? c.theirs : c.mine).metrics[name]; if (value != null) preview.metrics[name] = value; }
  preview.id = c.theirs.id; preview.baseVersion = c.theirs.version;
  const errors = validateEntry(preview);
  render(`<h1>Review combined report</h1><p>No changes have been submitted yet.</p>${readableReport(preview)}${errors.length ? `<p class="error">${esc(errors.join(' '))}</p>` : ''}<div class="actions">${button('Back to comparison', 'conflict', conflictEntry.id)}${!errors.length ? button('Save resolution and queue', 'resolve', '', false) : ''}</div>`);
}
async function resolveConflict() {
  if (syncing()) throw new Error('Wait for synchronization to finish.');
  const current = await store.get('entry', conflictEntry.id);
  if (current?.conflict?.id !== conflictEntry.conflict.id) throw new Error('This conflict changed. Reopen it.');
  const updated = { ...preview, state: 'queued', updatedAt: new Date().toISOString(), operation: { operationId: crypto.randomUUID(), resolutionId: conflictEntry.conflict.id, entry: submission(preview) } };
  await store.put('entry', updated.id, updated);
  if (updated.id !== conflictEntry.id) await store.remove('entry', conflictEntry.id);
  await go('sync'); runSync();
}
async function runSync(force = false) {
  if (!user || !store.currentOwner()) return;
  const checked = await sync(text => { if (text) message(text); }, force);
  if (!store.currentOwner()) return;
  if (checked && page !== 'editor') {
    const outstanding = (await store.all('entry')).filter(e => ['failed', 'queued', 'uploading', 'conflict'].includes(e.state)).length;
    message(outstanding ? `Server checked. ${outstanding} reports still need synchronization or conflict resolution.` : 'Server checked. All queued reports and photos have been received.');
  }
  reference = await store.get('cache', 'reference') || reference; reports = await store.get('cache', 'reports') || reports;
  if (page === 'sync') await syncScreen(); else if (page === 'home') await home(); else if (page === 'records') await records(); else if (page === 'reports') await reportList();
}
async function logout() {
  if (syncing() || processing) throw new Error('Wait for the current operation to finish before locking.');
  const pending = (await store.all('entry')).filter(e => e.state !== 'synced').length;
  if (!confirm(`${pending ? `${pending} reports have not been fully synchronized. ` : ''}Lock and sign out? Encrypted saved data will remain on this device.${dirty ? ' Unsaved form changes will be lost.' : ''}`)) return;
  try { await api('/logout', { method: 'POST', body: '{}' }); } catch { message('Workspace locked locally. If offline, the server session will expire automatically.'); }
  store.lock(); user = undefined; editor = undefined; dirty = false; reference = { projects: [], businesses: [], pillars: [] }; reports = []; await login();
}
document.addEventListener('submit', async event => {
  event.preventDefault(); const form = event.target, submitter = event.submitter;
  if (submitter) submitter.disabled = true;
  try {
    const f = new FormData(form);
    if (form.id === 'login-form') {
      const session = await api('/session'); setCsrf(session.csrf);
      const result = await api('/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(f)) });
      setCsrf(result.csrf); message(); await unlockScreen(result.user);
    } else if (form.id === 'unlock-form') {
      if (f.has('confirm') && f.get('confirm') !== f.get('passphrase')) throw new Error('Device passphrases do not match.');
      const profile = await store.unlock(String(user.id), f.get('passphrase'), user); message(); await opened(profile);
    } else if (form.id === 'offline-form') { const profile = await store.unlock(f.get('workspace'), f.get('passphrase')); message(); await opened(profile); }
    else if (form.id === 'entry-form') await save(submitter?.value || 'draft');
    else if (form.id === 'project-form') {
      if (!navigator.onLine) throw new Error('Connect to the server before creating a project.');
      const result = await api('/projects', { method: 'POST', body: JSON.stringify(Object.fromEntries(f)) });
      user = await refresh();
      reference = await store.get('cache', 'reference'); reports = await store.get('cache', 'reports') || [];
      message(`Project “${result.project.name}” created and assigned to you.`);
      await go('home');
    }
    else if (form.id === 'conflict-form') previewConflict();
  } catch (error) { message(error.message); }
  finally { if (submitter) submitter.disabled = false; }
});
document.addEventListener('click', async event => {
  const target = event.target.closest('button'); if (!target) return;
  try {
    if (target.dataset.page) { await go(target.dataset.page); return; }
    const { action, id } = target.dataset;
    if (['new', 'records'].includes(action)) await go(action);
    else if (action === 'add-project') addProjectScreen();
    else if (action === 'home') await go('home');
    else if (action === 'report') await openReport(id);
    else if (action === 'entry') await openEditor(await store.get('entry', id));
    else if (action === 'gps') captureGPS();
    else if (action === 'sync-now') await runSync(true);
    else if (action === 'older') { await loadOlder(); await records(); }
    else if (action === 'correct') {
      if (syncing()) throw new Error('Wait for synchronization to finish.');
      const e = await store.get('entry', id);
      if (e?.state !== 'failed' || e.receipt || ![400, 413, 422].includes(e.errorStatus)) throw new Error('Check the server status before revising this report.');
      e.state = 'draft'; e.operation = undefined; e.error = ''; e.errorStatus = undefined;
      await store.put('entry', id, e); await openEditor(e);
    }
    else if (action === 'logout') await logout();
    else if (action === 'reauth') { if (syncing()) throw new Error('Wait for synchronization to finish.'); store.lock(); user = undefined; await login(); }
    else if (action === 'conflict') await conflictScreen(id);
    else if (action === 'resolve') await resolveConflict();
    else if (action === 'choose-mine' || action === 'choose-theirs') document.querySelectorAll('#conflict-form select').forEach(s => { s.value = action === 'choose-mine' ? 'mine' : 'theirs'; });
    else if (['add-consent', 'remove-consent', 'remove-photo'].includes(action)) {
      readEditor();
      if (action === 'add-consent') { if (id === 'story') editor.storyConsents.push(blankConsent()); else { const p = editor.photos.find(p => p.id === id); p.noPeople = false; p.consents.push(blankConsent()); } }
      if (action === 'remove-consent') { const [prefix, i] = id.split(':'); (prefix === 'story' ? editor.storyConsents : editor.photos.find(p => p.id === prefix).consents).splice(Number(i), 1); }
      if (action === 'remove-photo') editor.photos = editor.photos.filter(p => p.id !== id);
      dirty = true; await drawEditor();
    } else if (action === 'view-photo') {
      const response = await fetch(`./api/field/photos/${id}`, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Photo unavailable. Sign in online and retry.');
      const blob = await response.blob(); await store.put('photo', id, blob); showPhoto(id, blob, editor.photos.find(p => p.id === id)?.alt);
    } else if (action === 'withdraw' && confirm('Withdraw publication permission for this report and all its photos and story subjects?')) {
      const me = await api('/me'); if (String(me.user.id) !== store.currentOwner()) throw new Error('Sign in to the correct account.'); setCsrf(me.csrf);
      await api(`/entries/${id}/withdraw`, { method: 'POST', body: '{}' }); message('Publication withdrawn on the server.'); await refresh(); await go('records');
    } else if (action === 'install' && installPrompt) { await installPrompt.prompt(); installPrompt = undefined; }
    else if (action === 'update' && registration?.waiting && !dirty) { registration.waiting.postMessage('ACTIVATE_UPDATE'); }
  } catch (error) { message(error.message); }
});
document.addEventListener('input', event => { if (event.target.closest('#entry-form')) dirty = true; });
document.addEventListener('change', async event => {
  try {
    if (['photos', 'camera'].includes(event.target.id)) await addPhotos([...event.target.files]);
    else if (event.target.id === 'subject' || event.target.id === 'type') { readEditor(); dirty = true; await drawEditor(); }
  } catch (error) { message(error.message); }
});
window.addEventListener('beforeunload', event => { if (dirty || processing) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('online', () => { connection(); runSync(); });
window.addEventListener('offline', connection);
document.addEventListener('visibilitychange', () => { if (!document.hidden) runSync(); });
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; });
setInterval(() => { if (!document.hidden && navigator.onLine) runSync(); }, 60000);
connection();
try {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) throw new Error('Secure device storage requires HTTPS (or localhost) and a browser with IndexedDB.');
    let existingSession;

  if (navigator.onLine) {
    try {
      existingSession = await api('/me');
    } catch {
      existingSession = undefined;
    }
  }

  if (existingSession?.user) {
    setCsrf(existingSession.csrf);
    await unlockScreen(existingSession.user);
  } else {
    await login();
  }
  if ('serviceWorker' in navigator) {
    registration = await navigator.serviceWorker.register('./sw.js');
    navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'SYNC_REQUEST') runSync(); });
    let controlled = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (controlled && !dirty) location.reload(); controlled = true; });
    registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', () => { if (registration.waiting) message('App update ready. Save your work, then apply it from Home.'); }));
  }
} catch (error) { message(error.message); }
