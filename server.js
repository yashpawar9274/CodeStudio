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
  createSupabaseAuthClient, getSupabaseAdminEmail, getSupabaseDatabase, querySupabase, subjectsTable
} from './supabase.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const privatePath = path.join(root, 'private');
const uploadsPath = path.join(privatePath, 'uploads');
const suppliedPdfPath = path.join(privatePath, 'pdfs');
const legacySubjectsFile = path.join(privatePath, 'data', 'subjects.json');
const clientPath = path.join(root, 'dist');
const maxPdfSize = 25 * 1024 * 1024;
const seedSubjects = [
  { id: 'sdn', name: 'SDN', title: 'Software Defined Networking' },
  { id: 'nosql', name: 'NoSQL', title: 'NoSQL Technologies' },
  { id: 'asip', name: 'ASIP', title: 'Applied Signal & Image Processing' }
];
const devSubjectPasswords = { SDN: '1234', NoSQL: '1234', ASIP: '12345' };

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
  for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ADMIN_EMAIL',
    'SDN_PASSWORD', 'NOSQL_PASSWORD', 'ASIP_PASSWORD']) {
    if (!process.env[name]) throw new Error(`Production requires ${name} to be configured.`);
  }
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  return {
    passwordSalt: salt.toString('hex'),
    passwordHash: crypto.scryptSync(password, salt, 64).toString('hex')
  };
}

function verifyPassword(password, user) {
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024) return false;
  const salt = Buffer.from(user.password_salt, 'hex');
  const expected = Buffer.from(user.password_hash, 'hex');
  if (salt.length !== 16 || expected.length !== 64) return false;
  const attempt = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(expected, attempt);
}

let databaseReady;

async function ensureDatabase() {
  const database = getSupabaseDatabase();
  if (!databaseReady) {
    databaseReady = (async () => {
      const existing = await querySupabase(database.from(subjectsTable).select('id').limit(1));
      if (existing.length === 0 && fs.existsSync(legacySubjectsFile)) {
        const stored = JSON.parse(fs.readFileSync(legacySubjectsFile, 'utf8'));
        if (stored?.version !== 1 || !Array.isArray(stored.subjects)) {
          throw new Error(`Invalid subject store format at ${legacySubjectsFile}.`);
        }
        const migrated = stored.subjects.map((subject) => {
          if (!subject.id || !subject.name || !subject.passwordSalt || !subject.passwordHash) {
            throw new Error(`Invalid subject record in ${legacySubjectsFile}.`);
          }
          let pdfPath = null;
          if (subject.pdfFile) {
            if (!['pdfs', 'uploads'].includes(subject.pdfLocation) || path.basename(subject.pdfFile) !== subject.pdfFile) {
              throw new Error(`Invalid PDF path in subject record in ${legacySubjectsFile}.`);
            }
            pdfPath = `${subject.pdfLocation}/${subject.pdfFile}`;
          }
          return {
            id: subject.id,
            name: subject.name,
            title: subject.title || subject.name,
            password_salt: subject.passwordSalt,
            password_hash: subject.passwordHash,
            credential_source: subject.credentialSource || 'development-default',
            pdf_path: pdfPath,
            pdf_filename: pdfPath ? subject.pdfOriginalName || subject.pdfFile : null,
            pdf_uploaded_at: pdfPath ? subject.pdfUploadedAt : null
          };
        });
        if (migrated.length) {
          await querySupabase(database.from(subjectsTable).upsert(migrated, { onConflict: 'id', ignoreDuplicates: true }));
        }
      }
      const seeds = seedSubjects.map((subject) => {
        const envName = `${subject.name.toUpperCase()}_PASSWORD`;
        const configuredPassword = process.env[envName];
        const password = configuredPassword || devSubjectPasswords[subject.name];
        const credentials = hashPassword(password);
        return {
          ...subject,
          password_salt: credentials.passwordSalt,
          password_hash: credentials.passwordHash,
          credential_source: configuredPassword ? 'environment' : 'development-default'
        };
      });
      await querySupabase(database.from(subjectsTable).upsert(seeds, { onConflict: 'id', ignoreDuplicates: true }));
    })().catch((error) => {
      databaseReady = null;
      throw error;
    });
  }
  await databaseReady;
}

