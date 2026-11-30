import crypto from 'node:crypto';

export function verifyAdminPin(candidate) {
  const expected = process.env.ADMIN_PIN;
  if (!expected || !/^\d{6}$/.test(expected)) {
    const error = new Error('ADMIN_PIN must be configured as a six-digit PIN.');
    error.status = 503;
    throw error;
  }
  if (typeof candidate !== 'string' || !/^\d{6}$/.test(candidate)) return false;
  const expectedBuffer = Buffer.from(expected);
  const candidateBuffer = Buffer.from(candidate);
  return crypto.timingSafeEqual(expectedBuffer, candidateBuffer);
}
