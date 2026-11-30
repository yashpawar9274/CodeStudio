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

const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const privatePath = path.join(root, 'private');
const suppliedPdfPath = path.join(privatePath, 'pdfs');
const uploadsPath = path.join(privatePath, 'uploads');
const dataPath = path.join(privatePath, 'data');
const subjectsFile = path.join(dataPath, 'subjects.json');
const clientPath = path.join(root, 'dist');
const maxPdfSize = 25 * 1024 * 1024;
const seedSubjects = [
  { id: 'sdn', name: 'SDN', title: 'Software Defined Networking', pdfFile: 'sdn.pdf', pdfLocation: 'pdfs', pdfOriginalName: 'sdn.pdf' },
  { id: 'nosql', name: 'NoSQL', title: 'NoSQL Technologies', pdfFile: 'nosql.pdf', pdfLocation: 'pdfs', pdfOriginalName: 'nosql.pdf' },
  { id: 'asip', name: 'ASIP', title: 'Applied Signal & Image Processing', pdfFile: 'asip.pdf', pdfLocation: 'pdfs', pdfOriginalName: 'asip.pdf' }
];
const devSubjectPasswords = { SDN: '1234', NoSQL: '1234', ASIP: '12345' };

fs.mkdirSync(uploadsPath, { recursive: true });
fs.mkdirSync(dataPath, { recursive: true });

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
  for (const name of ['SDN_PASSWORD', 'NOSQL_PASSWORD', 'ASIP_PASSWORD', 'ADMIN_PASSWORD', 'ADMIN_USERNAME']) {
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
  const salt = Buffer.from(user.passwordSalt, 'hex');
  const expected = Buffer.from(user.passwordHash, 'hex');
  if (salt.length !== 16 || expected.length !== 64) return false;
  const attempt = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(expected, attempt);
}

