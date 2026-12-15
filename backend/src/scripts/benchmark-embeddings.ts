import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { LocalOnnxEmbeddingProvider, SupportedEmbeddingModel } from '../ai/embedding-provider.js';
import { STARTER_INTENTS } from '../intent/starter-intents.js';
import {
  DEFAULT_FUSION_WEIGHTS,
  flattenStarterExamples,
  fuseHybridScores,
  maskQueryForIntent,
  predictLogisticRegression,
  scoreArmKnn,
  scoreCharNgramTfIdf,
  trainCharNgramTfIdf,
  trainLogisticRegression,
} from '../intent/hybrid-classifier.js';

/**
 * Held-out unseen evaluation phrasings (39 queries: 3 per intent across EN, Devanagari HI, and Roman Hinglish,
 * none of which appear verbatim in STARTER_INTENTS) to measure generalisation alongside 4-fold stratified CV.
 */
const HELD_OUT_PROBES: Array<{ expected: string; lang: 'en' | 'hi' | 'hinglish'; query: string }> = [
  { expected: 'revenue_summary', lang: 'en', query: 'What was total net revenue yesterday compared with last Saturday?' },
  { expected: 'revenue_summary', lang: 'hi', query: 'कल की कुल कमाई पिछले शनिवार से कितनी कम या ज्यादा थी?' },
  { expected: 'revenue_summary', lang: 'hinglish', query: 'kal ka net revenue aur collection Noida me kitna raha?' },

  { expected: 'revenue_breakdown', lang: 'en', query: 'Split this week revenue by UPI, cash and card payments' },
  { expected: 'revenue_breakdown', lang: 'hi', query: 'इस महीने सबसे ज्यादा बिक्री किस सेंटर ने की है?' },
  { expected: 'revenue_breakdown', lang: 'hinglish', query: 'payment mode wise aur channel wise sales split dikhao' },

  { expected: 'top_products', lang: 'en', query: 'Show top 5 highest revenue packages sold last week' },
  { expected: 'top_products', lang: 'hi', query: 'कल सबसे ज्यादा बिकने वाले आइटम्स की लिस्ट दिखाओ' },
  { expected: 'top_products', lang: 'hinglish', query: 'sabse jyada bikne wale top products kaunse hain Noida me?' },

  { expected: 'shift_summary', lang: 'en', query: 'How much cash should be in my till drawer for my shift today?' },
  { expected: 'shift_summary', lang: 'hi', query: 'मेरी आज की शिफ्ट के ऑर्डर और कैश वेरिएंस का हिसाब दिखाओ' },
  { expected: 'shift_summary', lang: 'hinglish', query: 'mere till aur aaj ki shift ka expected cash total batao' },

  { expected: 'bookings_summary', lang: 'en', query: 'Total confirmed vs cancelled booking counts for today' },
  { expected: 'bookings_summary', lang: 'hi', query: 'इस हफ्ते कुल कितनी बुकिंग आईं और कितनी रद्द हुईं?' },
  { expected: 'bookings_summary', lang: 'hinglish', query: 'Gurugram me aaj total bookings aur cancelled orders kitne hain?' },

  { expected: 'party_bookings', lang: 'en', query: 'Which birthday parties and halls are scheduled this Saturday?' },
  { expected: 'party_bookings', lang: 'hi', query: 'कल की बर्थडे पार्टी बुकिंग और मेहमानों की संख्या दिखाओ' },
  { expected: 'party_bookings', lang: 'hinglish', query: 'Saturday ko kaunse party halls booked hain aur deposit kitna aaya?' },

  { expected: 'open_portal_page', lang: 'en', query: "Open Saturday's party bookings screen" },
  { expected: 'open_portal_page', lang: 'hi', query: 'नोएडा की इन्वेंटरी स्क्रीन खोलो' },
  { expected: 'open_portal_page', lang: 'hinglish', query: 'bookings wala portal page open kardo aaj ke filter ke sath' },

  { expected: 'membership_summary', lang: 'en', query: 'Count of active memberships and plans expiring within 2 weeks' },
  { expected: 'membership_summary', lang: 'hi', query: 'अभी कितनी एक्टिव मेंबरशिप हैं और कितनी जल्द खत्म हो रही हैं?' },
  { expected: 'membership_summary', lang: 'hinglish', query: 'is month kitni memberships expire ho rahi hain aur active kitni hain?' },

  { expected: 'membership_lookup', lang: 'en', query: 'Does mobile number 9810000555 have an active membership?' },
  { expected: 'membership_lookup', lang: 'hi', query: 'फोन 9810000555 वाले ग्राहक की मेंबरशिप वैधता चेक करो' },
  { expected: 'membership_lookup', lang: 'hinglish', query: 'customer Kabir Singh ya 9810000555 ka membership balance check karo' },

  { expected: 'inventory_status', lang: 'en', query: 'Are grip socks or any items running low below reorder level?' },
  { expected: 'inventory_status', lang: 'hi', query: 'कम स्टॉक वाले आइटम और ग्रिप सॉक्स की इन्वेंटरी दिखाओ' },
  { expected: 'inventory_status', lang: 'hinglish', query: 'kaunse SKUs out of stock ya low inventory me chal rahe hain?' },

  { expected: 'activity_admissions', lang: 'en', query: 'Total trampoline arena admissions and waiver verified scans today' },
  { expected: 'activity_admissions', lang: 'hi', query: 'आज जंप जोन में कितने मेहमानों ने स्कैन करके प्रवेश लिया?' },
  { expected: 'activity_admissions', lang: 'hinglish', query: 'aaj activity zone me kitne jumpers admit hue slot wise?' },

  { expected: 'help_capabilities', lang: 'en', query: 'What questions and reports am I allowed to ask you?' },
  { expected: 'help_capabilities', lang: 'hi', query: 'आप मेरी क्या मदद कर सकते हैं और कौन से सवाल पूछूँ?' },
  { expected: 'help_capabilities', lang: 'hinglish', query: 'mujhe batao aap kya kya reports dikha sakte ho mere role me?' },

  { expected: 'out_of_scope', lang: 'en', query: 'Who is the prime minister and will it rain tonight?' },
  { expected: 'out_of_scope', lang: 'hi', query: 'आज आईपीएल मैच में किसने शतक लगाया?' },
  { expected: 'out_of_scope', lang: 'hinglish', query: 'ek badhiya Bollywood song lyrics likh ke dikhao' },
];

