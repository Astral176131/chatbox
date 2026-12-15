import * as chrono from 'chrono-node';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { normaliseText } from './hybrid-classifier.js';

/**
 * Deterministic Detail Extraction WITHOUT a Language Model (Step B5 & G3-3):
 * - English dates (`chrono-node`) + custom Hindi / Hinglish date lexicon
 *   (`aaj`, `kal` resolved by tense or flagged ambiguous, `parso`, `is hafte`,
 *   `pichhle hafte`, `is mahine`, `pichhle mahine`, `pichhle shanivar`, `agle 14 din`,
 *   explicit comparisons like `yesterday vs last Saturday`).
 * - Centre names (English & Devanagari + fuzzy candidates).
 * - Portal navigation pages, breakdown dimensions, booking types, phone numbers, and customer name hints.
 * - All business dates resolved in Asia/Kolkata (or centre timezone) relative to `referenceDateStr` (YYYY-MM-DD).
 */

export interface DateRangeSlot {
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  labelEn: string;
  labelHi: string;
}

export interface ExtractedDetails {
  dateRange?: DateRangeSlot;
  compareDateRange?: DateRangeSlot;
  kalAmbiguous?: boolean; // True when "kal" / "कल" is used without past/future tense cues
  centreHint?: string;    // Raw or canonical centre code/name found in text
  allCentresRequested?: boolean;
  phoneE164?: string;
  customerNameHint?: string;
  portalPage?: string;
  breakdownBy?: 'centre' | 'category' | 'channel' | 'payment_mode';
  bookingType?: 'PARTY' | 'GROUP_EVENT' | 'SLOT_BOOKING';
  limit?: number;
}

function parseIsoDateUTC(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

function formatIsoDateUTC(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(ymd: string, delta: number): string {
  const dt = parseIsoDateUTC(ymd);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return formatIsoDateUTC(dt);
}

function startOfWeekMonday(ymd: string): string {
  const dt = parseIsoDateUTC(ymd);
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);
  return formatIsoDateUTC(dt);
}

function startOfMonth(ymd: string): string {
  const [y, m] = ymd.split('-');
  return `${y}-${m}-01`;
}

function endOfMonth(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m, 0, 12, 0, 0));
  return formatIsoDateUTC(dt);
}

function previousMonthRange(ymd: string): { start: string; end: string } {
  const [y, m] = ymd.split('-').map(Number);
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const start = `${prevY}-${String(prevM).padStart(2, '0')}-01`;
  return { start, end: endOfMonth(start) };
}

const WEEKDAY_MAP: Array<{ tokens: string[]; dow: number; en: string; hi: string }> = [
  { tokens: ['sunday', 'ravivar', 'itvaar', 'रविवार', 'इतवार'], dow: 0, en: 'Sunday', hi: 'रविवार' },
  { tokens: ['monday', 'somvar', 'सोमवार'], dow: 1, en: 'Monday', hi: 'सोमवार' },
  { tokens: ['tuesday', 'mangalvar', 'मंगलवार'], dow: 2, en: 'Tuesday', hi: 'मंगलवार' },
  { tokens: ['wednesday', 'budhvar', 'बुधवार'], dow: 3, en: 'Wednesday', hi: 'बुधवार' },
  { tokens: ['thursday', 'guruvar', 'brihaspativar', 'गुरुवार', 'बृहस्पतिवार'], dow: 4, en: 'Thursday', hi: 'गुरुवार' },
  { tokens: ['friday', 'shukravar', 'शुक्रवार'], dow: 5, en: 'Friday', hi: 'शुक्रवार' },
  { tokens: ['saturday', 'shanivar', 'शनिवार'], dow: 6, en: 'Saturday', hi: 'शनिवार' },
];

/**
 * Resolves weekday mentions like "last Saturday" / "pichhle shanivar" / "this Saturday" / "Saturday".
 */
