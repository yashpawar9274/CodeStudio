import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import express from 'express';
import helmet from 'helmet';
import { del, get, issueSignedToken } from '@vercel/blob';
import { handleUploadPresigned } from '@vercel/blob/client';
import {
  createSupabaseAuthClient, getSupabaseAdminEmail, getSupabaseDatabase, loginAttemptsTable,
  querySupabase, subjectsTable
} from './supabase.js';

const app = express();
const isProduction = process.env.NODE_ENV === 'production';
const isDeployed = isProduction || Boolean(process.env.VERCEL);
const maxPdfBytes = 25 * 1024 * 1024;
const sessionCookie = 'codestudio.sid';
const sessionLifetimeMs = 2 * 60 * 60 * 1000;
const loginWindowMs = 15 * 60 * 1000;
const loginFailureLimit = 5;
const seedSubjects = [
  { id: 'sdn', name: 'SDN', title: 'Software Defined Networking', env: 'SDN_PASSWORD', developmentPassword: '1234' },
  { id: 'nosql', name: 'NoSQL', title: 'NoSQL Technologies', env: 'NOSQL_PASSWORD', developmentPassword: '1234' },
  { id: 'asip', name: 'ASIP', title: 'Applied Signal & Image Processing', env: 'ASIP_PASSWORD', developmentPassword: '12345' }
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-eval'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      workerSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'", 'blob:', 'https://*.blob.vercel-storage.com'],
      frameSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"]
    }
  }
}));
app.use(express.json({
  limit: '16kb',
  verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); }
}));
app.use((req, _res, next) => {
  if (req.url.startsWith('/api/')) req.url = req.url.slice(4);
  next();
});
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin && origin !== `${req.protocol}://${req.get('host')}`) {
    return res.status(403).json({ error: 'Requests must come from this application.' });
  }
  next();
});

let databaseReady;

function hashPassword(password, salt = crypto.randomBytes(16)) {
  return {
    passwordSalt: salt.toString('hex'),
    passwordHash: crypto.scryptSync(password, salt, 64).toString('hex')
  };
}

function verifyPassword(password, user) {
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024) return false;
  const salt = Buffer.from(user.password_salt || user.passwordSalt, 'hex');
  const expected = Buffer.from(user.password_hash || user.passwordHash, 'hex');
  if (salt.length !== 16 || expected.length !== 64) return false;
  const attempt = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(expected, attempt);
}

function assertEnvironment() {
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    throw new HttpError(503, 'SESSION_SECRET must contain at least 32 characters.');
  }
  if (isDeployed) {
    for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ADMIN_EMAIL',
      'SDN_PASSWORD', 'NOSQL_PASSWORD', 'ASIP_PASSWORD']) {
      if (!process.env[name]) throw new HttpError(503, `${name} is not configured for this deployment.`);
    }
    for (const name of ['SDN_PASSWORD', 'NOSQL_PASSWORD', 'ASIP_PASSWORD']) {
      if (process.env[name].length < 12) {
        throw new HttpError(503, `${name} must contain at least 12 characters in production.`);
      }
    }
  }
}