async function evaluateModel(modelId: SupportedEmbeddingModel) {
  console.log(`\n================================================================`);
  console.log(`Benchmarking Model: ${modelId}`);
  console.log(`CPU: ${os.cpus()[0]?.model} (${os.cpus().length} logical cores)`);
  console.log(`================================================================`);

  const provider = new LocalOnnxEmbeddingProvider(modelId);
  const tLoad0 = performance.now();
  await provider.init();
  const loadMs = Math.round(performance.now() - tLoad0);

  const examples = flattenStarterExamples();
  const intentIds = STARTER_INTENTS.map((i) => i.id);
  const numClasses = intentIds.length;

  const tEmbed0 = performance.now();
  const vectors = await provider.embedBatch(examples.map((e) => e.masked));
  const embedAllMs = Math.round(performance.now() - tEmbed0);

  // Measure single-query CPU latency over 20 queries
  const probeMaskeds = HELD_OUT_PROBES.map((p) => maskQueryForIntent(p.query));
  const latencies: number[] = [];
  const probeVectors: Float32Array[] = [];
  for (const qm of probeMaskeds) {
    const t0 = performance.now();
    const v = await provider.embed(qm);
    latencies.push(performance.now() - t0);
    probeVectors.push(v);
  }
  latencies.sort((a, b) => a - b);
  const medianLatencyMs = Number(latencies[Math.floor(latencies.length / 2)].toFixed(2));
  const p95LatencyMs = Number(latencies[Math.floor(latencies.length * 0.95)].toFixed(2));

  // 1. 4-Fold Stratified Cross-Validation on the 312 starter examples (2 samples per lang per intent per fold)
  const folds = 4;
  let cvCorrectKnn = 0;
  let cvCorrectHybrid = 0;
  const cvByLang = { en: { total: 0, ok: 0 }, hi: { total: 0, ok: 0 }, hinglish: { total: 0, ok: 0 } };

  for (let fold = 0; fold < folds; fold++) {
    const trainVecs: Float32Array[] = [];
    const trainLabels: number[] = [];
    const trainTexts: string[] = [];
    const valIndices: number[] = [];

    examples.forEach((ex, idx) => {
      if (idx % folds === fold) {
        valIndices.push(idx);
      } else {
        trainVecs.push(vectors[idx]);
        trainLabels.push(ex.classIdx);
        trainTexts.push(ex.masked);
      }
    });

    const logReg = trainLogisticRegression(trainVecs, trainLabels, numClasses);
    const charTfIdf = trainCharNgramTfIdf(trainTexts, trainLabels, numClasses);

    for (const idx of valIndices) {
      const ex = examples[idx];
      const qv = vectors[idx];
      const knn = scoreArmKnn(qv, trainVecs, trainLabels, numClasses, 3);
      const lrProbs = predictLogisticRegression(logReg, qv);
      const charScores = scoreCharNgramTfIdf(charTfIdf, ex.masked);

      const knnTopIdx = knn.indexOf(Math.max(...knn));
      if (intentIds[knnTopIdx] === ex.intentId) cvCorrectKnn++;

      const pred = fuseHybridScores(intentIds, ex.masked, knn, lrProbs, charScores, DEFAULT_FUSION_WEIGHTS);
      cvByLang[ex.lang].total++;
      if (pred.topIntent === ex.intentId) {
        cvCorrectHybrid++;
        cvByLang[ex.lang].ok++;
      }
    }
  }

  // 2. Train on full 312 starter examples and evaluate on 39 unseen held-out probes
  const allLabels = examples.map((e) => e.classIdx);
  const allTexts = examples.map((e) => e.masked);
  const fullLogReg = trainLogisticRegression(vectors, allLabels, numClasses);
  const fullChar = trainCharNgramTfIdf(allTexts, allLabels, numClasses);

  let probeCorrect = 0;
  const probeByLang = { en: { total: 0, ok: 0 }, hi: { total: 0, ok: 0 }, hinglish: { total: 0, ok: 0 } };
  const confidences: number[] = [];
  const margins: number[] = [];

  for (let i = 0; i < HELD_OUT_PROBES.length; i++) {
    const p = HELD_OUT_PROBES[i];
    const qv = probeVectors[i];
    const qm = probeMaskeds[i];
    const knn = scoreArmKnn(qv, vectors, allLabels, numClasses, 3);
    const lrProbs = predictLogisticRegression(fullLogReg, qv);
    const charScores = scoreCharNgramTfIdf(fullChar, qm);
    const pred = fuseHybridScores(intentIds, qm, knn, lrProbs, charScores, DEFAULT_FUSION_WEIGHTS);

    confidences.push(pred.confidence);
    margins.push(pred.margin);
    probeByLang[p.lang].total++;
    if (pred.topIntent === p.expected) {
      probeCorrect++;
      probeByLang[p.lang].ok++;
    } else {
      console.log(`  [MISS] (${p.lang}) "${p.query}" -> predicted=${pred.topIntent} (expected=${p.expected}, conf=${pred.confidence}, margin=${pred.margin})`);
    }
  }

  const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

  const summary = {
    modelId,
    loadMs,
    embed312ExamplesMs: embedAllMs,
    medianQueryEmbedMs: medianLatencyMs,
    p95QueryEmbedMs: p95LatencyMs,
    processRssMb: rssMb,
    cv4Fold_kNNOnlyAcc: `${((cvCorrectKnn / examples.length) * 100).toFixed(1)}% (${cvCorrectKnn}/${examples.length})`,
    cv4Fold_HybridAcc: `${((cvCorrectHybrid / examples.length) * 100).toFixed(1)}% (${cvCorrectHybrid}/${examples.length})`,
    cv4Fold_ByLang: {
      en: `${((cvByLang.en.ok / cvByLang.en.total) * 100).toFixed(1)}% (${cvByLang.en.ok}/${cvByLang.en.total})`,
      hi: `${((cvByLang.hi.ok / cvByLang.hi.total) * 100).toFixed(1)}% (${cvByLang.hi.ok}/${cvByLang.hi.total})`,
      hinglish: `${((cvByLang.hinglish.ok / cvByLang.hinglish.total) * 100).toFixed(1)}% (${cvByLang.hinglish.ok}/${cvByLang.hinglish.total})`,
    },
    heldOut39_HybridAcc: `${((probeCorrect / HELD_OUT_PROBES.length) * 100).toFixed(1)}% (${probeCorrect}/${HELD_OUT_PROBES.length})`,
    heldOut39_ByLang: {
      en: `${((probeByLang.en.ok / probeByLang.en.total) * 100).toFixed(1)}%`,
      hi: `${((probeByLang.hi.ok / probeByLang.hi.total) * 100).toFixed(1)}%`,
      hinglish: `${((probeByLang.hinglish.ok / probeByLang.hinglish.total) * 100).toFixed(1)}%`,
    },
    meanConfidence: Number((confidences.reduce((a, b) => a + b, 0) / confidences.length).toFixed(4)),
    meanMargin: Number((margins.reduce((a, b) => a + b, 0) / margins.length).toFixed(4)),
  };

  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

async function main() {
  const rMiniLm = await evaluateModel('Xenova/paraphrase-multilingual-MiniLM-L12-v2');
  const rE5 = await evaluateModel('Xenova/multilingual-e5-small');
  console.log('\n=== COMPARISON COMPLETE ===');
  console.log(JSON.stringify({ miniLM: rMiniLm, e5Small: rE5 }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