function resolveWeekday(refYmd: string, targetDow: number, modifier: 'last' | 'this_or_upcoming' | 'recent_past'): string {
  const ref = parseIsoDateUTC(refYmd);
  const curDow = ref.getUTCDay();

  if (modifier === 'last') {
    // Strictly in the prior 1..7 days (or 7..13 if "last <weekday>" when today is after it; standard business usage:
    // if ref is Tuesday Dec 15, "last Saturday" = Saturday Dec 12)
    let diff = curDow - targetDow;
    if (diff <= 0) diff += 7;
    return addDays(refYmd, -diff);
  }

  if (modifier === 'this_or_upcoming') {
    let diff = targetDow - curDow;
    if (diff < 0) diff += 7;
    return addDays(refYmd, diff);
  }

  // recent_past
  let diff = curDow - targetDow;
  if (diff < 0) diff += 7;
  return addDays(refYmd, -diff);
}

function detectTenseForKal(textLower: string): 'past' | 'future' | 'ambiguous' {
  const pastCues =
    /\b(tha|thi|the|hua|hui|hue|raha|rahi|aaya|aayi|aaye|bika|biki|bike|kiya|kiye|gaya|gaye|revenue|sale|sales|collection|kamai|variance|admitted)\b|(?:था|थी|थे|हुआ|हुई|हुए|रहा|रही|आया|आई|बिका|बिकी|किया|गए|कमाई|राजस्व|बिक्री)/iu;
  const futureCues =
    /\b(hoga|hogi|honge|aane|aayenge|scheduled|upcoming|booked|open|rahega|rahengi)\b|(?:होगा|होगी|होंगे|आने|आएंगे|रहेगा|बुक\s+हैं)/iu;

  const hasPast = pastCues.test(textLower);
  const hasFuture = futureCues.test(textLower);
  if (hasFuture && !hasPast) return 'future';
  if (hasPast && !hasFuture) return 'past';
  return 'ambiguous';
}

