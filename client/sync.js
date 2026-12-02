import * as storage from './storage.js';
let csrf, running = false;
export function setCsrf(value) { csrf = value; }
export async function api(path, options = {}) {
  let response;
  try { response = await fetch(`./api/field${path}`, { credentials: 'same-origin', cache: 'no-store', ...options,
    headers: { ...(options.body instanceof Blob ? { 'Content-Type': 'image/jpeg' } : { 'Content-Type': 'application/json' }), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...options.headers }, signal: options.signal || AbortSignal.timeout(30000) }); }
  catch { throw new Error('Unable to reach SRCA. Saved work remains on this device. Reconnect and retry.'); }
  const data = await response.json().catch(() => ({ message: 'Unexpected server response. Try again later.' }));
  if (!response.ok) { const error = new Error(data.message || 'Unable to contact SRCA.'); error.status = response.status; throw error; }
  return data;
}
export async function refresh() {
  const me = await api('/me');
  if (String(me.user.id) !== storage.currentOwner()) throw new Error('Sign in with the account that owns this device workspace.');
  csrf = me.csrf;
  const reference = await api('/reference');
  await storage.put('cache', 'reference', reference);
  let after = 0, reports = [];
  do { const page = await api(`/reports?after=${after}`); reports.push(...page.reports); after = page.next; } while (after);
  await storage.put('cache', 'reports', reports);
  after = 0;
  const since = await storage.get('cache', 'entriesSince');
  let checkedAt;
  do {
    const page = await api(`/entries?after=${after}${since ? `&since=${encodeURIComponent(since)}` : ''}`);
    checkedAt ||= page.checkedAt;
    for (const entry of page.entries) {
      // Legacy server records without UUIDs require a team-managed backfill.
      if (!entry.id) continue;
      const local = await storage.get('entry', entry.id);
      if (!local || local.state === 'synced') await storage.put('entry', entry.id, { ...entry, state: 'synced' });
    }
    after = page.next;
    if (!since) { await storage.put('cache', 'olderEntries', after); break; }
  } while (after);
  if (checkedAt) await storage.put('cache', 'entriesSince', checkedAt);
  return me.user;
}
export async function loadOlder() {
  const cursor = await storage.get('cache', 'olderEntries');
  if (!cursor) return;
  const me = await api('/me');
  if (String(me.user.id) !== storage.currentOwner()) throw new Error('Sign in to the correct account.');
  const page = await api(`/entries?after=${cursor}`);
  for (const e of page.entries) if (e.id && !await storage.get('entry', e.id)) await storage.put('entry', e.id, { ...e, state: 'synced' });
  await storage.put('cache', 'olderEntries', page.next);
}
export async function sync(notify = () => {}, force = false) {
  if (running || !storage.currentOwner()) return;
  const execute = async () => {
    running = true;
    try {
      const me = await api('/me');
      if (String(me.user.id) !== storage.currentOwner()) throw new Error('Sign in to the account that owns these reports.');
      csrf = me.csrf;
      for (const e of await storage.all('entry')) {
        if (!['queued', 'failed', 'uploading'].includes(e.state) || (!force && e.nextRetry > Date.now())) continue;
        try {
          e.state = 'uploading'; await storage.put('entry', e.id, e); notify();
          if (!e.receipt) {
            const result = await api('/sync', { method: 'POST', body: JSON.stringify(e.operation) });
            if (result.conflict) { e.state = 'conflict'; e.conflict = result.conflict; await storage.put('entry', e.id, e); continue; }
            if (!result.accepted || !result.serverId || !result.version) throw new Error('Server did not confirm the report.');
            e.receipt = result; e.serverId = result.serverId; await storage.put('entry', e.id, e);
          }
          for (const p of e.photos) {
            if (p.remote || e.uploaded?.includes(p.id)) continue;
            const blob = await storage.get('photo', p.id);
            if (!blob) throw new Error('A saved photo is missing. Keep this report and contact your coordinator.');
            const result = await api(`/entries/${e.serverId}/photos/${p.id}`, { method: 'PUT', body: blob });
            if (!result.received || result.id !== p.id) throw new Error('Photo delivery was not confirmed.');
            e.uploaded = [...(e.uploaded || []), p.id]; await storage.put('entry', e.id, e);
          }
          const complete = await api(`/entries/${e.serverId}/complete`, { method: 'POST', body: JSON.stringify({ version: e.receipt.version }) });
          if (!complete.received) throw new Error('Submission completion was not confirmed.');
          e.state = 'synced'; e.baseVersion = complete.version; e.version = complete.version; e.reviewStatus = complete.reviewStatus;
          e.syncedAt = new Date().toISOString(); e.error = ''; e.nextRetry = 0;
          e.photos = e.photos.map(p => ({ ...p, remote: true }));
          // Keep compressed local photo data after receipt for offline access.
          await storage.put('entry', e.id, e);
        } catch (error) {
          e.state = 'failed'; e.error = error.message; e.errorStatus = error.status; e.attempts = (e.attempts || 0) + 1;
          e.nextRetry = Date.now() + Math.min(300000, 2000 * 2 ** Math.min(e.attempts, 8));
          if (error.status >= 400 && error.status < 500 && error.status !== 429) e.nextRetry = Number.MAX_SAFE_INTEGER;
          await storage.put('entry', e.id, e);
          if ([401, 403].includes(error.status)) throw error;
        }
      }
      await refresh();
      await storage.put('cache', 'lastSync', new Date().toISOString());
      return true;
    } catch (error) { notify(error.message); return false; }
    finally { running = false; notify(); }
  };
  // Web Locks serialize this user's queue across tabs; server receipts remain the
  // final guarantee when Web Locks are unavailable or a request is retried.
  if (navigator.locks) return navigator.locks.request(`srca-sync-${storage.currentOwner()}`, { ifAvailable: true }, lock => lock ? execute() : undefined);
  return execute();
}
export const syncing = () => running;
