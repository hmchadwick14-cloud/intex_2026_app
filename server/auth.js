import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { verify } from 'otplib';
const scrypt = promisify(crypto.scrypt);
// Compatible with website services/auth.js; no password migration or copies.
export async function verifyPassword(password, hash) {
  const parts = typeof hash === 'string' ? hash.split('$') : [];
  const valid = parts.length === 3 && parts[0] === 'scrypt' && /^[a-f0-9]{32}$/.test(parts[1]) && /^[a-f0-9]{128}$/.test(parts[2]);
  const key = await scrypt(password, valid ? parts[1] : '0'.repeat(32), 64);
  return valid && crypto.timingSafeEqual(key, Buffer.from(parts[2], 'hex'));
}
export async function verifyMfa(trx, account, token, encryptionKey) {
  if (!account.mfa_enabled) return process.env.NODE_ENV !== 'production';
  if (!/^\d{6}$/.test(token || '') || !encryptionKey) return false;
  const factor = await trx('staff_mfa_factor').where('staff_user_id', account.accountid).forUpdate().first();
  if (!factor?.verified_at || !factor.encrypted_totp_secret) return false;
  const key = Buffer.from(encryptionKey, 'base64');
  if (key.length !== 32) throw new Error('MFA configuration unavailable');
  const [iv, tag, data] = factor.encrypted_totp_secret.split('.').map(s => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(String(account.accountid)));
  decipher.setAuthTag(tag);
  const secret = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  const result = await verify({ secret, token, epochTolerance: 30 });
  if (!result.valid || (factor.last_totp_step != null && result.timeStep <= Number(factor.last_totp_step))) return false;
  await trx('staff_mfa_factor').where('staff_user_id', account.accountid).update({ last_totp_step: result.timeStep });
  return true;
}
export const digest = value => crypto.createHash('sha256').update(value).digest('hex');
export async function limitLogin(db, value) {
  const hash = digest(value);
  const result = await db.raw(`INSERT INTO field_login_attempt(bucket_hash,window_start,attempts) VALUES (?,now(),1)
    ON CONFLICT(bucket_hash) DO UPDATE SET
      attempts = CASE WHEN field_login_attempt.window_start < now()-interval '15 minutes' THEN 1 ELSE field_login_attempt.attempts+1 END,
      window_start = CASE WHEN field_login_attempt.window_start < now()-interval '15 minutes' THEN now() ELSE field_login_attempt.window_start END
    RETURNING attempts`, [hash]);
  return result.rows[0].attempts <= 15;
}