function parseSinglePeriodPhrase(
  segment: string,
  refYmd: string,
  fullQueryContext: string
): { range?: DateRangeSlot; kalAmbiguous?: boolean } {
  const s = segment.toLowerCase().trim();

  // 1. Explicit YYYY-MM-DD
  const isoMatch = s.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    return {
      range: { startDate: isoMatch[1], endDate: isoMatch[1], labelEn: isoMatch[1], labelHi: isoMatch[1] },
    };
  }

  // 2. Today / Aaj / आज
  if (/(^|\s)(today|aaj|आज|abhi|right now)(?=$|\s|[?,!.'])/iu.test(s)) {
    return {
      range: { startDate: refYmd, endDate: refYmd, labelEn: `Today (${refYmd})`, labelHi: `आज (${refYmd})` },
    };
  }

  // 3. Yesterday (English unambiguous)
  if (/\byesterday\b/i.test(s)) {
    const d = addDays(refYmd, -1);
    return {
      range: { startDate: d, endDate: d, labelEn: `Yesterday (${d})`, labelHi: `कल (${d})` },
    };
  }

  // 4. Tomorrow (English unambiguous)
  if (/\btomorrow\b/i.test(s)) {
    const d = addDays(refYmd, 1);
    return {
      range: { startDate: d, endDate: d, labelEn: `Tomorrow (${d})`, labelHi: `आने वाला कल (${d})` },
    };
  }

  // 5. Hindi / Hinglish "parso" / "परसों" (day before yesterday or day after tomorrow)
  if (/(^|\s)(parso|parson|परसों)(?=$|\s|[?,!.])/iu.test(s)) {
    const tense = detectTenseForKal(fullQueryContext.toLowerCase());
    const delta = tense === 'future' ? 2 : -2;
    const d = addDays(refYmd, delta);
    return {
      range: {
        startDate: d,
        endDate: d,
        labelEn: delta < 0 ? `Day before yesterday (${d})` : `Day after tomorrow (${d})`,
        labelHi: `परसों (${d})`,
      },
    };
  }

  // 6. Hindi / Hinglish "kal" / "कल" (includes Hindi postposition compounds like "कल का", "कल की", "कल के")
  if (/(^|\s)(beete kal|pichhle kal|बीते कल)(?=$|\s|[?,!.])/iu.test(s)) {
    const d = addDays(refYmd, -1);
    return { range: { startDate: d, endDate: d, labelEn: `Yesterday (${d})`, labelHi: `बीता कल (${d})` } };
  }
  if (/(^|\s)(aane wale kal|agle kal|आने वाले कल)(?=$|\s|[?,!.])/iu.test(s)) {
    const d = addDays(refYmd, 1);
    return { range: { startDate: d, endDate: d, labelEn: `Tomorrow (${d})`, labelHi: `आने वाला कल (${d})` } };
  }
  if (/(^|\s)(kal|कल)(?=$|\s|[?,!.])/iu.test(s)) {
    const tense = detectTenseForKal(fullQueryContext.toLowerCase());
    if (tense === 'ambiguous') {
      return { kalAmbiguous: true };
    }
    const delta = tense === 'future' ? 1 : -1;
    const d = addDays(refYmd, delta);
    return {
      range: {
        startDate: d,
        endDate: d,
        labelEn: delta < 0 ? `Yesterday (${d})` : `Tomorrow (${d})`,
        labelHi: delta < 0 ? `बीता कल (${d})` : `आने वाला कल (${d})`,
      },
    };
  }

  // 7. Next N days / agle N din
  const nextDaysMatch = s.match(/(?:next|agle|अगले)\s+(\d{1,3})\s*(?:days?|din|दिनों|दिन)/iu);
  if (nextDaysMatch) {
    const n = Number(nextDaysMatch[1]);
    const end = addDays(refYmd, n);
    return {
      range: {
        startDate: refYmd,
        endDate: end,
        labelEn: `Next ${n} days (${refYmd} to ${end})`,
        labelHi: `अगले ${n} दिन (${refYmd} से ${end})`,
      },
    };
  }

  // 8. This week / is hafte / इस हफ्ते
  if (/(this week|is hafte|is week|इस हफ्ते|इस सप्ताह)/iu.test(s)) {
    const start = startOfWeekMonday(refYmd);
    return {
      range: {
        startDate: start,
        endDate: refYmd,
        labelEn: `This week (${start} to ${refYmd})`,
        labelHi: `इस हफ्ते (${start} से ${refYmd})`,
      },
    };
  }

  // 9. Last week / pichhle hafte / पिछले हफ्ते
  if (/(last week|previous week|pichhle hafte|pichle hafte|पिछले हफ्ते|पिछले सप्ताह)/iu.test(s)) {
    const thisMon = startOfWeekMonday(refYmd);
    const prevMon = addDays(thisMon, -7);
    const prevSun = addDays(thisMon, -1);
    return {
      range: {
        startDate: prevMon,
        endDate: prevSun,
        labelEn: `Last week (${prevMon} to ${prevSun})`,
        labelHi: `पिछले हफ्ते (${prevMon} से ${prevSun})`,
      },
    };
  }

  // 10. Weekend / is weekend
  if (/(this weekend|is weekend|इस वीकेंड)/iu.test(s)) {
    const sat = resolveWeekday(refYmd, 6, 'this_or_upcoming');
    const sun = addDays(sat, 1);
    return {
      range: {
        startDate: sat,
        endDate: sun,
        labelEn: `This weekend (${sat} to ${sun})`,
        labelHi: `इस वीकेंड (${sat} से ${sun})`,
      },
    };
  }

  // 11. This month / is mahine / इस महीने
  if (/(this month|is mahine|is month|इस महीने)/iu.test(s)) {
    const start = startOfMonth(refYmd);
    return {
      range: {
        startDate: start,
        endDate: refYmd,
        labelEn: `This month (${start} to ${refYmd})`,
        labelHi: `इस महीने (${start} से ${refYmd})`,
      },
    };
  }

  // 12. Last month / previous month / pichhle mahine / पिछले महीने
  if (/(last month|previous month|pichhle mahine|pichle mahine|पिछले महीने)/iu.test(s)) {
    const prev = previousMonthRange(refYmd);
    return {
      range: {
        startDate: prev.start,
        endDate: prev.end,
        labelEn: `Last month (${prev.start} to ${prev.end})`,
        labelHi: `पिछले महीने (${prev.start} से ${prev.end})`,
      },
    };
  }

  // 13. Named weekdays (EN / HI / Hinglish)
  for (const wd of WEEKDAY_MAP) {
    for (const tok of wd.tokens) {
      const re = new RegExp(`(^|\\s)${tok}(?:'s)?(?=$|\\s|[?,!.])`, 'iu');
      if (re.test(s)) {
        const isLast = /(?:(^|\s)(?:last|previous|pichhle|pichle)(?=\s|$))|(?:पिछले|बीते)/iu.test(s);
        const isUpcoming = /(?:(^|\s)(?:this|next|upcoming|open|party|parties|bookings|schedule)(?=\s|$))|(?:आने|इस|अगले)/iu.test(s);
        const mod = isLast ? 'last' : isUpcoming ? 'this_or_upcoming' : 'recent_past';
        const d = resolveWeekday(refYmd, wd.dow, mod);
        return {
          range: {
            startDate: d,
            endDate: d,
            labelEn: `${isLast ? 'Last ' : ''}${wd.en} (${d})`,
            labelHi: `${isLast ? 'पिछले ' : ''}${wd.hi} (${d})`,
          },
        };
      }
    }
  }

  // 14. Fallback to chrono-node for natural English dates (e.g., "10 Dec 2026", "3 days ago")
  const refDate = parseIsoDateUTC(refYmd);
  const parsed = chrono.parse(segment, refDate);
  if (parsed.length > 0) {
    const first = parsed[0];
    const startDt = first.start.date();
    const endDt = first.end ? first.end.date() : startDt;
    const sYmd = formatIsoDateUTC(startDt);
    const eYmd = formatIsoDateUTC(endDt);
    return {
      range: {
        startDate: sYmd,
        endDate: eYmd,
        labelEn: sYmd === eYmd ? sYmd : `${sYmd} to ${eYmd}`,
        labelHi: sYmd === eYmd ? sYmd : `${sYmd} से ${eYmd}`,
      },
    };
  }

  return {};
}

const KNOWN_CENTRE_ALIASES: Array<{ code: string; aliases: string[] }> = [
  { code: 'NOIDA', aliases: ['noida', 'नोएडा'] },
  { code: 'GURUGRAM', aliases: ['gurugram', 'gurgaon', 'गुरुग्राम', 'गुड़गांव'] },
  { code: 'DELHI', aliases: ['delhi', 'new delhi', 'दिल्ली', 'नई दिल्ली'] },
  { code: 'LUCKNOW', aliases: ['lucknow', 'लखनऊ'] },
];

export function extractDetailsFromQuery(rawQuery: string, referenceDateYmd: string): ExtractedDetails {
  const text = normaliseText(rawQuery);
  const lower = text.toLowerCase();
  const out: ExtractedDetails = {};

  // 1. Comparison split:
  // Supports both infix ("yesterday vs last Saturday") AND Hindi/Hinglish postpositional ("कल का राजस्व पिछले शनिवार की तुलना में कितना था?")
  const postPosHi = text.match(/^(.+?)\s+((?:पिछले|बीते|इस|अगले|आने\s+वाले|last|previous|this)\s+\S+)\s+(?:की\s+तुलना\s+में|के\s+मुकाबले|से\s+कंपेयर|के\s+मुक़ाबले)/iu);
  if (postPosHi) {
    const p1 = parseSinglePeriodPhrase(postPosHi[1], referenceDateYmd, text);
    const p2 = parseSinglePeriodPhrase(postPosHi[2], referenceDateYmd, text);
    if (p1.kalAmbiguous) out.kalAmbiguous = true;
    if (p1.range) out.dateRange = p1.range;
    if (p2.range) out.compareDateRange = p2.range;
  }

  const compSplit = !out.compareDateRange
    ? text.split(/(?:(?:\b(?:vs\.?|versus|compared\s+(?:to|with)|against|ke\s+mukable|se\s+compare)\b)|(?:की\s+तुलना\s+में|के\s+मुकाबले|से\s+तुलना))/iu)
    : [];
  if (compSplit.length >= 2) {
    const p1 = parseSinglePeriodPhrase(compSplit[0], referenceDateYmd, text);
    const p2 = parseSinglePeriodPhrase(compSplit[1], referenceDateYmd, text);
    if (p1.kalAmbiguous) out.kalAmbiguous = true;
    if (p1.range) out.dateRange = p1.range;
    if (p2.range) out.compareDateRange = p2.range;
  }

  if (!out.dateRange && !out.kalAmbiguous) {
    const single = parseSinglePeriodPhrase(text, referenceDateYmd, text);
    if (single.kalAmbiguous) out.kalAmbiguous = true;
    if (single.range) out.dateRange = single.range;
  }

  // 2. All-centres explicit mention
  if (/(all\s+centres|all\s+centers|across\s+centres|national|sabhi\s+centres|saare\s+centres|सभी\s+सेंटर्स|सारे\s+सेंटर)/iu.test(lower)) {
    out.allCentresRequested = true;
  }

  // 3. Centre mention (exact alias or "in <Word> centre" fuzzy candidate)
  for (const c of KNOWN_CENTRE_ALIASES) {
    for (const alias of c.aliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(^|\\s|[?,!.])${escaped}(?=$|\\s|[?,!.'s])`, 'iu').test(lower)) {
        out.centreHint = c.code;
        break;
      }
    }
    if (out.centreHint) break;
  }
  if (!out.centreHint && !out.allCentresRequested) {
    // Catch misspelled centre names next to "centre" or "in/for/at/only <Word>" for pg_trgm fuzzy lookup (e.g., "only Nodia", "Gurgoan centre")
    const stop = new Set(['this', 'last', 'that', 'today', 'yesterday', 'tomorrow', 'party', 'slot', 'cash', 'card', 'week', 'month', 'each', 'every', 'your', 'only', 'from']);
    let rawCand: string | undefined;
    for (const m of text.matchAll(/\b([A-Za-z]{4,18})\s+cent(?:re|er)\b/gi)) {
      if (!stop.has(m[1].toLowerCase())) {
        rawCand = m[1];
        break;
      }
    }
    if (!rawCand) {
      for (const m of text.matchAll(/\b(?:in|for|at|only)\s+([A-Za-z]{4,18})\b/gi)) {
        if (!stop.has(m[1].toLowerCase())) {
          rawCand = m[1];
          break;
        }
      }
    }
    if (rawCand) {
      out.centreHint = rawCand;
    }
  }

  // 4. Phone number extraction via libphonenumber-js (default country IN)
  const phoneCandMatch = text.match(/(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/);
  if (phoneCandMatch) {
    const parsedPhone = parsePhoneNumberFromString(phoneCandMatch[0], 'IN');
    if (parsedPhone && parsedPhone.isValid()) {
      out.phoneE164 = parsedPhone.number; // e.g. +919810000123
    }
  }

  // 5. Customer name hint for membership_lookup
  if (!out.phoneE164) {
    const custEn = text.match(/(?:customer|guest|member|for)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/);
    if (custEn) {
      const candidate = custEn[1].trim();
      if (!/^(Noida|Gurugram|Gurgaon|Delhi|Lucknow|Today|Yesterday|Saturday|Sunday)$/i.test(candidate)) {
        out.customerNameHint = candidate;
      }
    }
    const custHi = text.match(/(?:ग्राहक|कस्टमर|सदस्य)\s+([^\s,?.!]+(?:\s+[^\s,?.!]+)?)/u);
    if (custHi && !out.customerNameHint) {
      out.customerNameHint = custHi[1].trim();
    }
  }

  // 6. Portal page target for open_portal_page
  if (/(party|parties|पार्टी|पार्टियों)/iu.test(lower)) {
    out.portalPage = '/parties';
    out.bookingType = 'PARTY';
  } else if (/(user\s*admin|maker[- ]?checker|approvals?|यूजर\s*एडमिन|अप्रूवल)/iu.test(lower)) {
    out.portalPage = '/user-admin';
  } else if (/(inventory|stock|socks|इन्वेंटरी|स्टॉक)/iu.test(lower)) {
    out.portalPage = '/inventory';
  } else if (/(membership|members|मेंबरशिप|मेम्बरशिप)/iu.test(lower)) {
    out.portalPage = '/memberships';
  } else if (/(product|catalogue|sku|प्रोडक्ट|कैटलॉग)/iu.test(lower)) {
    out.portalPage = '/products';
  } else if (/(booking|bookings|बुकिंग)/iu.test(lower)) {
    out.portalPage = '/bookings';
  } else if (/(report|revenue|रिपोर्ट|राजस्व)/iu.test(lower)) {
    out.portalPage = '/reports';
  } else if (/(dashboard|home|डैशबोर्ड)/iu.test(lower)) {
    out.portalPage = '/';
  }

  // 7. Breakdown dimension
  if (/(payment\s*mode|upi|cash|card|tender|भुगतान)/iu.test(lower)) {
    out.breakdownBy = 'payment_mode';
  } else if (/(channel|counter|kiosk|cafe|portal|चैनल|कियोस्क)/iu.test(lower)) {
    out.breakdownBy = 'channel';
  } else if (/(category|food|arcade|activity|कैटेगरी|श्रेणी)/iu.test(lower)) {
    out.breakdownBy = 'category';
  } else if (/(centre|center|सेंटर)/iu.test(lower)) {
    out.breakdownBy = 'centre';
  }

  // 8. Top N limit
  const topMatch = lower.match(/\b(?:top|टॉप)\s+(\d{1,2})\b/iu);
  if (topMatch) {
    out.limit = Math.min(25, Math.max(1, Number(topMatch[1])));
  }

  return out;
}

/**
 * Computes an automatic default prior comparison period when none was explicitly typed (Step B7):
 * - Single day -> same weekday 7 days prior (e.g. Tuesday vs prior Tuesday)
 * - Multi-day span of length L -> immediately preceding L days
 */
export function computeDefaultPriorPeriod(range: DateRangeSlot): DateRangeSlot {
  const start = parseIsoDateUTC(range.startDate);
  const end = parseIsoDateUTC(range.endDate);
  const daysSpan = Math.round((end.getTime() - start.getTime()) / (86400 * 1000)) + 1;

  if (daysSpan === 1) {
    const prevSameDow = addDays(range.startDate, -7);
    return {
      startDate: prevSameDow,
      endDate: prevSameDow,
      labelEn: `Prior week same day (${prevSameDow})`,
      labelHi: `पिछले हफ्ते का वही दिन (${prevSameDow})`,
    };
  }

  const prevEnd = addDays(range.startDate, -1);
  const prevStart = addDays(prevEnd, -(daysSpan - 1));
  return {
    startDate: prevStart,
    endDate: prevEnd,
    labelEn: `Prior ${daysSpan}-day period (${prevStart} to ${prevEnd})`,
    labelHi: `पिछली ${daysSpan}-दिन की अवधि (${prevStart} से ${prevEnd})`,
  };
}
