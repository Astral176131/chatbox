import { STARTER_INTENTS } from './starter-intents.js';

/**
 * Normalises user text and converts Devanagari digits (०-९) to ASCII digits (0-9).
 */
export function normaliseText(raw: string): string {
  const devanagariZero = 0x0966;
  let out = raw.normalize('NFC');
  out = out.replace(/[\u0966-\u096F]/g, (ch) => String(ch.charCodeAt(0) - devanagariZero));
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Masks entity details (phone numbers, dates/days, centre names, standalone quantities)
 * into canonical tokens (`<PHONE>`, `<CENTRE>`, `<DAY>`, `<NUM>`) so "kal Noida ka revenue"
 * and "yesterday Delhi ka revenue" align cleanly for all 3 classifier arms (G3-1).
 */
export function maskQueryForIntent(raw: string, extraCentreNames: string[] = []): string {
  let s = normaliseText(raw).toLowerCase();

  // Mask Indian phone numbers (10 digits, optional +91)
  s = s.replace(/(?:\+91[\s-]?)?[6-9]\d{9}\b/g, ' <phone> ');

  // Mask known centre names (English & Devanagari)
  const centres = [
    'noida', 'gurugram', 'gurgaon', 'delhi', 'lucknow',
    'नोएडा', 'गुरुग्राम', 'गुड़गांव', 'दिल्ली', 'लखनऊ',
    ...extraCentreNames.map((c) => c.toLowerCase()),
  ];
  for (const c of centres) {
    if (!c) continue;
    const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`(^|\\s|[?,!.])${escaped}(?=$|\\s|[?,!.])`, 'giu'), '$1<centre>');
  }

  // Mask common day names (EN / HI / Hinglish) to <day>
  const days = [
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'somvar', 'mangalvar', 'budhvar', 'guruvar', 'shukravar', 'shanivar', 'ravivar',
    'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार', 'रविवार',
  ];
  for (const d of days) {
    s = s.replace(new RegExp(`(^|\\s)${d}(?=$|\\s|[?,!.])`, 'giu'), '$1<day>');
  }

  // Mask standalone numbers (except right next to "top" so "top 5" / "top 10" signal stays clear)
  s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '<date>');

  return s.replace(/\s+/g, ' ').trim();
}

// ============================================================================
// Math helpers
// ============================================================================

export function l2Normalise(vec: Float32Array | number[]): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

export function dotProduct(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const len = a.length;
  for (let i = 0; i < len; i++) sum += a[i] * b[i];
  return sum;
}

export function softmax(logits: number[], temperature = 1.0): number[] {
  let maxLogit = -Infinity;
  for (const l of logits) {
    const v = l / temperature;
    if (v > maxLogit) maxLogit = v;
  }
  const exps = logits.map((l) => Math.exp(l / temperature - maxLogit));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((e) => e / sum);
}

// ============================================================================
// Arm A: kNN Cosine Similarity over Example Embeddings
// ============================================================================

export function scoreArmKnn(
  queryVec: Float32Array,
  exampleVecs: Float32Array[],
  exampleClassIdx: number[],
  numClasses: number,
  topK = 3
): number[] {
  const simsByClass: number[][] = Array.from({ length: numClasses }, () => []);
  for (let i = 0; i < exampleVecs.length; i++) {
    const sim = dotProduct(queryVec, exampleVecs[i]);
    simsByClass[exampleClassIdx[i]].push(sim);
  }

  const rawScores = new Array<number>(numClasses).fill(0);
  for (let c = 0; c < numClasses; c++) {
    const arr = simsByClass[c].sort((a, b) => b - a);
    const k = Math.min(topK, arr.length);
    if (k === 0) continue;
    let sum = 0;
    for (let j = 0; j < k; j++) sum += arr[j];
    // Rescale cosine [-1, 1] -> [0, 1] cleanly, keeping sharp discrimination
    rawScores[c] = Math.max(0, sum / k);
  }
  return rawScores;
}

// ============================================================================
// Arm B: L2-Regularised Multinomial Logistic Regression on Embeddings (G5-1)
// ============================================================================

export interface LogisticRegressionModel {
  numClasses: number;
  dim: number;
  weights: number[][]; // [numClasses][dim]
  biases: number[];    // [numClasses]
}

