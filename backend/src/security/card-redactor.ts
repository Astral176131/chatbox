/**
 * Payment-Card & Sensitive-Data Early Redaction (PROJECT_RULES.md Section 11 & G3-3)
 *
 * Rules:
 * - Never request, persist, expose, repeat or echo complete payment-card details.
 * - Detect and redact BEFORE logging, conversation persistence, intent scoring, prompts, or errors.
 * - Uses candidate digit grouping (13-19 digits allowing spaces/dashes) + Luhn checksum,
 *   while avoiding false positives on valid 10-digit Indian phone numbers.
 */

export interface RedactionResult {
  redactedText: string;
  cardDetected: boolean;
  detectedCount: number;
}

/**
 * Standard Luhn mod-10 validation for 13..19 digit sequences.
 */
export function passesLuhn(digitsOnly: string): boolean {
  if (digitsOnly.length < 13 || digitsOnly.length > 19) return false;
  if (!/^\d+$/.test(digitsOnly)) return false;
  // Reject trivial all-same-digit sequences like 0000000000000
  if (/^(\d)\1+$/.test(digitsOnly)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let digit = digitsOnly.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

// Matches 13 to 19 digits optionally separated by single spaces or hyphens, NOT preceded by letters/digits/hyphen and NOT followed by letters/digits/hyphen/colon (so ISO timestamps like `2026-12-15T10:30:00` are never misflagged!)
const CANDIDATE_CARD_REGEX = /(?<![A-Za-z0-9-])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9:-])/g;
// Also catch explicit CVV mentions adjacent to card context
const CVV_CONTEXT_REGEX = /\b(cvv|cvc|expiry|exp\s*date)\s*[:=-]?\s*\d{3,4}\b/gi;

export function redactPaymentCards(input: string): RedactionResult {
  if (!input) {
    return { redactedText: '', cardDetected: false, detectedCount: 0 };
  }

  // Normalise Devanagari digits first so Devanagari-typed card numbers cannot bypass Luhn detection!
  const devanagariNormalised = input.replace(/[\u0966-\u096F]/g, (ch) =>
    String(ch.charCodeAt(0) - 0x0966)
  );

  let detectedCount = 0;

  // Replace any 13-19 digit sequence that either passes Luhn OR starts with major IIN prefixes (4, 51-55, 34/37, 60/65 RuPay) with 15-16 digits
  let working = devanagariNormalised;
  const matches: Array<{ start: number; end: number }> = [];

  for (const m of working.matchAll(CANDIDATE_CARD_REGEX)) {
    const rawMatch = m[0];
    const digits = rawMatch.replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19) {
      const looksLikeMajorIin =
        (digits.length === 15 || digits.length === 16) &&
        /^(?:4\d|5[1-5]|2[2-7]|3[47]|60|65|81|82)/.test(digits);
      if (passesLuhn(digits) || looksLikeMajorIin) {
        matches.push({ start: m.index!, end: m.index! + rawMatch.length });
      }
    }
  }

  // Apply replacements from right to left on original string length indices (1-to-1 code units with devanagariNormalised)
  let out = input;
  for (let i = matches.length - 1; i >= 0; i--) {
    const { start, end } = matches[i];
    out = out.slice(0, start) + '[REDACTED_PAYMENT_CARD]' + out.slice(end);
    detectedCount++;
  }

  if (detectedCount > 0) {
    out = out.replace(CVV_CONTEXT_REGEX, '$1: [REDACTED_CVV]');
  }

  return {
    redactedText: out,
    cardDetected: detectedCount > 0,
    detectedCount,
  };
}
