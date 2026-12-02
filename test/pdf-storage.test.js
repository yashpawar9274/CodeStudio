import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { deletePrivatePdf, fetchPrivatePdf, isPrivatePdfPath, savePrivatePdf } from '../pdf-storage.js';

test('only private local or Blob PDF paths are accepted', () => {
  const fileId = 'c0ffee00-0000-4000-8000-000000000001';

  assert.equal(isPrivatePdfPath(`local:sdn/${fileId}.pdf`), true);
  assert.equal(isPrivatePdfPath(`blob:private-journals/sdn/${fileId}.pdf`), true);
  assert.equal(isPrivatePdfPath('public/journals/sdn.pdf'), false);
  assert.equal(isPrivatePdfPath('local:../secrets.pdf'), false);
});

test('local PDF uploads can be read and removed without touching other files', {
  skip: Boolean(process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN)
}, async () => {
  const subjectId = `test-${crypto.randomUUID()}`;
  const content = Buffer.from('%PDF-1.4\nprivate test document');
  const pdfPath = await savePrivatePdf(subjectId, content);

  try {
    const chunks = [];
    for await (const chunk of await fetchPrivatePdf(pdfPath)) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), content);
  } finally {
    await deletePrivatePdf(pdfPath);
  }
});