function publicSubject(subject) {
  return {
    id: subject.id,
    name: subject.name,
    title: subject.title,
    hasPdf: Boolean(subject.pdf_file),
    pdfFilename: subject.pdf_filename || null,
    pdfUploadedAt: subject.pdf_uploaded_at || null
  };
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function findSubject(id) {
  return querySupabase(getSupabaseDatabase().from(subjectsTable).select('*').eq('id', id).maybeSingle());
}

async function subjectByName(name) {
  const normalized = name.trim().toLocaleLowerCase('en');
  const subjects = await querySupabase(getSupabaseDatabase().from(subjectsTable).select('*'));
  return subjects.find((subject) =>
    subject.name.toLocaleLowerCase('en') === normalized || subject.id.toLocaleLowerCase('en') === normalized
  ) || null;
}

function regenerateSession(req, res, next, values, subject = null) {
  req.session.regenerate((error) => {
    if (error) return next(error);
    Object.assign(req.session, values);
    req.session.save((saveError) => {
      if (saveError) return next(saveError);
      res.json(values.subjectId
        ? { authenticated: true, subject: publicSubject(subject) }
        : { authenticated: true, admin: true });
    });
  });
}

function requireAdmin(req, res, next) {
  if (req.session.adminAuthenticated !== true) {
    return res.status(401).json({ error: 'Administrator sign-in is required.' });
  }
  next();
}

function requireSubject(req, res, next) {
  findSubject(req.params.id).then((subject) => {
    if (!subject) return res.status(404).json({ error: 'Subject not found.' });
    if (req.session.subjectId !== subject.id) {
      return res.status(401).json({ error: 'Sign in to this subject to view its journal.' });
    }
    req.subject = subject;
    next();
  }).catch(next);
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many failed sign-in attempts. Try again in 15 minutes.' },
  skipSuccessfulRequests: true
});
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
  const subject = req.session.subjectId ? await findSubject(req.session.subjectId) : null;
  res.json({
    authenticated: Boolean(subject),
    subject: subject ? publicSubject(subject) : null,
    adminAuthenticated: req.session.adminAuthenticated === true
  });
}));

app.get('/api/subjects', asyncRoute(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const subjects = await querySupabase(getSupabaseDatabase().from(subjectsTable).select('*').order('name'));
  res.json({ subjects: subjects.map(publicSubject) });
}));

app.post('/api/login', loginLimiter, asyncRoute(async (req, res, next) => {
  const name = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const subject = await subjectByName(name);
  if (!subject || !verifyPassword(password, subject)) {
    return res.status(401).json({ error: 'Incorrect subject name or password.' });
  }
  regenerateSession(req, res, next, { subjectId: subject.id }, subject);
}));

app.post('/api/admin/login', adminLoginLimiter, asyncRoute(async (req, res, next) => {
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
    return res.status(401).json({ error: 'Incorrect administrator email or password.' });
  }
  regenerateSession(req, res, next, { adminAuthenticated: true });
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
  const subjects = await querySupabase(getSupabaseDatabase().from(subjectsTable).select('*').order('name'));
  res.json({ subjects: subjects.map(publicSubject), maxPdfBytes: maxPdfSize, uploadMode: 'multipart' });
}));

app.post('/api/admin/subjects', requireAdmin, asyncRoute(async (req, res) => {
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
  if (await subjectByName(name) || await findSubject(id)) {
    return res.status(409).json({ error: 'A subject with that name already exists.' });
  }
  const credentials = hashPassword(password);
  const record = {
    id,
    name,
    title: name,
    password_salt: credentials.passwordSalt,
    password_hash: credentials.passwordHash,
    credential_source: 'admin-managed'
  };
  try {
    const subject = await querySupabase(getSupabaseDatabase().from(subjectsTable).insert(record).select('*').single());
    res.status(201).json({ subject: publicSubject(subject) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'A subject with that name already exists.' });
    throw error;
  }
}));

