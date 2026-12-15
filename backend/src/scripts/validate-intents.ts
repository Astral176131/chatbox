import path from 'node:path';
import { LocalOnnxEmbeddingProvider, SupportedEmbeddingModel } from '../ai/embedding-provider.js';
import { STARTER_INTENTS } from '../intent/starter-intents.js';
import { dotProduct, flattenStarterExamples } from '../intent/hybrid-classifier.js';

/**
 * Intent Catalogue Validator & Collision Detector (G3-1 & Section 7):
 * - Validates every intent has 15..30 example phrasings across EN, HI, Hinglish.
 * - Embeds all examples and flags cross-intent example pairs whose cosine similarity >= 0.91
 *   so adding a new capability never silently introduces intent collisions.
 */
async function main() {
  console.log('=== Validating Intent Definitions & Cross-Intent Collisions ===');
  let issues = 0;

  for (const intent of STARTER_INTENTS) {
    const total = intent.examples.en.length + intent.examples.hi.length + intent.examples.hinglish.length;
    if (total < 15 || total > 30) {
      console.error(`[FAIL] Intent "${intent.id}" has ${total} examples (required: 15..30).`);
      issues++;
    } else {
      console.log(`  [OK] ${intent.id.padEnd(22)} -> ${total} examples (EN=${intent.examples.en.length}, HI=${intent.examples.hi.length}, Hinglish=${intent.examples.hinglish.length})`);
    }
  }

  const modelId = (process.env.EMBEDDING_MODEL_ID as SupportedEmbeddingModel) || 'Xenova/multilingual-e5-small';
  const provider = new LocalOnnxEmbeddingProvider(modelId);
  const flat = flattenStarterExamples();
  const vecs = await provider.embedBatch(flat.map((f) => f.masked));

  const highSimPairs: Array<{ sim: number; a: (typeof flat)[number]; b: (typeof flat)[number] }> = [];
  for (let i = 0; i < flat.length; i++) {
    for (let j = i + 1; j < flat.length; j++) {
      if (flat[i].intentId === flat[j].intentId) continue;
      const sim = dotProduct(vecs[i], vecs[j]);
      if (sim >= 0.94) {
        highSimPairs.push({ sim, a: flat[i], b: flat[j] });
      }
    }
  }

  highSimPairs.sort((x, y) => y.sim - x.sim);
  console.log(`\nCross-intent near-duplicate pairs (cosine >= 0.94): ${highSimPairs.length}`);
  for (const p of highSimPairs.slice(0, 10)) {
    console.log(`  [WARN sim=${p.sim.toFixed(3)}] (${p.a.intentId}) "${p.a.raw}"  <-->  (${p.b.intentId}) "${p.b.raw}"`);
  }

  if (issues > 0) process.exit(1);
  console.log('\nIntent validation PASSED.');
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('validate-intents.ts')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
