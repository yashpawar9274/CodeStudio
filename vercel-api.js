import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import express from 'express';
import helmet from 'helmet';
import { del, get, issueSignedToken } from '@vercel/blob';
import { handleUploadPresigned } from '@vercel/blob/client';
import {
  clearFailedLogins, isLoginRateLimited, loginAttemptKey, provisionAdminAccount,
  recordFailedLogin, verifyAdminCredentials
} from './admin-auth.js';
import { getDatabase, queryDatabase } from './neon.js';
import { deletePrivatePdf, fetchPrivatePdf, isPrivatePdfPath, savePrivatePdf } from './pdf-storage.js';

const app = express();
const isProduction = process.env.NODE_ENV === 'production';
const isDeployed = isProduction || Boolean(process.env.VERCEL);
const sessionCookie = 'codestudio.sid';
const sessionLifetimeMs = 2 * 60 * 60 * 1000;
const subjectsTable = 'codestudio_subjects';
const maxPdfBytes = 25 * 1024 * 1024;
const seedSubjects = [
  { id: 'sdn', name: 'SDN', title: 'Software Defined Networking' },
  { id: 'nosql', name: 'NoSQL', title: 'NoSQL Technologies' },
  { id: 'asip', name: 'ASIP', title: 'Applied Signal & Image Processing' }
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

function assertEnvironment() {
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    throw new HttpError(503, 'SESSION_SECRET must contain at least 32 characters.');
  }
  if (isDeployed) {
    for (const name of ['DATABASE_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'BLOB_READ_WRITE_TOKEN']) {
      if (!process.env[name]) throw new HttpError(503, `${name} is not configured for this deployment.`);
    }
  }
}

async function ensureDatabase() {
  assertEnvironment();
  getDatabase();
  if (!databaseReady) {
    databaseReady = (async () => {
      for (const subject of seedSubjects) {
        await queryDatabase(
          `INSERT INTO ${subjectsTable} (id, name, title)
           VALUES ($1, $2, $3)
           ON CONFLICT (id) DO NOTHING`,
          [subject.id, subject.name, subject.title]
        );
      }
      await provisionAdminAccount();
    })().catch((error) => {
      databaseReady = null;
      throw error;
    });
  }
  await databaseReady;
  return getDatabase();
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
  const hasPdf = isPrivatePdfPath(subject.pdf_path);
  return {
    id: subject.id,
    name: subject.name,
    title: subject.title,
    hasPdf,
    pdfFilename: hasPdf ? subject.pdf_filename || null : null,
    pdfUploadedAt: hasPdf && subject.pdf_uploaded_at ? new Date(subject.pdf_uploaded_at).toISOString() : null,
    pdfUrl: hasPdf ? `/api/subjects/${encodeURIComponent(subject.id)}/pdf` : null
  };
}

async function getSubject(id) {
  const rows = await queryDatabase(`SELECT * FROM ${subjectsTable} WHERE id = $1 LIMIT 1`, [id]);
  return rows[0] || null;
}

async function getSubjectByName(name) {
  const normalized = name.trim();
  if (!normalized) return null;
  const subjects = await queryDatabase(`SELECT * FROM ${subjectsTable}`);
  const search = normalized.toLocaleLowerCase('en');
  return subjects.find((subject) =>
    subject.name.toLocaleLowerCase('en') === search || subject.id.toLocaleLowerCase('en') === search
  ) || null;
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

async function readStagedPdf(blobPath) {
  const result = await get(blobPath, { access: 'private' });
  if (!result) throw new HttpError(404, 'The staged PDF upload could not be found.');
  if (result.blob.size > maxPdfBytes) {
    await result.stream.cancel();
    throw new HttpError(413, 'PDF files must be 25 MB or smaller.');
  }
  const chunks = [];
  for await (const chunk of Readable.fromWeb(result.stream)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

app.use(asyncRoute(async (_req, _res, next) => {
  await ensureDatabase();
  next();
}));

app.get('/session', asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const session = readSession(req);
  res.json({ adminAuthenticated: session?.adminAuthenticated === true });
}));

app.get('/subjects', asyncRoute(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const subjects = await queryDatabase(`SELECT * FROM ${subjectsTable} ORDER BY name`);
  res.json({ subjects: subjects.map(publicSubject) });
}));

app.post('/admin/login', asyncRoute(async (req, res) => {
  const key = loginAttemptKey(req);
  if (await isLoginRateLimited(key)) {
    return res.status(429).json({ error: 'Too many failed administrator sign-in attempts. Try again in 15 minutes.' });
  }
  if (!await verifyAdminCredentials(req.body?.email, req.body?.password)) {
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
  const subjects = await queryDatabase(`SELECT * FROM ${subjectsTable} ORDER BY name`);
  res.json({ subjects: subjects.map(publicSubject), maxPdfBytes, uploadMode: 'vercel-blob' });
}));

app.post('/admin/subjects', requireAdmin, asyncRoute(async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (name.length < 2 || name.length > 48 || !/^[\p{L}\p{N}][\p{L}\p{N} .&()_-]*$/u.test(name)) {
    return res.status(400).json({ error: 'Subject name must be 2–48 letters, numbers, spaces, or . & ( ) _ - characters.' });
  }
  const id = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id) return res.status(400).json({ error: 'Subject name must include a letter or number.' });
  const existing = await getSubjectByName(name);
  if (existing || await getSubject(id)) return res.status(409).json({ error: 'A subject with that name already exists.' });
  try {
    const rows = await queryDatabase(
      `INSERT INTO ${subjectsTable} (id, name, title)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [id, name, name]
    );
    const subject = rows[0];
    res.status(201).json({ subject: publicSubject(subject) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'A subject with that name already exists.' });
    throw error;
  }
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
      if (!subject) throw new HttpError(404, 'Subject not found. Add the journal before uploading its PDF.');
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
    return res.status(404).json({ error: 'Subject not found. Add the journal before uploading its PDF.' });
  }
  try {
    const pdfContent = await readStagedPdf(pathname);
    const pdfPath = await savePrivatePdf(subjectId, pdfContent);
    const previousPdfPath = subject.pdf_path;
    const rows = await queryDatabase(
      `UPDATE ${subjectsTable}
       SET pdf_path = $1, pdf_filename = $2, pdf_uploaded_at = now()
       WHERE id = $3
       RETURNING *`,
      [pdfPath, filename, subjectId]
    );
    const updated = rows[0];
    if (isPrivatePdfPath(previousPdfPath) && previousPdfPath !== pdfPath) {
      await deletePrivatePdf(previousPdfPath);
    }
    res.status(201).json({ subject: publicSubject(updated) });
  } finally {
    await del(pathname, { access: 'private' });
  }
}));

app.delete('/admin/subjects/:id/pdf', requireAdmin, asyncRoute(async (req, res) => {
  const subject = await getSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  if (!isPrivatePdfPath(subject.pdf_path)) return res.status(404).json({ error: 'This subject has no private PDF to delete.' });
  await deletePrivatePdf(subject.pdf_path);
  const rows = await queryDatabase(
    `UPDATE ${subjectsTable}
     SET pdf_path = NULL, pdf_filename = NULL, pdf_uploaded_at = NULL
     WHERE id = $1
     RETURNING *`,
    [subject.id]
  );
  const updated = rows[0];
  res.json({ subject: publicSubject(updated) });
}));

app.get('/subjects/:id/pdf', requireAdmin, asyncRoute(async (req, res, next) => {
  const subject = await getSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  if (!isPrivatePdfPath(subject.pdf_path)) {
    return res.status(404).json({ error: 'A private PDF has not been uploaded for this subject.' });
  }
  const stream = await fetchPrivatePdf(subject.pdf_path);
  res.set({
    'Cache-Control': 'private, no-store',
    'Content-Disposition': `inline; filename="${subject.id}-journal.pdf"`,
    'Content-Type': 'application/pdf',
    'X-Content-Type-Options': 'nosniff'
  });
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
