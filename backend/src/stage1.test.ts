import { describe, expect, it } from 'vitest';
import { passesLuhn, redactPaymentCards } from './security/card-redactor.js';
import { computePhoneHmac, decryptPiiField, encryptPiiField, maskPhone } from './security/pii-crypto.js';
import { extractDetailsFromQuery } from './intent/detail-extractor.js';

describe('Stage 1 Core Deterministic Security & Extraction Unit Tests', () => {
  it('detects and redacts Luhn-valid payment card PANs (including Devanagari digits) without touching 10-digit phones', () => {
    const visa = redactPaymentCards('Refund card 4532 0151 1283 0366 cvv 991 for guest 9810000123');
    expect(visa.cardDetected).toBe(true);
    expect(visa.redactedText).not.toContain('4532');
    expect(visa.redactedText).not.toContain('0366');
    expect(visa.redactedText).not.toContain('991');
    expect(visa.redactedText).toContain('9810000123');

    const devanagariCard = redactPaymentCards('कार्ड ४५३२ ०१५१ १२८३ ०३६६ से पेमेंट');
    expect(devanagariCard.cardDetected).toBe(true);
    expect(devanagariCard.redactedText).toContain('[REDACTED_PAYMENT_CARD]');

    expect(passesLuhn('4532015112830366')).toBe(true);
    expect(passesLuhn('9810000123')).toBe(false);
  });

  it('encrypts/decrypts customer PII with AES-256-GCM and masks phone numbers', () => {
    const cipher = encryptPiiField('+919810000123');
    expect(cipher).not.toContain('9810000123');
    expect(decryptPiiField(cipher)).toBe('+919810000123');
    expect(maskPhone('+919810000123')).toBe('98xxxxxx23');
    expect(computePhoneHmac('9810000123')).toBe(computePhoneHmac('+91 98100 00123'));
  });

  it('extracts English, Hindi and Hinglish dates and flags tense-neutral "kal" as ambiguous', () => {
    const en = extractDetailsFromQuery('What was revenue yesterday vs last Saturday?', '2026-12-15');
    expect(en.dateRange?.startDate).toBe('2026-12-14');
    expect(en.compareDateRange?.startDate).toBe('2026-12-12');

    const hi = extractDetailsFromQuery('कल का कुल राजस्व पिछले शनिवार की तुलना में कितना था?', '2026-12-15');
    expect(hi.dateRange?.startDate).toBe('2026-12-14');
    expect(hi.compareDateRange?.startDate).toBe('2026-12-12');

    const ambigKal = extractDetailsFromQuery('kal Noida party bookings list', '2026-12-15');
    expect(ambigKal.kalAmbiguous).toBe(true);
  });
});
