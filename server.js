import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import {
  clearFailedLogins, isLoginRateLimited, loginAttemptKey, provisionAdminAccount,
  recordFailedLogin, verifyAdminCredentials
} from './admin-auth.js';
import { getDatabase, queryDatabase } from './neon.js';
import { deletePrivatePdf, fetchPrivatePdf, isPrivatePdfPath, savePrivatePdf } from './pdf-storage.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const privatePath = path.join(root, 'private');
const uploadsPath = path.join(privatePath, 'uploads');
const legacySubjectsFile = path.join(privatePath, 'data', 'subjects.json');
const clientPath = path.join(root, 'dist');
const maxPdfSize = 25 * 1024 * 1024;
const subjectsTable = 'codestudio_subjects';
const seedSubjects = [
  { id: 'sdn', name: 'SDN', title: 'Software Defined Networking' },
  { id: 'nosql', name: 'NoSQL', title: 'NoSQL Technologies' },
  { id: 'asip', name: 'ASIP', title: 'Applied Signal & Image Processing' }
];

fs.mkdirSync(uploadsPath, { recursive: true });

if (process.env.TRUST_PROXY) {
  const proxyHops = Number(process.env.TRUST_PROXY);
  if (!Number.isSafeInteger(proxyHops) || proxyHops < 1) {
    throw new Error('TRUST_PROXY must be a positive number of trusted proxy hops.');
  }
  app.set('trust proxy', proxyHops);
}
if (isProduction) {
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    throw new Error('Production requires a SESSION_SECRET of at least 32 characters.');
  }
  for (const name of ['DATABASE_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'BLOB_READ_WRITE_TOKEN']) {
    if (!process.env[name]) throw new Error(`Production requires ${name} to be configured.`);
  }
}

let databaseReady;

async function ensureDatabase() {
  getDatabase();
  if (!databaseReady) {
    databaseReady = (async () => {
      const existing = await queryDatabase(`SELECT id FROM ${subjectsTable} LIMIT 1`);
      if (existing.length === 0 && fs.existsSync(legacySubjectsFile)) {
        const stored = JSON.parse(fs.readFileSync(legacySubjectsFile, 'utf8'));
        if (stored?.version !== 1 || !Array.isArray(stored.subjects)) {
          throw new Error(`Invalid subject store format at ${legacySubjectsFile}.`);
        }
        const migrated = stored.subjects.map((subject) => {
          if (!subject.id || !subject.name) {
            throw new Error(`Invalid subject record in ${legacySubjectsFile}.`);
          }
          return {
            id: subject.id,
            name: subject.name,
            title: subject.title || subject.name,
            pdf_path: null,
            pdf_filename: null,
            pdf_uploaded_at: null
          };
        });
        if (migrated.length) {
          for (const subject of migrated) {
            await queryDatabase(
              `INSERT INTO ${subjectsTable} (id, name, title, pdf_path, pdf_filename, pdf_uploaded_at)
               VALUES ($1, $2, $3, NULL, NULL, NULL)
               ON CONFLICT (id) DO NOTHING`,
              [subject.id, subject.name, subject.title]
            );
          }
        }
      }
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
}

function publicSubject(subject) {
  const hasPdf = isPrivatePdfPath(subject.pdf_path);
  return {
    id: subject.id,
    name: subject.name,
    title: subject.title,
    hasPdf,
    pdfFilename: hasPdf ? subject.pdf_filename || null : null,
    pdfUploadedAt: hasPdf ? subject.pdf_uploaded_at || null : null,
    pdfUrl: hasPdf ? `/api/subjects/${encodeURIComponent(subject.id)}/pdf` : null
  };
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function findSubject(id) {
  const rows = await queryDatabase(`SELECT * FROM ${subjectsTable} WHERE id = $1 LIMIT 1`, [id]);
  return rows[0] || null;
}

async function subjectByName(name) {
  const normalized = name.trim().toLocaleLowerCase('en');
  const subjects = await queryDatabase(`SELECT * FROM ${subjectsTable}`);
  return subjects.find((subject) =>
    subject.name.toLocaleLowerCase('en') === normalized || subject.id.toLocaleLowerCase('en') === normalized
  ) || null;
}

function createAdminSession(req, res, next) {
  req.session.regenerate((error) => {
    if (error) return next(error);
    req.session.adminAuthenticated = true;
    req.session.save((saveError) => {
      if (saveError) return next(saveError);
      res.json({ authenticated: true, admin: true });
    });
  });
}

function requireAdmin(req, res, next) {
  if (req.session.adminAuthenticated !== true) {
    return res.status(401).json({ error: 'Administrator sign-in is required.' });
  }
  next();
}

const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many failed administrator sign-in attempts. Try again in 15 minutes.' },
  skipSuccessfulRequests: true
});
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadsPath),
    filename: (_req, _file, callback) => callback(null, `${crypto.randomUUID()}.pdf`)
  }),
  limits: { fileSize: maxPdfSize, files: 1, fields: 1, fieldSize: 256, parts: 2 },
  fileFilter: (_req, file, callback) => {
    const extensionValid = path.extname(file.originalname).toLowerCase() === '.pdf';
    const mimeValid = ['application/pdf', 'application/x-pdf', 'application/octet-stream'].includes(file.mimetype);
    if (!extensionValid || !mimeValid) {
      const error = new Error('Choose a PDF file with a .pdf extension.');
      error.status = 415;
      return callback(error);
    }
    callback(null, true);
  }
});

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-eval'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      workerSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'", 'blob:'],
      frameSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: '10kb' }));
