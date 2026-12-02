// Isolated synthetic fixture only. This is never imported by the production app.
import { testDatabase } from './database.js';
import { createApp } from '../server/index.js';
import session from 'express-session';
import crypto from 'node:crypto';
if (process.env.NODE_ENV !== 'test') throw new Error('Synthetic server requires NODE_ENV=test.');
process.env.APP_ORIGIN = 'http://localhost:8082';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
const fixture = await testDatabase();
const app = createApp({ db: fixture.db, store: new session.MemoryStore() });
app.get('/__test/counts', async (req, res) => res.json({ entries: await fixture.db('field_entry').select('entryid', 'reviewstatus', 'is_public', 'upload_complete'), photos: (await fixture.db('field_entry_photo')).length }));
app.listen(8082, '127.0.0.1', () => console.log('Synthetic test server http://localhost:8082'));
