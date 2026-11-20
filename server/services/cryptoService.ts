import crypto from 'crypto';
import { getConfig } from '../config/env.ts';

/**
 * Derive a 32-byte key from the configured TOKEN_ENCRYPTION_KEY using SHA-256
 */
function getEncryptionKeyBuffer(): Buffer {
  const { tokenEncryptionKey } = getConfig();
  return crypto.createHash('sha256').update(tokenEncryptionKey).digest();
}

/**
 * Encrypts sensitive strings (OAuth access tokens, page tokens) at rest using AES-256-GCM.
 */
export function encryptTokenAtRest(plaintext: string): string {
  if (!plaintext) {
    throw new Error('Cannot encrypt an empty token');
  }
  const key = getEncryptionKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts an AES-256-GCM encrypted token stored at rest.
 */
export function decryptTokenAtRest(ciphertextPayload: string): string {
  const parts = ciphertextPayload.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted token format');
  }
  const [ivHex, authTagHex, encryptedHex] = parts;
  const key = getEncryptionKeyBuffer();
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

const DUMMY_PASSWORD_SALT = '0123456789abcdef0123456789abcdef';
const DUMMY_PASSWORD_KEY = crypto.scryptSync(
  'cm_studio_dummy_secret_baseline_value',
  DUMMY_PASSWORD_SALT,
  64
);

/**
 * Hashes user passwords using scrypt with a 16-byte random salt.
 */
export function hashPassword(password: string): string {
  if (!password || typeof password !== 'string') {
    throw new Error('Password must be a non-empty string');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

/**
 * Verifies a password against a stored scrypt hash using timingSafeEqual.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (
    !password ||
    typeof password !== 'string' ||
    !storedHash ||
    typeof storedHash !== 'string'
  ) {
    return false;
  }
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex || keyHex.length !== 128) return false;
  try {
    const keyBuffer = Buffer.from(keyHex, 'hex');
    const derivedBuffer = crypto.scryptSync(password, salt, 64);
    if (keyBuffer.length !== 64 || keyBuffer.length !== derivedBuffer.length) {
      return false;
    }
    return crypto.timingSafeEqual(keyBuffer, derivedBuffer);
  } catch {
    return false;
  }
}

/**
 * Constant-time password check that runs a full scrypt derivation even when the user record does not exist,
 * preventing timing-based email enumeration. Always returns false when storedHash is missing.
 */
export function verifyPasswordConstantTime(
  password: string,
  storedHash: string | null | undefined
): boolean {
  if (!storedHash) {
    if (typeof password === 'string' && password.length > 0) {
      const derived = crypto.scryptSync(password, DUMMY_PASSWORD_SALT, 64);
      crypto.timingSafeEqual(DUMMY_PASSWORD_KEY, derived);
    }
    return false;
  }
  return verifyPassword(password, storedHash);
}

/**
 * Generates a cryptographically strong random hex token (for OAuth state or session IDs).
 */
export function generateSecureRandomToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

/**
 * Redacts potential OAuth tokens, secrets, or session strings from operational log messages.
 */
export function redactSensitiveLogText(text: string): string {
  if (!text) return '';
  return text
    .replace(
      /(access_token|page_access_token|client_secret|api_secret|password|token)=([^&\s"']+)/gi,
      '$1=[REDACTED]'
    )
    .replace(/EAAB[a-zA-Z0-9_-]{8,}/g, 'EAAB[REDACTED]');
}