async function ensureDatabase() {
  assertEnvironment();
  const database = getSupabaseDatabase();
  if (!databaseReady) {
    databaseReady = (async () => {
      const seeds = [];
      for (const seed of seedSubjects) {
        const password = process.env[seed.env] || (isDeployed ? '' : seed.developmentPassword);
        if (!password) throw new HttpError(503, `${seed.env} is required to initialize the subject database.`);
        const hashed = hashPassword(password);
        seeds.push({
          id: seed.id,
          name: seed.name,
          title: seed.title,
          password_salt: hashed.passwordSalt,
          password_hash: hashed.passwordHash,
          credential_source: process.env[seed.env] ? 'environment' : 'development-default'
        });
      }
      await querySupabase(database.from(subjectsTable).upsert(seeds, { onConflict: 'id', ignoreDuplicates: true }));
    })().catch((error) => {
      databaseReady = null;
      throw error;
    });
  }
  await databaseReady;
  return database;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function readSession(req) {
  const value = (req.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie}=`))
    ?.slice(sessionCookie.length + 1);
  if (!value) return null;
  const separator = value.lastIndexOf('.');
  if (separator < 1) return null;
  const payload = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  const expected = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return session.exp > Date.now() ? session : null;
  } catch {
    return null;
  }
}

function writeSession(req, res, values) {
  const payload = Buffer.from(JSON.stringify({ ...values, exp: Date.now() + sessionLifetimeMs })).toString('base64url');
  const signature = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest('base64url');
  res.cookie(sessionCookie, `${payload}.${signature}`, {
    httpOnly: true,
    secure: req.secure,
    sameSite: 'strict',
    maxAge: sessionLifetimeMs,
    path: '/'
  });
}

function requireAdmin(req, res, next) {
  if (readSession(req)?.adminAuthenticated !== true) {
    return res.status(401).json({ error: 'Administrator sign-in is required.' });
  }
  next();
}

function publicSubject(subject) {
  return {
    id: subject.id,
    name: subject.name,
    title: subject.title,
    hasPdf: Boolean(subject.pdf_path),
    pdfFilename: subject.pdf_filename || null,
    pdfUploadedAt: subject.pdf_uploaded_at ? new Date(subject.pdf_uploaded_at).toISOString() : null
  };
}

async function getSubject(id) {
  return querySupabase(getSupabaseDatabase().from(subjectsTable).select('*').eq('id', id).maybeSingle());
}

async function getSubjectByName(name) {
  const normalized = name.trim();
  if (!normalized) return null;
  const subjects = await querySupabase(getSupabaseDatabase().from(subjectsTable).select('*'));
  const search = normalized.toLocaleLowerCase('en');
  return subjects.find((subject) =>
    subject.name.toLocaleLowerCase('en') === search || subject.id.toLocaleLowerCase('en') === search
  ) || null;
}

function loginAttemptKey(req, kind) {
  const address = req.ip || req.socket.remoteAddress || 'unknown';
  return crypto.createHash('sha256').update(`${kind}:${address}`).digest('hex');
}

async function isRateLimited(key) {
  const row = await querySupabase(getSupabaseDatabase().from(loginAttemptsTable)
    .select('failures, window_started_at').eq('attempt_key', key).maybeSingle());
  return Boolean(row && row.failures >= loginFailureLimit &&
    Date.now() - new Date(row.window_started_at).getTime() < loginWindowMs);
}

async function recordFailedLogin(key) {
  await querySupabase(getSupabaseDatabase().rpc('record_codestudio_login_failure', { p_attempt_key: key }));
}

async function clearFailedLogins(key) {
  await querySupabase(getSupabaseDatabase().from(loginAttemptsTable).delete().eq('attempt_key', key));
}

function sanitizeFilename(filename) {
  if (typeof filename !== 'string') return '';
  return filename.replace(/\\/g, '/').split('/').pop().trim().slice(0, 255);
}

function uploadRequest(req) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(', '));
  }
  const protocol = req.get('x-forwarded-proto') || req.protocol;
  return new Request(`${protocol}://${req.get('host')}${req.originalUrl}`, {
    method: req.method,
    headers,
    body: req.rawBody
  });
}

async function hasPdfSignature(blobPath) {
  const result = await get(blobPath, { access: 'private' });
  if (!result) return false;
  if (result.blob.size > maxPdfBytes) {
    await result.stream.cancel();
    return false;
  }
  const reader = result.stream.getReader();
  let prefix = Buffer.alloc(0);
  try {
    while (prefix.length < 5) {
      const { done, value } = await reader.read();
      if (done) break;
      prefix = Buffer.concat([prefix, Buffer.from(value)]);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return prefix.subarray(0, 5).toString('ascii') === '%PDF-';
}

app.use(asyncRoute(async (_req, _res, next) => {
  await ensureDatabase();
  next();
}));

app.get('/session', asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const session = readSession(req);
  const subject = session?.subjectId ? await getSubject(session.subjectId) : null;
  res.json({
    authenticated: Boolean(subject),
    subject: subject ? publicSubject(subject) : null,
    adminAuthenticated: session?.adminAuthenticated === true
  });
}));

app.get('/subjects', asyncRoute(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const subjects = await querySupabase(getSupabaseDatabase().from(subjectsTable).select('*').order('name'));
  res.json({ subjects: subjects.map(publicSubject) });
}));

