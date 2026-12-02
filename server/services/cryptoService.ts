import crypto from 'crypto';
import { getConfig } from '../config/env.ts';

/**
 * Ciphertext format versions:
 * - Legacy (v1): `ivHex:authTagHex:encryptedHex` (3 colon-separated parts)
 * - Current (v2): `v2:ivHex:authTagHex:encryptedHex` (4 parts, `v2` prefix)
 *
 * The version prefix lets operators rotate TOKEN_ENCRYPTION_KEY safely:
 * set the new key as TOKEN_ENCRYPTION_KEY, keep the old key in
 * TOKEN_ENCRYPTION_KEY_PREVIOUS, run the re-encryption migration, then
 * remove the previous key. Decryption transparently accepts both formats
 * and both keys; encryption always uses the current key and v2 format.
 */
const CURRENT_FORMAT_PREFIX = 'v2';

export class TokenDecryptionError extends Error {
  constructor(message = 'Stored token could not be decrypted with the configured TOKEN_ENCRYPTION_KEY.') {
    super(message);
    this.name = 'TokenDecryptionError';
  }
}

/**
 * Derive a 32-byte key from a raw secret string using SHA-256.
 */
function deriveKeyBuffer(rawSecret: string): Buffer {
  return crypto.createHash('sha256').update(rawSecret).digest();
}

function getCurrentKeyBuffer(): Buffer {
  const { tokenEncryptionKey } = getConfig();
  return deriveKeyBuffer(tokenEncryptionKey);
}

function getPreviousKeyBuffer(): Buffer | null {
  const { tokenEncryptionKeyPrevious } = getConfig();
  if (!tokenEncryptionKeyPrevious) return null;
  return deriveKeyBuffer(tokenEncryptionKeyPrevious);
}

function aesGcmDecrypt(key: Buffer, ivHex: string, authTagHex: string, encryptedHex: string): string {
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

/**
 * Encrypts sensitive strings (OAuth access tokens, page tokens) at rest using AES-256-GCM.
 * Always uses the current TOKEN_ENCRYPTION_KEY and the v2 ciphertext format.
 */
export function encryptTokenAtRest(plaintext: string): string {
  if (!plaintext) {
    throw new Error('Cannot encrypt an empty token');
  }
  const key = getCurrentKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${CURRENT_FORMAT_PREFIX}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts an AES-256-GCM encrypted token stored at rest.
 * Accepts both v2 and legacy v1 formats. Tries the current key first, then
 * TOKEN_ENCRYPTION_KEY_PREVIOUS (if configured) to support key rotation.
 * Throws TokenDecryptionError if no configured key can decrypt the payload.
 * Never logs key material or plaintext.
 */
export function decryptTokenAtRest(ciphertextPayload: string): string {
  if (!ciphertextPayload || typeof ciphertextPayload !== 'string') {
    throw new TokenDecryptionError('Stored token is missing or malformed.');
  }
  const parts = ciphertextPayload.split(':');
  let ivHex: string;
  let authTagHex: string;
  let encryptedHex: string;
  if (parts.length === 4 && parts[0] === CURRENT_FORMAT_PREFIX) {
    [, ivHex, authTagHex, encryptedHex] = parts;
  } else if (parts.length === 3) {
    [ivHex, authTagHex, encryptedHex] = parts;
  } else {
    throw new TokenDecryptionError('Stored token has an unrecognized format.');
  }

  const candidateKeys: Buffer[] = [getCurrentKeyBuffer()];
  const previousKey = getPreviousKeyBuffer();
  if (previousKey) candidateKeys.push(previousKey);

  for (const key of candidateKeys) {
    try {
      return aesGcmDecrypt(key, ivHex, authTagHex, encryptedHex);
    } catch {
      // Try the next configured key (rotation fallback)
    }
  }
  throw new TokenDecryptionError();
}

/**
 * Returns true when a ciphertext payload can be decrypted with the current
 * key alone (i.e. it does not need re-encryption after a key rotation).
 */
export function canDecryptWithCurrentKey(ciphertextPayload: string): boolean {
  try {
    const parts = ciphertextPayload.split(':');
    let ivHex: string;
    let authTagHex: string;
    let encryptedHex: string;
    if (parts.length === 4 && parts[0] === CURRENT_FORMAT_PREFIX) {
      [, ivHex, authTagHex, encryptedHex] = parts;
    } else if (parts.length === 3) {
      [ivHex, authTagHex, encryptedHex] = parts;
    } else {
      return false;
    }
    aesGcmDecrypt(getCurrentKeyBuffer(), ivHex, authTagHex, encryptedHex);
    return true;
  } catch {
    return false;
  }
}

/**
 * Startup/health probe: verifies the configured key can encrypt and decrypt.
 * Returns false (without logging any secret material) when misconfigured.
 */
export function probeTokenEncryption(): boolean {
  try {
    const probe = 'cm-studio-encryption-probe';
    const ciphertext = encryptTokenAtRest(probe);
    return decryptTokenAtRest(ciphertext) === probe;
  } catch {
    return false;
  }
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
