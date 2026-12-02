import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { queryDatabase } from './neon.js';

const scrypt = promisify(crypto.scrypt);
const passwordKeyLength = 64;
const passwordOptions = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const loginWindowMs = 15 * 60 * 1000;
const loginFailureLimit = 5;

function normalizeAdminEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function isValidAdminEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function hashAdminPassword(password) {
  if (typeof password !== 'string' || Array.from(password).length < 12 || Array.from(password).length > 256) {
    const error = new Error('ADMIN_PASSWORD must contain 12–256 characters.');
    error.status = 503;
    throw error;
  }
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, passwordKeyLength, passwordOptions);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPasswordHash(password, encodedHash) {
  if (typeof password !== 'string' || password.length > 1024 || typeof encodedHash !== 'string') return false;
  const match = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(encodedHash);
  if (!match) return false;
  const salt = Buffer.from(match[1], 'hex');
  const expected = Buffer.from(match[2], 'hex');
  const actual = await scrypt(password, salt, passwordKeyLength, passwordOptions);
  return crypto.timingSafeEqual(actual, expected);
}

export async function provisionAdminAccount() {
  const email = normalizeAdminEmail(process.env.ADMIN_EMAIL);
  if (!isValidAdminEmail(email)) {
    const error = new Error('ADMIN_EMAIL must be configured as a valid administrator email address.');
    error.status = 503;
    throw error;
  }
  const passwordHash = await hashAdminPassword(process.env.ADMIN_PASSWORD);
  await queryDatabase(
    `INSERT INTO codestudio_admin_accounts (email, password_hash, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (email) DO UPDATE SET
       password_hash = EXCLUDED.password_hash,
       updated_at = now()`,
    [email, passwordHash]
  );
}

export async function verifyAdminCredentials(email, password) {
  const normalizedEmail = normalizeAdminEmail(email);
  if (!isValidAdminEmail(normalizedEmail) || typeof password !== 'string' ||
      Array.from(password).length < 1 || Array.from(password).length > 256) {
    return false;
  }
  const rows = await queryDatabase(
    'SELECT password_hash FROM codestudio_admin_accounts WHERE email = $1 LIMIT 1',
    [normalizedEmail]
  );
  return rows.length === 1 && await verifyPasswordHash(password, rows[0].password_hash);
}

export function loginAttemptKey(req) {
  const address = req.ip || req.socket.remoteAddress || 'unknown';
  return crypto.createHash('sha256').update(`admin:${address}`).digest('hex');
}

export async function isLoginRateLimited(key) {
  const rows = await queryDatabase(
    'SELECT failures, window_started_at FROM codestudio_login_attempts WHERE attempt_key = $1 LIMIT 1',
    [key]
  );
  if (rows.length === 0) return false;
  return rows[0].failures >= loginFailureLimit &&
    Date.now() - new Date(rows[0].window_started_at).getTime() < loginWindowMs;
}

export async function recordFailedLogin(key) {
  await queryDatabase(
    `WITH expired AS (
       DELETE FROM codestudio_login_attempts
       WHERE window_started_at < now() - interval '1 day'
      RETURNING attempt_key
     )
     INSERT INTO codestudio_login_attempts (attempt_key, failures, window_started_at)
     VALUES ($1, 1, now())
     ON CONFLICT (attempt_key) DO UPDATE SET
       failures = CASE
         WHEN codestudio_login_attempts.window_started_at < now() - interval '15 minutes' THEN 1
         ELSE codestudio_login_attempts.failures + 1
       END,
       window_started_at = CASE
         WHEN codestudio_login_attempts.window_started_at < now() - interval '15 minutes' THEN now()
         ELSE codestudio_login_attempts.window_started_at
       END`,
    [key]
  );
}

export async function clearFailedLogins(key) {
  await queryDatabase('DELETE FROM codestudio_login_attempts WHERE attempt_key = $1', [key]);
}
