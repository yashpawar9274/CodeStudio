import crypto from 'node:crypto';
import { del, get, put } from '@vercel/blob';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const localPdfDirectory = path.join(root, 'private', 'pdfs', 'uploads');
const maxPdfBytes = 25 * 1024 * 1024;
const validPdfPath = /^(?:local:[a-z0-9-]+\/[a-f0-9-]{36}\.pdf|blob:private-journals\/[a-z0-9-]+\/[a-f0-9-]{36}\.pdf)$/i;

export function isPrivatePdfPath(pdfPath) {
  return typeof pdfPath === 'string' && validPdfPath.test(pdfPath);
}

export async function savePrivatePdf(subjectId, content) {
  if (typeof subjectId !== 'string' || !/^[a-z0-9-]+$/.test(subjectId) ||
      !Buffer.isBuffer(content) || content.length === 0 || content.length > maxPdfBytes ||
      content.subarray(0, 5).toString('ascii') !== '%PDF-') {
    const error = new Error('The selected file is too large or does not have a valid PDF signature.');
    error.status = 415;
    throw error;
  }

  const fileId = crypto.randomUUID();
  if (process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN) {
    const pathname = `private-journals/${subjectId}/${fileId}.pdf`;
    await put(pathname, content, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/pdf'
    });
    return `blob:${pathname}`;
  }

  await fsPromises.mkdir(localPdfDirectory, { recursive: true });
  const filename = `${subjectId}/${fileId}.pdf`;
  const directory = path.dirname(path.join(localPdfDirectory, filename));
  await fsPromises.mkdir(directory, { recursive: true });
  await fsPromises.writeFile(path.join(localPdfDirectory, filename), content);
  return `local:${filename}`;
}

export async function fetchPrivatePdf(pdfPath) {
  if (!isPrivatePdfPath(pdfPath)) {
    const error = new Error('A private PDF has not been uploaded for this subject.');
    error.status = 404;
    throw error;
  }

  if (pdfPath.startsWith('blob:')) {
    const result = await get(pdfPath.slice('blob:'.length), { access: 'private' });
    if (!result || !result.stream) {
      const error = new Error('The private PDF could not be found in storage.');
      error.status = 404;
      throw error;
    }
    return Readable.fromWeb(result.stream);
  }

  const filename = pdfPath.slice('local:'.length);
  return fs.createReadStream(path.join(localPdfDirectory, filename));
}

export async function deletePrivatePdf(pdfPath) {
  if (!isPrivatePdfPath(pdfPath)) {
    const error = new Error('The private PDF path is invalid.');
    error.status = 400;
    throw error;
  }
  if (pdfPath.startsWith('blob:')) {
    await del(pdfPath.slice('blob:'.length), { access: 'private' });
    return;
  }
  const filename = pdfPath.slice('local:'.length);
  await fsPromises.unlink(path.join(localPdfDirectory, filename));
}
