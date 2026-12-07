'use strict';

/**
 * AES-256-GCM helpers for encrypted rows in `app_settings.value_encrypted`.
 *
 * STORAGE FORMAT (unchanged from the original implementation, so existing
 * rows remain readable):   base64(iv) . base64(authTag) . base64(ciphertext)
 *   - iv:  12 random bytes
 *   - tag: 16-byte GCM authentication tag
 *
 * KEY DERIVATION (unchanged): key = SHA-256(APP_ENCRYPTION_KEY as UTF-8),
 * and APP_ENCRYPTION_KEY must be at least 32 characters.
 *
 * Nothing in this module logs or returns key material or plaintext values
 * in error messages.
 */

const crypto = require('crypto');

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Error codes let callers distinguish "no key" from "wrong key" from "bad row". */
class SettingsCryptoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SettingsCryptoError';
    this.code = code;
  }
}

function deriveKey(secret) {
  const value = String(secret || '');
  if (value.length < 32) return null;
  return crypto.createHash('sha256').update(value).digest();
}

function keyFromEnvironment(env = process.env) {
  return deriveKey(env.APP_ENCRYPTION_KEY);
}

function encryptValue(value, key) {
  if (!key) {
    throw new SettingsCryptoError(
      'ENCRYPTION_KEY_MISSING',
      'APP_ENCRYPTION_KEY is missing or shorter than 32 characters.'
    );
  }
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString('base64')).join('.');
}

/** Validates the stored layout without needing a key. Returns the decoded parts. */
function parseStoredValue(stored) {
  const parts = String(stored ?? '').split('.');
  if (parts.length !== 3) {
    throw new SettingsCryptoError(
      'STORED_FORMAT_INVALID',
      'Stored setting is not in the expected iv.tag.ciphertext format.'
    );
  }
  const [iv, tag, encrypted] = parts.map(part => Buffer.from(part, 'base64'));
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new SettingsCryptoError(
      'STORED_FORMAT_INVALID',
      'Stored setting has an unexpected IV or authentication-tag length.'
    );
  }
  return { iv, tag, encrypted };
}

function decryptValue(stored, key) {
  if (!key) {
    throw new SettingsCryptoError(
      'ENCRYPTION_KEY_MISSING',
      'APP_ENCRYPTION_KEY is required to decrypt saved settings.'
    );
  }
  const { iv, tag, encrypted } = parseStoredValue(stored);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    // Node reports "Unsupported state or unable to authenticate data" here.
    // For GCM that means: wrong key, or the stored bytes were modified.
    throw new SettingsCryptoError(
      'DECRYPT_FAILED',
      'Could not decrypt a saved setting: APP_ENCRYPTION_KEY does not match the key it was saved with.'
    );
  }
}

module.exports = {
  IV_BYTES,
  TAG_BYTES,
  SettingsCryptoError,
  deriveKey,
  keyFromEnvironment,
  encryptValue,
  decryptValue,
  parseStoredValue
};