function saveSubjects() {
  const temporary = `${subjectsFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ version: 1, subjects }, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, subjectsFile);
}

function createSeedSubjects() {
  return seedSubjects.map((subject) => {
    const envName = `${subject.name.toUpperCase()}_PASSWORD`;
    const configuredPassword = process.env[envName];
    const password = configuredPassword || devSubjectPasswords[subject.name];
    return {
      ...subject,
      pdfUploadedAt: null,
      credentialSource: configuredPassword ? 'environment' : 'development-default',
      ...hashPassword(password)
    };
  });
}

function readSubjects() {
  if (!fs.existsSync(subjectsFile)) {
    const initial = createSeedSubjects();
    fs.writeFileSync(subjectsFile, JSON.stringify({ version: 1, subjects: initial }, null, 2), { mode: 0o600 });
    return initial;
  }
  const stored = JSON.parse(fs.readFileSync(subjectsFile, 'utf8'));
  if (stored?.version !== 1 || !Array.isArray(stored.subjects)) {
    throw new Error(`Invalid subject store format at ${subjectsFile}.`);
  }
  for (const subject of stored.subjects) {
    if (!subject.id || !subject.name || !subject.passwordSalt || !subject.passwordHash) {
      throw new Error(`Invalid subject record in ${subjectsFile}.`);
    }
  }
  return stored.subjects;
}

const subjects = readSubjects();
let credentialStoreChanged = false;
for (const seeded of seedSubjects) {
  const subject = subjects.find((item) => item.id === seeded.id);
  if (!subject) continue;
  const configuredPassword = process.env[`${seeded.name.toUpperCase()}_PASSWORD`];
  if (configuredPassword && subject.credentialSource !== 'admin-managed') {
    Object.assign(subject, hashPassword(configuredPassword), { credentialSource: 'environment' });
    credentialStoreChanged = true;
  } else if (!subject.credentialSource) {
    subject.credentialSource = 'development-default';
    credentialStoreChanged = true;
  }
}
if (credentialStoreChanged) saveSubjects();
const adminUsername = process.env.ADMIN_USERNAME || 'admin';
const adminCredentials = hashPassword(process.env.ADMIN_PASSWORD || 'admin1234');

function publicSubject(subject) {
  return {
    id: subject.id,
    name: subject.name,
    title: subject.title,
    hasPdf: Boolean(subject.pdfFile),
    pdfFilename: subject.pdfOriginalName || null,
    pdfUploadedAt: subject.pdfUploadedAt || null
  };
}

function findSubject(id) {
  return subjects.find((subject) => subject.id === id);
}

function subjectByName(name) {
  const normalized = name.trim().toLocaleLowerCase('en');
  return subjects.find((subject) =>
    subject.name.toLocaleLowerCase('en') === normalized || subject.id.toLocaleLowerCase('en') === normalized
  );
}

function regenerateSession(req, res, next, values) {
  req.session.regenerate((error) => {
    if (error) return next(error);
    Object.assign(req.session, values);
    req.session.save((saveError) => {
      if (saveError) return next(saveError);
      res.json(values.subjectId
        ? { authenticated: true, subject: publicSubject(findSubject(values.subjectId)) }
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
  const subject = findSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  if (req.session.subjectId !== subject.id) {
    return res.status(401).json({ error: 'Sign in to this subject to view its journal.' });
  }
  req.subject = subject;
  next();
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

app.get('/api/session', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const subject = req.session.subjectId ? findSubject(req.session.subjectId) : null;
  res.json({
    authenticated: Boolean(subject),
    subject: subject ? publicSubject(subject) : null,
    adminAuthenticated: req.session.adminAuthenticated === true
  });
});

app.get('/api/subjects', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ subjects: subjects.map(publicSubject) });
});

app.post('/api/login', loginLimiter, (req, res, next) => {
  const name = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const subject = subjectByName(name);
  if (!subject || !verifyPassword(password, subject)) {
    return res.status(401).json({ error: 'Incorrect subject name or password.' });
  }
  regenerateSession(req, res, next, { subjectId: subject.id });
});

app.post('/api/admin/login', adminLoginLimiter, (req, res, next) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (username.toLocaleLowerCase('en') !== adminUsername.toLocaleLowerCase('en') || !verifyPassword(password, adminCredentials)) {
    return res.status(401).json({ error: 'Incorrect administrator name or password.' });
  }
  regenerateSession(req, res, next, { adminAuthenticated: true });
});

app.post('/api/logout', (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('codestudio.sid', { httpOnly: true, sameSite: 'strict', secure: isProduction });
    res.json({ authenticated: false });
  });
});

app.get('/api/admin/subjects', requireAdmin, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ subjects: subjects.map(publicSubject), maxPdfBytes: maxPdfSize, uploadMode: 'multipart' });
});

app.post('/api/admin/subjects', requireAdmin, (req, res) => {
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
  if (subjects.some((subject) => subject.name.toLocaleLowerCase('en') === name.toLocaleLowerCase('en') || subject.id === id)) {
    return res.status(409).json({ error: 'A subject with that name already exists.' });
  }
  const subject = {
    id,
    name,
    title: name,
    pdfFile: null,
    pdfLocation: null,
    pdfOriginalName: null,
    pdfUploadedAt: null,
    credentialSource: 'admin-managed',
    ...hashPassword(password)
  };
  subjects.push(subject);
  try {
    saveSubjects();
  } catch (error) {
    subjects.pop();
    throw error;
  }
  res.status(201).json({ subject: publicSubject(subject) });
});

app.put('/api/admin/subjects/:id/password', requireAdmin, (req, res) => {
  const subject = findSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 8 || password.length > 1024) {
    return res.status(400).json({ error: 'Subject passwords must be at least 8 characters.' });
  }
  const previous = {
    passwordSalt: subject.passwordSalt,
    passwordHash: subject.passwordHash,
    credentialSource: subject.credentialSource
  };
  Object.assign(subject, hashPassword(password), { credentialSource: 'admin-managed' });
  try {
    saveSubjects();
  } catch (error) {
    Object.assign(subject, previous);
    throw error;
  }
  res.json({ ok: true });
});

app.post('/api/admin/pdfs', requireAdmin, upload.single('pdf'), (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a PDF file to upload.' });
  const signature = fs.readFileSync(req.file.path).subarray(0, 5).toString('ascii');
  if (signature !== '%PDF-') {
    fs.unlinkSync(req.file.path);
    return res.status(415).json({ error: 'The selected file does not have a valid PDF signature.' });
  }
  const subjectName = typeof req.body?.subjectName === 'string' ? req.body.subjectName.trim() : '';
  const subject = subjectByName(subjectName);
  if (!subject) {
    fs.unlinkSync(req.file.path);
    return res.status(404).json({ error: 'Subject not found. Add the subject before uploading its PDF.' });
  }

  const previousPdf = subject.pdfLocation === 'uploads' ? subject.pdfFile : null;
  const previousRecord = {
    pdfFile: subject.pdfFile,
    pdfLocation: subject.pdfLocation,
    pdfOriginalName: subject.pdfOriginalName,
    pdfUploadedAt: subject.pdfUploadedAt
  };
  subject.pdfFile = req.file.filename;
  subject.pdfLocation = 'uploads';
  subject.pdfOriginalName = path.basename(req.file.originalname).slice(0, 255);
  subject.pdfUploadedAt = new Date().toISOString();
  try {
    saveSubjects();
  } catch (error) {
    Object.assign(subject, previousRecord);
    fs.unlinkSync(req.file.path);
    return next(error);
  }
  if (previousPdf) {
    const oldPath = path.join(uploadsPath, path.basename(previousPdf));
    if (oldPath !== req.file.path && fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
  }
  res.status(201).json({ subject: publicSubject(subject) });
});

app.delete('/api/admin/subjects/:id/pdf', requireAdmin, (req, res) => {
  const subject = findSubject(req.params.id);
  if (!subject) return res.status(404).json({ error: 'Subject not found.' });
  if (!subject.pdfFile) return res.status(404).json({ error: 'This subject has no PDF to delete.' });
  const oldPdf = subject.pdfLocation === 'uploads' ? path.join(uploadsPath, path.basename(subject.pdfFile)) : null;
  const previousRecord = {
    pdfFile: subject.pdfFile,
    pdfLocation: subject.pdfLocation,
    pdfOriginalName: subject.pdfOriginalName,
    pdfUploadedAt: subject.pdfUploadedAt
  };
  subject.pdfFile = null;
  subject.pdfLocation = null;
  subject.pdfOriginalName = null;
  subject.pdfUploadedAt = null;
  try {
    saveSubjects();
  } catch (error) {
    Object.assign(subject, previousRecord);
    throw error;
  }
  if (oldPdf && fs.existsSync(oldPdf)) fs.unlinkSync(oldPdf);
  res.json({ subject: publicSubject(subject) });
});

app.get('/api/subjects/:id/pdf', requireSubject, (req, res, next) => {
  const directories = { pdfs: suppliedPdfPath, uploads: uploadsPath };
  const directory = directories[req.subject.pdfLocation];
  const filename = req.subject.pdfFile;
  if (!directory || !filename || path.basename(filename) !== filename) {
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
  if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message });
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

app.listen(port, () => console.log(`CodeStudio server listening on http://localhost:${port}`));