app.use(session({
  name: 'codestudio.sid',
  secret: process.env.SESSION_SECRET || 'local-development-secret-change-before-deploying',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: isProduction,
    maxAge: 2 * 60 * 60 * 1000
  }
}));
app.use('/monaco/vs', express.static(
  path.join(root, 'node_modules', 'monaco-editor', 'min', 'vs'),
  { maxAge: '1d', immutable: true }
));
app.use('/api', asyncRoute(async (_req, _res, next) => {
  await ensureDatabase();
  next();
}));

app.get('/api/session', asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ adminAuthenticated: req.session.adminAuthenticated === true });
}));

app.get('/api/subjects', asyncRoute(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const subjects = await queryDatabase(`SELECT * FROM ${subjectsTable} ORDER BY name`);
  res.json({ subjects: subjects.map(publicSubject) });
}));

app.post('/api/admin/login', adminLoginLimiter, asyncRoute(async (req, res, next) => {
  const key = loginAttemptKey(req);
  if (await isLoginRateLimited(key)) {
    return res.status(429).json({ error: 'Too many failed administrator sign-in attempts. Try again in 15 minutes.' });
  }
  if (!await verifyAdminCredentials(req.body?.email, req.body?.password)) {
    await recordFailedLogin(key);
    return res.status(401).json({ error: 'Incorrect administrator email or password.' });
  }
  await clearFailedLogins(key);
  createAdminSession(req, res, next);
}));

app.post('/api/logout', (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('codestudio.sid', { httpOnly: true, sameSite: 'strict', secure: isProduction });
    res.json({ authenticated: false });
  });
});

app.get('/api/admin/subjects', requireAdmin, asyncRoute(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const subjects = await queryDatabase(`SELECT * FROM ${subjectsTable} ORDER BY name`);
  res.json({ subjects: subjects.map(publicSubject), maxPdfBytes: maxPdfSize, uploadMode: 'multipart' });
}));

app.post('/api/admin/subjects', requireAdmin, asyncRoute(async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (name.length < 2 || name.length > 48 || !/^[\p{L}\p{N}][\p{L}\p{N} .&()_-]*$/u.test(name)) {
    return res.status(400).json({ error: 'Subject name must be 2–48 letters, numbers, spaces, or . & ( ) _ - characters.' });
  }
  const id = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id) return res.status(400).json({ error: 'Subject name must include a letter or number.' });
  if (await subjectByName(name) || await findSubject(id)) {
    return res.status(409).json({ error: 'A subject with that name already exists.' });
  }
  const record = {
    id,
    name,
    title: name
  };
  try {
    const rows = await queryDatabase(
      `INSERT INTO ${subjectsTable} (id, name, title)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [record.id, record.name, record.title]
    );
    const subject = rows[0];
    res.status(201).json({ subject: publicSubject(subject) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'A subject with that name already exists.' });
    throw error;
  }
}));

app.post('/api/admin/pdfs', requireAdmin, upload.single('pdf'), asyncRoute(async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a PDF file to upload.' });
  const subjectName = typeof req.body?.subjectName === 'string' ? req.body.subjectName.trim() : '';
  const subject = await subjectByName(subjectName);
  if (!subject) {
    fs.unlinkSync(req.file.path);
    return res.status(404).json({ error: 'Subject not found. Add the journal before uploading its PDF.' });
  }
  const pdfFilename = path.basename(req.file.originalname).slice(0, 255);
  try {
    const pdfPath = await savePrivatePdf(subject.id, fs.readFileSync(req.file.path));
    const previousPdfPath = subject.pdf_path;
    const rows = await queryDatabase(
      `UPDATE ${subjectsTable}
       SET pdf_path = $1, pdf_filename = $2, pdf_uploaded_at = now()
       WHERE id = $3
       RETURNING *`,
      [pdfPath, pdfFilename, subject.id]
    );
    const updated = rows[0];
    if (isPrivatePdfPath(previousPdfPath) && previousPdfPath !== pdfPath) {
      await deletePrivatePdf(previousPdfPath);
    }
    res.status(201).json({ subject: publicSubject(updated) });
  } finally {
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
  }
}));

app.delete('/api/admin/subjects/:id/pdf', requireAdmin, asyncRoute(async (req, res) => {
  const subject = await findSubject(req.params.id);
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

app.get('/api/subjects/:id/pdf', requireAdmin, asyncRoute(async (req, res, next) => {
  const subject = await findSubject(req.params.id);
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

if (fs.existsSync(clientPath)) {
  app.use(express.static(clientPath, { index: false }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(clientPath, 'index.html'));
  });
}

app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'PDF files must be 25 MB or smaller.' });
    return res.status(400).json({ error: 'The PDF upload could not be processed.' });
  }
  if (error.status && error.status < 600) return res.status(error.status).json({ error: error.message });
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

app.listen(port, () => console.log(`CodeStudio server listening on http://localhost:${port}`));
