import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as storage from '../client/storage.js';
test('encrypted drafts and photo blobs survive relock and remain isolated by worker', async () => {
  await storage.unlock('1', 'device-passphrase-1', { id: 1, name: 'Worker One' });
  await storage.put('entry', 'draft', { note: 'sensitive consent details' });
  await storage.put('photo', 'photo', new Blob(['photo bytes'], { type: 'image/jpeg' }));
  storage.lock();
  await assert.rejects(storage.unlock('1', 'incorrect-passphrase'), /Incorrect/);
  await storage.unlock('2', 'device-passphrase-2', { id: 2, name: 'Worker Two' });
  assert.equal(await storage.get('entry', 'draft'), undefined); assert.deepEqual(await storage.all('entry'), []);
  storage.lock(); await storage.unlock('1', 'device-passphrase-1');
  assert.equal((await storage.get('entry', 'draft')).note, 'sensitive consent details');
  assert.equal(await (await storage.get('photo', 'photo')).text(), 'photo bytes');
  const db = await storage.database();
  const raw = await new Promise(resolve => { const r = db.transaction('items').objectStore('items').getAll(); r.onsuccess = () => resolve(r.result); });
  for (const item of raw) assert.ok(!(await item.data.text()).includes('sensitive consent details'));
});