app.post('/login', asyncRoute(async (req, res) => {
  const key = loginAttemptKey(req, 'subject');
  if (await isRateLimited(key)) {
    return res.status(429).json({ error: 'Too many failed sign-in attempts. Try again in 15 minutes.' });
  }
  const name = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const subject = await getSubjectByName(name);
  if (!subject || !verifyPassword(password, subject)) {
    await recordFailedLogin(key);
    return res.status(401).json({ error: 'Incorrect subject name or password.' });
  }
  await clearFailedLogins(key);
  writeSession(req, res, { subjectId: subject.id });
  res.json({ authenticated: true, subject: publicSubject(subject) });
}));

app.post('/admin/login', asyncRoute(async (req, res) => {
  const key = loginAttemptKey(req, 'admin');
  if (await isRateLimited(key)) {
    return res.status(429).json({ error: 'Too many failed administrator sign-in attempts. Try again in 15 minutes.' });
  }
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const configuredEmail = getSupabaseAdminEmail();
  let authenticated = false;
  if (email && email.toLocaleLowerCase('en') === configuredEmail.toLocaleLowerCase('en')) {
    const { data, error } = await createSupabaseAuthClient().auth.signInWithPassword({ email, password });
    if (error && error.status !== 400 && error.status !== 401) throw error;
    authenticated = !error && data.user?.email?.toLocaleLowerCase('en') === configuredEmail.toLocaleLowerCase('en');
  }
  if (!authenticated) {
    await recordFailedLogin(key);
    return res.status(401).json({ error: 'Incorrect administrator email or password.' });
  }
  await clearFailedLogins(key);
  writeSession(req, res, { adminAuthenticated: true });
  res.json({ authenticated: true, admin: true });
}));

app.post('/logout', (req, res) => {
  res.clearCookie(sessionCookie, {
    httpOnly: true,
    secure: req.secure,
    sameSite: 'strict',
    path: '/'
  });
  res.json({ authenticated: false });
});

app.get('/admin/subjects', requireAdmin, asyncRoute(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const subjects = await querySupabase(getSupabaseDatabase().from(subjectsTable).select('*').order('name'));
  res.json({ subjects: subjects.map(publicSubject), maxPdfBytes, uploadMode: 'vercel-blob' });
}));

app.post('/admin/subjects', requireAdmin, asyncRoute(async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (name.length < 2 || name.length > 48 || !/^[\p{L}\p{N}][\p{L}\p{N} .&()_-]*$/u.test(name)) {
    return res.status(400).json({ error: 'Subject name must be 2–48 letters, numbers, spaces, or . & ( ) _ - characters.' });
  }
  if (password.length < 8 || password.length > 1024) {
    return res.status(400).json({ error: 'Subject passwords must be at least 8 characters.' });
  }
  const id = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id) return res.status(400).json({ error: 'Subject name must include a letter or number.' });
  const existing = await getSubjectByName(name);
  if (existing || await getSubject(id)) return res.status(409).json({ error: 'A subject with that name already exists.' });
  const hashed = hashPassword(password);
  try {
    const subject = await querySupabase(getSupabaseDatabase().from(subjectsTable).insert({
      id,
      name,
      title: name,
      password_salt: hashed.passwordSalt,
      password_hash: hashed.passwordHash,
      credential_source: 'admin-managed'
    }).select('*').single());
    res.status(201).json({ subject: publicSubject(subject) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'A subject with that name already exists.' });
    throw error;
  }
}));

app.put('/admin/subjects/:id/password', requireAdmin, asyncRoute(async (req, res) => {
  const subject = await getSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 8 || password.length > 1024) {
    return res.status(400).json({ error: 'Subject passwords must be at least 8 characters.' });
  }
  const hashed = hashPassword(password);
  await querySupabase(getSupabaseDatabase().from(subjectsTable).update({
    password_salt: hashed.passwordSalt,
    password_hash: hashed.passwordHash,
    credential_source: 'admin-managed'
  }).eq('id', subject.id));
  res.json({ ok: true });
}));