app.put('/api/admin/subjects/:id/password', requireAdmin, asyncRoute(async (req, res) => {
  const subject = await findSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 8 || password.length > 1024) {
    return res.status(400).json({ error: 'Subject passwords must be at least 8 characters.' });
  }
  const credentials = hashPassword(password);
  await querySupabase(getSupabaseDatabase().from(subjectsTable).update({
    password_salt: credentials.passwordSalt,
    password_hash: credentials.passwordHash,
    credential_source: 'admin-managed'
  }).eq('id', subject.id));
  res.json({ ok: true });
}));

app.post('/api/admin/pdfs', requireAdmin, upload.single('pdf'), asyncRoute(async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a PDF file to upload.' });
  const signature = fs.readFileSync(req.file.path).subarray(0, 5).toString('ascii');
  if (signature !== '%PDF-') {
    fs.unlinkSync(req.file.path);
    return res.status(415).json({ error: 'The selected file does not have a valid PDF signature.' });
  }
  const subjectName = typeof req.body?.subjectName === 'string' ? req.body.subjectName.trim() : '';
  const subject = await subjectByName(subjectName);
  if (!subject) {
    fs.unlinkSync(req.file.path);
    return res.status(404).json({ error: 'Subject not found. Add the subject before uploading its PDF.' });
  }

  const previousPdf = typeof subject.pdf_path === 'string' && subject.pdf_path.startsWith('uploads/')
    ? path.join(uploadsPath, path.basename(subject.pdf_path))
    : null;
  const pdfFilename = path.basename(req.file.originalname).slice(0, 255);
  let updated;
  try {
    updated = await querySupabase(getSupabaseDatabase().from(subjectsTable).update({
      pdf_path: `uploads/${req.file.filename}`,
      pdf_filename: pdfFilename,
      pdf_uploaded_at: new Date().toISOString()
    }).eq('id', subject.id).select('*').single());
  } catch (error) {
    fs.unlinkSync(req.file.path);
    throw error;
  }
  if (previousPdf && previousPdf !== req.file.path && fs.existsSync(previousPdf)) fs.unlinkSync(previousPdf);
  res.status(201).json({ subject: publicSubject(updated) });
}));

app.delete('/api/admin/subjects/:id/pdf', requireAdmin, asyncRoute(async (req, res) => {
  const subject = await findSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  if (!subject.pdf_path) return res.status(404).json({ error: 'This subject has no PDF to delete.' });
  const oldPdf = subject.pdf_path.startsWith('uploads/')
    ? path.join(uploadsPath, path.basename(subject.pdf_path))
    : null;
  const updated = await querySupabase(getSupabaseDatabase().from(subjectsTable).update({
    pdf_path: null,
    pdf_filename: null,
    pdf_uploaded_at: null
  }).eq('id', subject.id).select('*').single());
  if (oldPdf && fs.existsSync(oldPdf)) fs.unlinkSync(oldPdf);
  res.json({ subject: publicSubject(updated) });
}));

app.get('/api/subjects/:id/pdf', requireSubject, (req, res, next) => {
  const pdfPath = req.subject.pdf_path;
  const directories = { pdfs: suppliedPdfPath, uploads: uploadsPath };
  const location = typeof pdfPath === 'string' ? pdfPath.split('/')[0] : '';
  const directory = directories[location];
  const filename = directory ? path.basename(pdfPath) : null;
  if (!directory || !filename || filename !== pdfPath.slice(`${location}/`.length)) {
    return res.status(404).json({ error: 'A PDF has not been uploaded for this subject.' });
  }
  const file = path.resolve(directory, filename);
  if (!file.startsWith(`${path.resolve(directory)}${path.sep}`)) {
    return res.status(404).json({ error: 'Journal not found.' });
  }
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'The subject PDF could not be found.' });
  res.set({
    'Cache-Control': 'private, no-store',
    'Content-Disposition': `inline; filename="${req.subject.id}-journal.pdf"`
  });
  res.type('application/pdf').sendFile(file, (error) => {
    if (error && !res.headersSent) next(error);
  });
});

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
