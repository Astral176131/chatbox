import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Customer PII Encryption & HMAC Lookup (G4-5):
 * - Phone and email encrypted at rest using Node built-in AES-256-GCM (random 12-byte IV + 16-byte auth tag).
 * - HMAC-SHA256 index for exact phone lookup without decrypting every row.
 * - Masked phone formatting (`98xxxxxx21`) so raw phone numbers are never displayed unnecessarily.
 * - Key stored in `C:\chatbox-data\secrets\pii_keys.json` (outside OneDrive and outside repo).
 */

interface PiiKeySet {
  aesKey: Buffer;
  hmacKey: Buffer;
}

let cachedKeys: PiiKeySet | null = null;

function getKeys(): PiiKeySet {
  if (cachedKeys) return cachedKeys;

  const dataDir = process.env.CHATBOX_DATA_DIR || 'C:\\chatbox-data';
  const secretsDir = path.join(dataDir, 'secrets');
  fs.mkdirSync(secretsDir, { recursive: true });
  const keyPath = path.join(secretsDir, 'pii_keys.json');

  if (!fs.existsSync(keyPath)) {
    const generated = {
      aes256Hex: crypto.randomBytes(32).toString('hex'),
      hmacSha256Hex: crypto.randomBytes(32).toString('hex'),
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(keyPath, JSON.stringify(generated, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  const parsed = JSON.parse(fs.readFileSync(keyPath, 'utf8')) as {
    aes256Hex: string;
    hmacSha256Hex: string;
  };

  const aesKey = Buffer.from(parsed.aes256Hex, 'hex');
  const hmacKey = Buffer.from(parsed.hmacSha256Hex, 'hex');
  if (aesKey.length !== 32 || hmacKey.length !== 32) {
    throw new Error('Invalid PII key length in pii_keys.json (expected 32-byte AES-256 and HMAC keys)');
  }

  cachedKeys = { aesKey, hmacKey };
  return cachedKeys;
}

export function normalisePhoneE164(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return `+${digits}`;
}

export function maskPhone(e164Phone: string): string {
  const digits = e164Phone.replace(/\D/g, '');
  const local10 = digits.length >= 10 ? digits.slice(-10) : digits;
  if (local10.length < 4) return 'xxxxxxxxxx';
  return `${local10.slice(0, 2)}xxxxxx${local10.slice(-2)}`;
}

export function computePhoneHmac(rawOrE164Phone: string): string {
  const { hmacKey } = getKeys();
  const canonical = normalisePhoneE164(rawOrE164Phone);
  return crypto.createHmac('sha256', hmacKey).update(canonical, 'utf8').digest('hex');
}

export function encryptPiiField(plaintext: string): string {
  const { aesKey } = getKeys();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptPiiField(ciphertext: string): string {
  const { aesKey } = getKeys();
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Malformed PII ciphertext');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