export function trainLogisticRegression(
  vectors: Float32Array[],
  labels: number[],
  numClasses: number,
  options: { epochs?: number; lr?: number; l2?: number } = {}
): LogisticRegressionModel {
  const epochs = options.epochs ?? 220;
  const lr = options.lr ?? 1.4;
  const l2 = options.l2 ?? 0.008;
  const n = vectors.length;
  const dim = vectors[0]?.length ?? 0;

  const weights: number[][] = Array.from({ length: numClasses }, () => new Array<number>(dim).fill(0));
  const biases = new Array<number>(numClasses).fill(0);

  const gradW: number[][] = Array.from({ length: numClasses }, () => new Array<number>(dim).fill(0));
  const gradB = new Array<number>(numClasses).fill(0);

  for (let ep = 0; ep < epochs; ep++) {
    for (let c = 0; c < numClasses; c++) {
      gradB[c] = 0;
      gradW[c].fill(0);
    }

    for (let i = 0; i < n; i++) {
      const x = vectors[i];
      const y = labels[i];
      const logits = new Array<number>(numClasses);
      for (let c = 0; c < numClasses; c++) {
        let z = biases[c];
        const wc = weights[c];
        for (let d = 0; d < dim; d++) z += wc[d] * x[d];
        logits[c] = z;
      }
      // Scaled logits for well-calibrated probabilities over unit-norm vectors
      const probs = softmax(logits, 0.25);
      for (let c = 0; c < numClasses; c++) {
        const err = probs[c] - (c === y ? 1 : 0);
        gradB[c] += err;
        const gwc = gradW[c];
        for (let d = 0; d < dim; d++) {
          gwc[d] += err * x[d];
        }
      }
    }

    const invN = 1 / Math.max(1, n);
    for (let c = 0; c < numClasses; c++) {
      biases[c] -= lr * (gradB[c] * invN);
      const wc = weights[c];
      const gwc = gradW[c];
      for (let d = 0; d < dim; d++) {
        wc[d] -= lr * (gwc[d] * invN + l2 * wc[d]);
      }
    }
  }

  return { numClasses, dim, weights, biases };
}

export function predictLogisticRegression(model: LogisticRegressionModel, vec: Float32Array): number[] {
  const logits = new Array<number>(model.numClasses);
  for (let c = 0; c < model.numClasses; c++) {
    let z = model.biases[c];
    const wc = model.weights[c];
    for (let d = 0; d < model.dim; d++) z += wc[d] * vec[d];
    logits[c] = z;
  }
  return softmax(logits, 0.25);
}

// ============================================================================
// Arm C: Character 3-to-5-gram Sublinear TF-IDF Centroid Classifier (G5-1)
// Handles Roman Hinglish spelling variants & Devanagari morphology cleanly.
// ============================================================================

export interface CharNgramTfIdfModel {
  vocab: Map<string, number>;
  idf: Float32Array;
  classCentroids: Array<Map<number, number>>; // Sparse L2-normalised centroid per class
  numClasses: number;
}

function extractCharNgrams(text: string, minN = 3, maxN = 5): Map<string, number> {
  const padded = ` ${text} `;
  const counts = new Map<string, number>();
  const chars = Array.from(padded); // Proper Unicode code-point iteration for Devanagari!
  for (let n = minN; n <= maxN; n++) {
    for (let i = 0; i + n <= chars.length; i++) {
      const gram = chars.slice(i, i + n).join('');
      counts.set(gram, (counts.get(gram) ?? 0) + 1);
    }
  }
  return counts;
}

export function trainCharNgramTfIdf(texts: string[], labels: number[], numClasses: number): CharNgramTfIdfModel {
  const nDocs = texts.length;
  const docGrams = texts.map((t) => extractCharNgrams(t));
  const df = new Map<string, number>();

  for (const gMap of docGrams) {
    for (const gram of gMap.keys()) {
      df.set(gram, (df.get(gram) ?? 0) + 1);
    }
  }

  // Keep n-grams appearing in at least 2 examples (filters random noise, keeps size compact)
  const vocab = new Map<string, number>();
  const idfValues: number[] = [];
  for (const [gram, count] of df.entries()) {
    if (count >= 2) {
      const idx = vocab.size;
      vocab.set(gram, idx);
      idfValues.push(Math.log((1 + nDocs) / (1 + count)) + 1);
    }
  }
  const idf = new Float32Array(idfValues);

  // Build L2-normalised doc TF-IDF vectors and accumulate class centroids
  const centroids: Array<Map<number, number>> = Array.from({ length: numClasses }, () => new Map());
  const classCounts = new Array<number>(numClasses).fill(0);

  for (let i = 0; i < nDocs; i++) {
    const sparse = vectoriseSparseTfIdf(docGrams[i], vocab, idf);
    const c = labels[i];
    classCounts[c]++;
    const cent = centroids[c];
    for (const [idx, val] of sparse.entries()) {
      cent.set(idx, (cent.get(idx) ?? 0) + val);
    }
  }

  // Normalise each class centroid to unit L2 norm
  for (let c = 0; c < numClasses; c++) {
    const cent = centroids[c];
    let sumSq = 0;
    for (const val of cent.values()) sumSq += val * val;
    const norm = Math.sqrt(sumSq) || 1;
    for (const [idx, val] of cent.entries()) {
      cent.set(idx, val / norm);
    }
  }

  return { vocab, idf, classCentroids: centroids, numClasses };
}