app.post('/admin/pdfs/upload-token', asyncRoute(async (req, res) => {
  const body = await handleUploadPresigned({
    body: req.body,
    request: uploadRequest(req),
    getSignedToken: async (pathname, clientPayload) => {
      if (readSession(req)?.adminAuthenticated !== true) {
        throw new HttpError(401, 'Administrator sign-in is required.');
      }
      let payload;
      try {
        payload = JSON.parse(clientPayload || '{}');
      } catch {
        throw new HttpError(400, 'Invalid upload details.');
      }
      const subject = await getSubject(payload.subjectId);
      const filename = sanitizeFilename(payload.originalName);
      if (!subject) throw new HttpError(404, 'Subject not found. Add the subject before uploading its PDF.');
      if (!filename || !filename.toLowerCase().endsWith('.pdf')) {
        throw new HttpError(415, 'Choose a PDF file with a .pdf extension.');
      }
      if (typeof pathname !== 'string' || !pathname.startsWith(`journals/${subject.id}/`) ||
          !/^journals\/[a-z0-9-]+\/[a-f0-9-]{36}\.pdf$/i.test(pathname)) {
        throw new HttpError(400, 'Invalid PDF upload path.');
      }
      const validUntil = Date.now() + 10 * 60 * 1000;
      const token = await issueSignedToken({
        pathname,
        operations: ['put'],
        allowedContentTypes: ['application/pdf'],
        maximumSizeInBytes: maxPdfBytes,
        validUntil
      });
      return {
        token,
        urlOptions: {
          allowedContentTypes: ['application/pdf'],
          maximumSizeInBytes: maxPdfBytes,
          validUntil,
          addRandomSuffix: false,
          allowOverwrite: false
        }
      };
    }
  });
  res.json(body);
}));

app.post('/admin/pdfs/finalize', requireAdmin, asyncRoute(async (req, res) => {
  const subjectId = typeof req.body?.subjectId === 'string' ? req.body.subjectId : '';
  const pathname = typeof req.body?.pathname === 'string' ? req.body.pathname : '';
  const filename = sanitizeFilename(req.body?.originalName);
  if (!subjectId || !filename || !filename.toLowerCase().endsWith('.pdf') ||
      !pathname.startsWith(`journals/${subjectId}/`) ||
      !/^journals\/[a-z0-9-]+\/[a-f0-9-]{36}\.pdf$/i.test(pathname)) {
    return res.status(400).json({ error: 'Invalid PDF upload details.' });
  }
  const subject = await getSubject(subjectId);
  if (!subject) {
    await del(pathname, { access: 'private' });
    return res.status(404).json({ error: 'Subject not found. Add the subject before uploading its PDF.' });
  }
  if (!await hasPdfSignature(pathname)) {
    await del(pathname, { access: 'private' });
    return res.status(415).json({ error: 'The selected file is too large or does not have a valid PDF signature.' });
  }
  const updated = await querySupabase(getSupabaseDatabase().from(subjectsTable).update({
    pdf_path: pathname,
    pdf_filename: filename,
    pdf_uploaded_at: new Date().toISOString()
  }).eq('id', subjectId).select('*').single());
  if (subject.pdf_path && subject.pdf_path !== pathname) {
    await del(subject.pdf_path, { access: 'private' });
  }
  res.status(201).json({ subject: publicSubject(updated) });
}));

app.delete('/admin/subjects/:id/pdf', requireAdmin, asyncRoute(async (req, res) => {
  const subject = await getSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  if (!subject.pdf_path) return res.status(404).json({ error: 'This subject has no PDF to delete.' });
  const updated = await querySupabase(getSupabaseDatabase().from(subjectsTable).update({
    pdf_path: null,
    pdf_filename: null,
    pdf_uploaded_at: null
  }).eq('id', subject.id).select('*').single());
  await del(subject.pdf_path, { access: 'private' });
  res.json({ subject: publicSubject(updated) });
}));

app.get('/subjects/:id/pdf', asyncRoute(async (req, res, next) => {
  const subject = await getSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  if (readSession(req)?.subjectId !== subject.id) {
    return res.status(401).json({ error: 'Sign in to this subject to view its journal.' });
  }
  if (!subject.pdf_path) return res.status(404).json({ error: 'A PDF has not been uploaded for this subject.' });
  const result = await get(subject.pdf_path, { access: 'private' });
  if (!result) return res.status(404).json({ error: 'The subject PDF could not be found.' });
  res.set({
    'Cache-Control': 'private, no-store',
    'Content-Disposition': `inline; filename="${subject.id}-journal.pdf"`,
    'Content-Type': 'application/pdf',
    'X-Content-Type-Options': 'nosniff'
  });
  const stream = Readable.fromWeb(result.stream);
  stream.on('error', next);
  stream.pipe(res);
}));

app.use((_req, res) => res.status(404).json({ error: 'API route not found.' }));
app.use((error, _req, res, next) => {
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'PDF files must be 25 MB or smaller.' });
  if (error.status && error.status < 600) return res.status(error.status).json({ error: error.message });
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

export default app;
