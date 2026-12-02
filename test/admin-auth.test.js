import assert from 'node:assert/strict';
import test from 'node:test';
import { hashAdminPassword, verifyPasswordHash } from '../admin-auth.js';

test('administrator passwords verify only against their salted hash', async () => {
  const password = 'correct horse battery staple';
  const hash = await hashAdminPassword(password);

  assert.match(hash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await verifyPasswordHash(password, hash), true);
  assert.equal(await verifyPasswordHash('incorrect password', hash), false);
  assert.equal(await verifyPasswordHash(password, 'not-a-hash'), false);
});

test('administrator bootstrap passwords must be at least 12 characters', async () => {
  await assert.rejects(hashAdminPassword('short'), {
    message: 'ADMIN_PASSWORD must contain 12–256 characters.'
  });
});