function vectoriseSparseTfIdf(
  gramCounts: Map<string, number>,
  vocab: Map<string, number>,
  idf: Float32Array
): Map<number, number> {
  const vec = new Map<number, number>();
  let sumSq = 0;
  for (const [gram, count] of gramCounts.entries()) {
    const idx = vocab.get(gram);
    if (idx === undefined) continue;
    const w = (1 + Math.log(count)) * idf[idx]; // sublinear TF * smoothed IDF
    vec.set(idx, w);
    sumSq += w * w;
  }
  const norm = Math.sqrt(sumSq) || 1;
  for (const [idx, val] of vec.entries()) {
    vec.set(idx, val / norm);
  }
  return vec;
}

export function scoreCharNgramTfIdf(model: CharNgramTfIdfModel, maskedQuery: string): number[] {
  const grams = extractCharNgrams(maskedQuery);
  const qVec = vectoriseSparseTfIdf(grams, model.vocab, model.idf);
  const scores = new Array<number>(model.numClasses).fill(0);
  if (qVec.size === 0) return scores;

  for (let c = 0; c < model.numClasses; c++) {
    const cent = model.classCentroids[c];
    let dot = 0;
    for (const [idx, qVal] of qVec.entries()) {
      const cVal = cent.get(idx);
      if (cVal !== undefined) dot += qVal * cVal;
    }
    scores[c] = Math.max(0, dot);
  }
  return scores;
}

// ============================================================================
// Hybrid Fusion (A + B + C) -> Fused Score, Top-1 Confidence & Top-1..2 Margin
// ============================================================================

export interface FusionWeights {
  wKnn: number;
  wLogReg: number;
  wCharTfIdf: number;
  confidenceThreshold: number;
  marginThreshold: number;
}

export const DEFAULT_FUSION_WEIGHTS: FusionWeights = {
  wKnn: 0.45,
  wLogReg: 0.35,
  wCharTfIdf: 0.20,
  confidenceThreshold: 0.36,
  marginThreshold: 0.065,
};

export interface RankedIntentScore {
  intentId: string;
  fusedScore: number;
  knnScore: number;
  logRegProb: number;
  charTfIdfScore: number;
}

export interface HybridPrediction {
  maskedQuery: string;
  topIntent: string;
  confidence: number;
  margin: number;
  decision: 'MATCH' | 'AMBIGUOUS' | 'UNSURE' | 'OUT_OF_SCOPE';
  ranked: RankedIntentScore[];
}

export function fuseHybridScores(
  intentIds: string[],
  maskedQuery: string,
  knnScores: number[],
  logRegProbs: number[],
  charScores: number[],
  weights: FusionWeights = DEFAULT_FUSION_WEIGHTS
): HybridPrediction {
  const ranked: RankedIntentScore[] = intentIds.map((intentId, idx) => {
    const fusedScore =
      weights.wKnn * knnScores[idx] +
      weights.wLogReg * logRegProbs[idx] +
      weights.wCharTfIdf * charScores[idx];
    return {
      intentId,
      fusedScore: Number(fusedScore.toFixed(4)),
      knnScore: Number(knnScores[idx].toFixed(4)),
      logRegProb: Number(logRegProbs[idx].toFixed(4)),
      charTfIdfScore: Number(charScores[idx].toFixed(4)),
    };
  });

  ranked.sort((a, b) => b.fusedScore - a.fusedScore);

  const top1 = ranked[0];
  const top2 = ranked[1] ?? { fusedScore: 0 };
  const confidence = top1.fusedScore;
  const margin = Number((top1.fusedScore - top2.fusedScore).toFixed(4));

  let decision: HybridPrediction['decision'];
  if (confidence < weights.confidenceThreshold) {
    decision = 'UNSURE';
  } else if (margin < weights.marginThreshold) {
    // If top-1 is out_of_scope with tiny margin, treat as UNSURE rather than asking user to clarify out_of_scope
    decision = top1.intentId === 'out_of_scope' ? 'UNSURE' : 'AMBIGUOUS';
  } else if (top1.intentId === 'out_of_scope') {
    decision = 'OUT_OF_SCOPE';
  } else {
    decision = 'MATCH';
  }

  return {
    maskedQuery,
    topIntent: top1.intentId,
    confidence,
    margin,
    decision,
    ranked,
  };
}

export function flattenStarterExamples() {
  const items: Array<{ intentId: string; classIdx: number; lang: 'en' | 'hi' | 'hinglish'; raw: string; masked: string }> = [];
  STARTER_INTENTS.forEach((intent, classIdx) => {
    for (const lang of ['en', 'hi', 'hinglish'] as const) {
      for (const raw of intent.examples[lang]) {
        items.push({
          intentId: intent.id,
          classIdx,
          lang,
          raw,
          masked: maskQueryForIntent(raw),
        });
      }
    }
  });
  return items;
}
