// Sensitive data is AES-GCM encrypted before it reaches IndexedDB. The local
// passphrase is independent of the account password and is never persisted.
const enc = new TextEncoder(), dec = new TextDecoder();
let key, owner, db;
export async function database() {
  if (db) return db;
  db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('srca-field-secure', 2);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('vaults')) r.result.createObjectStore('vaults', { keyPath: 'id' });
      const items = r.result.objectStoreNames.contains('items') ? r.transaction.objectStore('items') : r.result.createObjectStore('items', { keyPath: 'id' });
      if (!items.indexNames.contains('ownerKind')) items.createIndex('ownerKind', ['owner', 'kind']);
    };
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
  return db;
}
async function operation(store, mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode), request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Device storage is unavailable. Free space and try again.'));
  });
}
async function derive(passphrase, salt) {
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(bytes, id, selectedKey = key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(id) }, selectedKey, bytes);
  return { iv, data: new Blob([data]) };
}
async function decrypt(value, selectedKey = key) {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: value.iv, additionalData: enc.encode(value.id) }, selectedKey, await value.data.arrayBuffer());
}
export const vaults = () => operation('vaults', 'readonly', s => s.getAll());
export async function unlock(id, passphrase, user) {
  const existing = await operation('vaults', 'readonly', s => s.get(id));
  if (!existing && !user) throw new Error('Sign in online before setting up offline access.');
  if (passphrase.length < 10) throw new Error('Use a device passphrase of at least 10 characters.');
  const salt = existing?.salt || crypto.getRandomValues(new Uint8Array(16));
  const candidate = await derive(passphrase, salt);
  let profile;
  if (existing) {
    try { profile = JSON.parse(dec.decode(await decrypt(existing, candidate))); }
    catch { throw new Error('Incorrect device passphrase. Saved data has not been changed.'); }
    if (user && user.id !== profile.id) throw new Error('Account mismatch.');
  } else {
    profile = user;
    const secured = { id, salt, label: `Staff ${user.id}`, ...await encrypt(enc.encode(JSON.stringify(user)), id, candidate) };
    await operation('vaults', 'readwrite', s => s.put(secured));
  }
  key = candidate; owner = id;
  return profile;
}
export function lock() { key = undefined; owner = undefined; }
export function currentOwner() { return owner; }
export async function put(kind, id, value) {
  if (!key) throw new Error('Unlock this device first.');
  const storageId = `${owner}:${kind}:${id}`;
  const bytes = value instanceof Blob ? await value.arrayBuffer() : enc.encode(JSON.stringify(value));
  const item = { id: storageId, owner, kind, valueId: id, blob: value instanceof Blob, ...await encrypt(bytes, storageId) };
  return operation('items', 'readwrite', s => s.put(item));
}
export async function get(kind, id) {
  if (!key) throw new Error('Unlock this device first.');
  const item = await operation('items', 'readonly', s => s.get(`${owner}:${kind}:${id}`));
  if (!item) return undefined;
  const bytes = await decrypt(item);
  return item.blob ? new Blob([bytes], { type: 'image/jpeg' }) : JSON.parse(dec.decode(bytes));
}
export async function all(kind) {
  if (!key) throw new Error('Unlock this device first.');
  const items = await operation('items', 'readonly', s => s.index('ownerKind').getAll(IDBKeyRange.only([owner, kind])));
  return Promise.all(items.filter(i => i.owner === owner && i.kind === kind).map(async i => JSON.parse(dec.decode(await decrypt(i)))));
}
export async function remove(kind, id) { return operation('items', 'readwrite', s => s.delete(`${owner}:${kind}:${id}`)); }
