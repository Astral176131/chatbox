import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  AssistantStructuredMessage,
  FollowUpOption,
  PortalContextPayload,
  SessionUser,
  UILanguage,
} from '@chatbox/shared';
import { BusinessDataAdapter } from '../adapters/data-adapter.js';
import { LocalOnnxEmbeddingProvider, SupportedEmbeddingModel } from '../ai/embedding-provider.js';
import { getAppPool } from '../db/pool.js';
import { extractDetailsFromQuery, ExtractedDetails } from './detail-extractor.js';
import {
  CharNgramTfIdfModel,
  DEFAULT_FUSION_WEIGHTS,
  flattenStarterExamples,
  fuseHybridScores,
  FusionWeights,
  HybridPrediction,
  LogisticRegressionModel,
  maskQueryForIntent,
  predictLogisticRegression,
  scoreArmKnn,
  scoreCharNgramTfIdf,
  trainCharNgramTfIdf,
  trainLogisticRegression,
} from './hybrid-classifier.js';
import { IntentDefinition, STARTER_INTENTS } from './starter-intents.js';
import { redactPaymentCards } from '../security/card-redactor.js';
import { executeTool, ToolName } from '../tools/tool-registry.js';

/**
 * End-to-End Deterministic Assistant Query Pipeline (Steps B4, B5, B6, B7, B8, B9):
 * 1. Early payment-card PAN detection & redaction BEFORE any logging, DB persistence, or embedding!
 * 2. Detail extraction (`chrono-node`, Hindi/Hinglish lexicon, phone numbers, `pg_trgm` fuzzy centre/customer names).
 * 3. Context carry-over for short detail-only follow-ups (e.g. "and last week?", "only Noida", or clicking an option chip).
 * 4. Hybrid Intent Recognition (Arms A + B + C over `Xenova/multilingual-e5-small`) with top-1 confidence AND top-1..2 margin checks:
 *    - Below confidence threshold -> honest "not sure" + permission-filtered clickable suggestions.
 *    - Margin below threshold -> clarifying question with top 2-3 candidate intents as clickable buttons.
 *    - `out_of_scope` -> honest "I can't answer that".
 * 5. Missing required detail (or ambiguous "kal" without tense cues) -> follow-up question with permission-filtered clickable options.
 * 6. Execute approved tool (`executeTool`) with strict RBAC + scope check + bilingual templated answer.
 * 7. Persist redacted user message, structured assistant reply, conversation `last_intent`/`last_slots`, and `request_logs` telemetry.
 */

export class AssistantEngine {
  private provider: LocalOnnxEmbeddingProvider;
  private adapter: BusinessDataAdapter;
  private asOfDate: string;
  private ready = false;

  private intentDefs: Map<string, IntentDefinition> = new Map();
  private intentIds: string[] = [];
  private exampleVecs: Float32Array[] = [];
  private exampleLabels: number[] = [];
  private logRegModel!: LogisticRegressionModel;
  private charTfIdfModel!: CharNgramTfIdfModel;
  private weights: FusionWeights;

  constructor(adapter: BusinessDataAdapter) {
    const modelId =
      (process.env.EMBEDDING_MODEL_ID as SupportedEmbeddingModel) || 'Xenova/multilingual-e5-small';
    this.provider = new LocalOnnxEmbeddingProvider(modelId);
    this.adapter = adapter;
    this.asOfDate = process.env.DEMO_AS_OF_DATE || '2026-12-15';

    // Calibrated thresholds on real multilingual-e5-small score distribution (held-out + smoke eval):
    // Gibberish/unknown peaks ~0.445 -> confidenceThreshold = 0.48
    // Genuine multi-intent ambiguity ("party bookings aur revenue screen") has margin ~0.0025, while crisp commands ("Open Saturday's party bookings") have margin >= 0.025 -> marginThreshold = 0.020
    this.weights = {
      ...DEFAULT_FUSION_WEIGHTS,
      confidenceThreshold: 0.48,
      marginThreshold: 0.02,
    };

    for (const def of STARTER_INTENTS) {
      this.intentDefs.set(def.id, def);
    }
    this.intentIds = STARTER_INTENTS.map((d) => d.id);
  }

  async init(): Promise<void> {
    if (this.ready) return;
    await this.provider.init();

    const examples = flattenStarterExamples();
    const numClasses = this.intentIds.length;
    this.exampleLabels = examples.map((e) => e.classIdx);
    const maskedTexts = examples.map((e) => e.masked);

    // Cache embedded starter example vectors on disk keyed by model + SHA-256 of starter examples (G3-1)
    const dataDir = process.env.CHATBOX_DATA_DIR || 'C:\\chatbox-data';
    const cacheDir = path.join(dataDir, 'models');
    fs.mkdirSync(cacheDir, { recursive: true });
    const examplesHash = crypto
      .createHash('sha256')
      .update(this.provider.modelId + '|' + JSON.stringify(maskedTexts))
      .digest('hex')
      .slice(0, 16);
    const cacheFile = path.join(cacheDir, `intent_vectors_${examplesHash}.json`);

    if (fs.existsSync(cacheFile)) {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as number[][];
      this.exampleVecs = parsed.map((arr) => Float32Array.from(arr));
    } else {
      this.exampleVecs = await this.provider.embedBatch(maskedTexts);
      fs.writeFileSync(
        cacheFile,
        JSON.stringify(this.exampleVecs.map((v) => Array.from(v))),
        'utf8'
      );
    }

    this.logRegModel = trainLogisticRegression(this.exampleVecs, this.exampleLabels, numClasses);
    this.charTfIdfModel = trainCharNgramTfIdf(maskedTexts, this.exampleLabels, numClasses);
    this.ready = true;
  }

  async classifyRaw(redactedQuery: string, extraCentreHints: string[] = []): Promise<HybridPrediction> {
    await this.init();
    const masked = maskQueryForIntent(redactedQuery, extraCentreHints);
    const qVec = await this.provider.embed(masked);
    const knn = scoreArmKnn(qVec, this.exampleVecs, this.exampleLabels, this.intentIds.length, 3);
    const lr = predictLogisticRegression(this.logRegModel, qVec);
    const ch = scoreCharNgramTfIdf(this.charTfIdfModel, masked);
    return fuseHybridScores(this.intentIds, masked, knn, lr, ch, this.weights);
  }

  private detectReplyLanguage(query: string, uiLanguage: UILanguage): UILanguage {
    // If query contains Devanagari script, answer in Hindi; otherwise honour UI toggle
    if (/[\u0900-\u097F]/.test(query)) return 'hi';
    return uiLanguage;
  }

  private isDetailOnlyFollowUp(query: string, details: ExtractedDetails): boolean {
    const words = query.trim().split(/\s+/);
    if (words.length > 6) return false;
    const hasDetail = Boolean(
      details.dateRange || details.centreHint || details.allCentresRequested || details.phoneE164 || details.breakdownBy
    );
    if (!hasDetail) return false;
    const followUpCues =
      /^(?:and|only|just|for|in|what about|how about|aur|sirf|keval|केवल|सिर्फ|और)\b/iu.test(query.trim()) ||
      words.length <= 3;
    return followUpCues;
  }

  async handleUserMessage(params: {
    user: SessionUser;
    rawMessage: string;
    conversationId?: string | null;
    explicitIntentOverride?: string | null;
    context: PortalContextPayload;
  }): Promise<AssistantStructuredMessage> {
    const t0 = performance.now();
    await this.init();
    const pool = getAppPool();

    // ------------------------------------------------------------------------
    // STEP 1: Immediate Payment-Card Redaction BEFORE logging, DB or embedding!
    // ------------------------------------------------------------------------
    const redaction = redactPaymentCards(params.rawMessage);
    const safeQuery = redaction.redactedText.trim();
    const lang = this.detectReplyLanguage(safeQuery, params.context.language);
    const datasetTag = await this.adapter.getDatasetTag();

    // Ensure or verify user-private conversation ownership (Step B2: cross-user isolation!)
    let convId = params.conversationId ?? null;
    let prevIntent: string | null = null;
    let prevSlots: ExtractedDetails = {};

    if (convId) {
      const convRes = await pool.query<{ user_id: string; last_intent: string | null; last_slots: any }>(
        'SELECT user_id, last_intent, last_slots FROM conversations WHERE id = $1',
        [convId]
      );
      if (!convRes.rowCount || convRes.rows[0].user_id !== params.user.id) {
        // Hard cross-user conversation isolation refusal!
        throw new Error('CONVERSATION_NOT_FOUND_OR_FORBIDDEN');
      }
      prevIntent = convRes.rows[0].last_intent;
      prevSlots = (convRes.rows[0].last_slots as ExtractedDetails) ?? {};
    } else {
      const title = safeQuery.slice(0, 80) || 'New Conversation';
      const ins = await pool.query<{ id: string }>(
        'INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id',
        [params.user.id, title]
      );
      convId = ins.rows[0].id;
    }

    // Persist ONLY the redacted user message!
    await pool.query(
      `INSERT INTO conversation_messages (conversation_id, sender, content_text)
       VALUES ($1, 'user', $2)`,
      [convId, safeQuery]
    );

    // If a payment card number was typed, immediately warn the user, refuse to echo or process PAN, and log safely!
    if (redaction.cardDetected) {
      const warnEn =
        '⚠️ **Security Warning (Payment-Card Protection):** A payment-card number was detected and immediately redacted. Never enter card numbers, CVVs, or expiry details into the assistant. No card digits were stored or logged.';
      const warnHi =
        '⚠️ **सुरक्षा चेतावनी:** आपके संदेश में भुगतान कार्ड नंबर पाया गया और तुरंत हटा दिया गया है। कृपया चैट में कभी भी कार्ड नंबर या CVV दर्ज न करें। कोई भी कार्ड नंबर सेव या लॉग नहीं किया गया है।';
      const text = lang === 'hi' ? warnHi : warnEn;

      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: true,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'card_redacted_warning',
        text,
        intent: undefined,
        confidence: undefined,
        margin: undefined,
        toolUsed: null,
      });
    }

    // ------------------------------------------------------------------------
    // STEP 2: Deterministic Detail Extraction + Fuzzy Centre Resolution
    // ------------------------------------------------------------------------
    const extracted = extractDetailsFromQuery(safeQuery, this.asOfDate);

    // Resolve fuzzy centre hint (e.g. "Nodia" -> "NOIDA") via pg_trgm
    const rawCentreHints: string[] = [];
    let resolvedCentreCode: string | undefined;
    if (extracted.centreHint) {
      rawCentreHints.push(extracted.centreHint);
      // Match across all active centres first so an unauthorised centre request (e.g. Cashier Noida asking for Gurugram)
      // resolves to GURUGRAM and triggers an explicit RBAC refusal rather than silently falling back to Noida!
      const matched = await this.adapter.fuzzyMatchCentre(extracted.centreHint);
      if (matched) {
        resolvedCentreCode = matched.code;
        extracted.centreHint = matched.code;
      } else {
        // Clear unresolvable stop-word hint so it isn't mistaken for an unauthorized centre code
        extracted.centreHint = undefined;
      }
    }

    // ------------------------------------------------------------------------
    // STEP 3: Context Carry-Over OR Hybrid Intent Classification
    // ------------------------------------------------------------------------
    let chosenIntentId: string;
    let confidence = 1.0;
    let margin = 1.0;
    let decision: HybridPrediction['decision'] = 'MATCH';
    let rankedCandidates: HybridPrediction['ranked'] = [];
    let mergedSlots: ExtractedDetails = { ...extracted };

    if (params.explicitIntentOverride && this.intentDefs.has(params.explicitIntentOverride)) {
      chosenIntentId = params.explicitIntentOverride;
      mergedSlots = { ...prevSlots, ...extracted };
    } else if (prevIntent && this.isDetailOnlyFollowUp(safeQuery, extracted)) {
      chosenIntentId = prevIntent;
      mergedSlots = {
        ...prevSlots,
        ...extracted,
        // If user says "only Noida", clear allCentresRequested from prior turn; if "all centres", clear centreHint
        allCentresRequested: extracted.allCentresRequested
          ? true
          : extracted.centreHint
            ? false
            : prevSlots.allCentresRequested,
        centreHint: extracted.allCentresRequested ? undefined : extracted.centreHint ?? prevSlots.centreHint,
      };
      resolvedCentreCode = mergedSlots.centreHint;
    } else {
      const pred = await this.classifyRaw(safeQuery, rawCentreHints);
      chosenIntentId = pred.topIntent;
      confidence = pred.confidence;
      margin = pred.margin;
      decision = pred.decision;
      rankedCandidates = pred.ranked;

      // If previous turn was waiting for a missing slot on `prevIntent` and current turn provides that slot with UNSURE/low score, carry over!
      if ((decision === 'UNSURE' || decision === 'AMBIGUOUS') && prevIntent && (extracted.dateRange || extracted.phoneE164 || extracted.centreHint)) {
        chosenIntentId = prevIntent;
        decision = 'MATCH';
        mergedSlots = { ...prevSlots, ...extracted };
        resolvedCentreCode = mergedSlots.centreHint;
      }
    }

    // Apply active centre from portal header ONLY if user did not specify a centre AND did not ask for all centres
    if (!resolvedCentreCode && !mergedSlots.allCentresRequested && params.context.activeCentreCode && params.context.activeCentreCode !== 'ALL') {
      resolvedCentreCode = params.context.activeCentreCode;
    }

    // ------------------------------------------------------------------------
    // STEP 4: Out-of-Scope, Below-Threshold ("Unsure"), and Ambiguous Margin Handling
    // ------------------------------------------------------------------------
    if (decision === 'OUT_OF_SCOPE') {
      const text =
        lang === 'hi'
          ? 'मैं इस प्रश्न का उत्तर नहीं दे सकता। मैं केवल अधिकृत सेंटर व्यापार डेटा, शिफ्ट, बुकिंग, पार्टी शेड्यूल, मेंबरशिप, इन्वेंटरी और एडमिन पोर्टल नेविगेशन में सहायता कर सकता हूँ।'
          : "I can't answer that. I can only answer authorised questions about centre revenue, shifts, bookings, party events, memberships, inventory, and admin portal navigation.";
      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'out_of_scope',
        text,
        intent: 'out_of_scope',
        confidence,
        margin,
        toolUsed: null,
      });
    }

    if (decision === 'UNSURE') {
      const suggestions = this.buildRoleSafeSuggestions(params.user, lang);
      const text =
        lang === 'hi'
          ? 'मुझे पक्का नहीं है कि आप कौन सी रिपोर्ट या जानकारी चाहते हैं। कृपया अपना प्रश्न थोड़ा स्पष्ट लिखें या नीचे दिए गए विकल्पों में से चुनें:'
          : "I'm not sure what you're asking for. Could you rephrase your request or pick one of the authorised options below?";
      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'unsure',
        text,
        intent: chosenIntentId,
        confidence,
        margin,
        toolUsed: null,
        options: suggestions,
      });
    }

    if (decision === 'AMBIGUOUS') {
      const topCandidates = rankedCandidates
        .filter((r) => r.intentId !== 'out_of_scope')
        .slice(0, 3);
      const clarifyOptions: FollowUpOption[] = topCandidates.map((cand) => {
        const def = this.intentDefs.get(cand.intentId)!;
        const lbl = lang === 'hi' ? def.labelHi : def.labelEn;
        const sampleEx = lang === 'hi' ? def.examples.hi[0] : def.examples.en[0];
        return {
          label: lbl,
          value: cand.intentId,
          queryText: sampleEx,
        };
      });

      const text =
        lang === 'hi'
          ? 'आपका प्रश्न एक से अधिक रिपोर्ट्स से मेल खाता है। कृपया स्पष्ट करें कि आप इनमें से क्या देखना चाहते हैं:'
          : 'Your request could match more than one report. Which of these did you mean?';

      // Save extracted slots on the conversation so clicking the clarifying option preserves their dates/centre!
      await pool.query('UPDATE conversations SET last_slots = $1::jsonb, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(mergedSlots),
        convId,
      ]);

      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'clarify_ambiguous',
        text,
        intent: chosenIntentId,
        confidence,
        margin,
        toolUsed: null,
        options: clarifyOptions,
      });
    }

    // ------------------------------------------------------------------------
    // STEP 5: Missing Required Detail & Ambiguous "kal" Follow-Up Checks
    // ------------------------------------------------------------------------
    const intentDef = this.intentDefs.get(chosenIntentId);
    if (!intentDef || !intentDef.toolName) {
      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'out_of_scope',
        text: "I can't answer that.",
        intent: chosenIntentId,
        confidence,
        margin,
        toolUsed: null,
      });
    }

    // Check ambiguous Hindi/Hinglish "kal" ("कल" = yesterday or tomorrow)
    if (mergedSlots.kalAmbiguous && !mergedSlots.dateRange) {
      await pool.query(
        'UPDATE conversations SET last_intent = $1, last_slots = $2::jsonb, updated_at = NOW() WHERE id = $3',
        [chosenIntentId, JSON.stringify({ ...mergedSlots, kalAmbiguous: false }), convId]
      );
      const opts: FollowUpOption[] = [
        {
          label: lang === 'hi' ? 'बीता कल (Yesterday)' : 'Yesterday (beeta kal)',
          value: 'yesterday',
          queryText: 'yesterday',
        },
        {
          label: lang === 'hi' ? 'आने वाला कल (Tomorrow)' : 'Tomorrow (aane wala kal)',
          value: 'tomorrow',
          queryText: 'tomorrow',
        },
      ];
      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'ask_missing_detail',
        text:
          lang === 'hi'
            ? '"कल" से आपका आशय **बीते हुए कल (Yesterday)** से है या **आने वाले कल (Tomorrow)** से?'
            : 'By **"kal"**, did you mean **Yesterday** or **Tomorrow**?',
        intent: chosenIntentId,
        confidence,
        margin,
        toolUsed: null,
        options: opts,
      });
    }

    // Check required `date_range` slot
    if (intentDef.requiredSlots.includes('date_range') && !mergedSlots.dateRange) {
      await pool.query(
        'UPDATE conversations SET last_intent = $1, last_slots = $2::jsonb, updated_at = NOW() WHERE id = $3',
        [chosenIntentId, JSON.stringify(mergedSlots), convId]
      );
      const dateOpts: FollowUpOption[] = [
        { label: lang === 'hi' ? 'आज (Today)' : 'Today', value: 'today', queryText: 'today' },
        { label: lang === 'hi' ? 'बीता कल (Yesterday)' : 'Yesterday', value: 'yesterday', queryText: 'yesterday' },
        { label: lang === 'hi' ? 'इस हफ्ते (This week)' : 'This week', value: 'this week', queryText: 'this week' },
        { label: lang === 'hi' ? 'पिछले महीने (Last month)' : 'Last month', value: 'last month', queryText: 'last month' },
      ];
      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'ask_missing_detail',
        text:
          lang === 'hi'
            ? `**${intentDef.labelHi}** के लिए कृपया समय-अवधि (तारीख) चुनें:`
            : `Which date or time period would you like for **${intentDef.labelEn}**?`,
        intent: chosenIntentId,
        confidence,
        margin,
        toolUsed: null,
        options: dateOpts,
      });
    }

    // Check required `phone_or_customer` slot for membership_lookup
    if (
      intentDef.requiredSlots.includes('phone_or_customer') &&
      !mergedSlots.phoneE164 &&
      !mergedSlots.customerNameHint
    ) {
      await pool.query(
        'UPDATE conversations SET last_intent = $1, last_slots = $2::jsonb, updated_at = NOW() WHERE id = $3',
        [chosenIntentId, JSON.stringify(mergedSlots), convId]
      );
      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'ask_missing_detail',
        text:
          lang === 'hi'
            ? 'मेंबरशिप जांचने के लिए कृपया ग्राहक का **10-अंकीय मोबाइल नंबर** या **नाम** बताएं (कभी भी भुगतान कार्ड नंबर दर्ज न करें)।'
            : 'Please provide the customer’s **10-digit phone number** or **full name** to look up their membership (never enter payment-card numbers).',
        intent: chosenIntentId,
        confidence,
        margin,
        toolUsed: null,
        options: [
          { label: 'Demo: 9810000123 (Aarav Sharma)', value: '9810000123', queryText: 'Check membership for 9810000123' },
          { label: 'Demo: Priya Verma', value: 'Priya Verma', queryText: 'Look up membership for customer Priya Verma' },
        ],
      });
    }

    // Check required `portal_page` slot for open_portal_page
    if (intentDef.requiredSlots.includes('portal_page') && !mergedSlots.portalPage) {
      await pool.query(
        'UPDATE conversations SET last_intent = $1, last_slots = $2::jsonb, updated_at = NOW() WHERE id = $3',
        [chosenIntentId, JSON.stringify(mergedSlots), convId]
      );
      const pageOpts: FollowUpOption[] = [
        { label: 'Parties', value: '/parties', queryText: 'Open party bookings page' },
        { label: 'Bookings', value: '/bookings', queryText: 'Open bookings page' },
        { label: 'Inventory', value: '/inventory', queryText: 'Open inventory page' },
        { label: 'Memberships', value: '/memberships', queryText: 'Open memberships page' },
      ];
      return this.finishAndPersist({
        pool,
        user: params.user,
        convId,
        safeQuery,
        cardRedacted: false,
        lang,
        datasetTag,
        t0,
        context: params.context,
        status: 'ask_missing_detail',
        text:
          lang === 'hi'
            ? 'आप कौन सा पोर्टल पेज खोलना चाहते हैं?'
            : 'Which portal screen would you like to open?',
        intent: chosenIntentId,
        confidence,
        margin,
        toolUsed: null,
        options: pageOpts,
      });
    }

    // ------------------------------------------------------------------------
    // STEP 6: Execute Approved Tool with Server-Side RBAC & Scope Check
    // ------------------------------------------------------------------------
    const toolName = intentDef.toolName as ToolName;
    const onlyLowStock = /(low|out\s+of\s+stock|restock|reorder|कम\s+स्टॉक|खत्म)/iu.test(safeQuery);

    const toolArgs: Record<string, unknown> = {
      dateRange: mergedSlots.dateRange,
      compareDateRange: mergedSlots.compareDateRange,
      centreCode: resolvedCentreCode,
      allCentresRequested: mergedSlots.allCentresRequested,
      breakdownBy: mergedSlots.breakdownBy ?? 'centre',
      limit: mergedSlots.limit ?? 5,
      portalPage: mergedSlots.portalPage,
      bookingType: mergedSlots.bookingType,
      asOfDate: this.asOfDate,
      phoneE164: mergedSlots.phoneE164,
      customerNameHint: mergedSlots.customerNameHint,
      onlyLowStock,
    };

    const toolOut = await executeTool(toolName, toolArgs, params.user, this.adapter, this.asOfDate);

    // Save last_intent & last_slots so follow-ups ("and last week?", "only Noida") work seamlessly!
    await pool.query(
      'UPDATE conversations SET last_intent = $1, last_slots = $2::jsonb, updated_at = NOW() WHERE id = $3',
      [
        chosenIntentId,
        JSON.stringify({
          ...mergedSlots,
          centreHint: resolvedCentreCode,
        }),
        convId,
      ]
    );

    const replyText = lang === 'hi' ? toolOut.textHi : toolOut.textEn;

    // Permission-filtered follow-up chips on successful answers
    const followUps: FollowUpOption[] = [];
    if (toolOut.allowed && chosenIntentId === 'revenue_summary') {
      followUps.push({ label: lang === 'hi' ? 'पिछले हफ्ते (Last week)' : 'And last week?', value: 'last week', queryText: 'and last week?' });
      if (params.user.scope.nationalScope) {
        followUps.push({ label: lang === 'hi' ? 'केवल नोएडा (Only Noida)' : 'Only Noida', value: 'NOIDA', queryText: 'only Noida' });
      }
    }

    return this.finishAndPersist({
      pool,
      user: params.user,
      convId,
      safeQuery,
      cardRedacted: false,
      lang,
      datasetTag,
      t0,
      context: params.context,
      status: toolOut.allowed ? 'answered' : 'permission_denied',
      text: replyText,
      intent: chosenIntentId,
      confidence,
      margin,
      toolUsed: toolName,
      table: toolOut.table,
      chart: toolOut.chart,
      deepLinks: toolOut.deepLinks,
      options: followUps.length > 0 ? followUps : undefined,
    });
  }

  private buildRoleSafeSuggestions(user: SessionUser, lang: UILanguage): FollowUpOption[] {
    const opts: FollowUpOption[] = [];
    if (user.permissions.includes('REPORT_REVENUE_CENTRE')) {
      opts.push({
        label: lang === 'hi' ? 'कल बनाम पिछले शनिवार का राजस्व' : 'Revenue yesterday vs last Saturday',
        value: 'revenue_summary',
        queryText: 'What was revenue yesterday vs last Saturday?',
      });
    }
    if (user.permissions.includes('REPORT_SHIFT_OWN')) {
      opts.push({
        label: lang === 'hi' ? 'आज की मेरी शिफ्ट समरी' : 'My shift summary today',
        value: 'shift_summary',
        queryText: 'Show my shift summary and till totals for today',
      });
    }
    if (user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE') || user.permissions.includes('REPORT_PARTY_EVENTS_ASSIGNED')) {
      opts.push({
        label: lang === 'hi' ? 'शनिवार की पार्टी बुकिंग' : "Saturday's party bookings",
        value: 'party_bookings',
        queryText: 'List all birthday party bookings for this Saturday',
      });
    }
    if (user.permissions.includes('REPORT_MEMBERSHIP_LOOKUP')) {
      opts.push({
        label: lang === 'hi' ? 'ग्राहक मेंबरशिप जांचें' : 'Lookup customer membership',
        value: 'membership_lookup',
        queryText: 'Check membership status for phone 9810000123',
      });
    }
    opts.push({
      label: lang === 'hi' ? 'मदद / उपलब्ध टूल्स' : 'What can I ask?',
      value: 'help_capabilities',
      queryText: 'What can you help me with?',
    });
    return opts.slice(0, 4);
  }

  private async finishAndPersist(args: {
    pool: any;
    user: SessionUser;
    convId: string;
    safeQuery: string;
    cardRedacted: boolean;
    lang: UILanguage;
    datasetTag: 'DEMO' | 'REAL';
    t0: number;
    context: PortalContextPayload;
    status: AssistantStructuredMessage['status'];
    text: string;
    intent?: string;
    confidence?: number;
    margin?: number;
    toolUsed: string | null;
    table?: AssistantStructuredMessage['table'];
    chart?: AssistantStructuredMessage['chart'];
    deepLinks?: AssistantStructuredMessage['deepLinks'];
    options?: AssistantStructuredMessage['options'];
  }): Promise<AssistantStructuredMessage> {
    const latencyMs = Math.max(1, Math.round(performance.now() - args.t0));

    const payloadWithoutId = {
      conversationId: args.convId,
      text: args.text,
      language: args.lang,
      intent: args.intent,
      confidence: args.confidence,
      margin: args.margin,
      toolUsed: args.toolUsed,
      status: args.status,
      table: args.table,
      chart: args.chart,
      deepLinks: args.deepLinks,
      options: args.options,
      datasetTag: args.datasetTag,
      latencyMs,
    };

    const msgIns = await args.pool.query(
      `INSERT INTO conversation_messages (conversation_id, sender, content_text, structured_payload)
       VALUES ($1, 'assistant', $2, $3::jsonb)
       RETURNING id`,
      [args.convId, args.text, JSON.stringify(payloadWithoutId)]
    );

    // Step B9: Log every request with intent, confidence, margin, tool and latency, with sensitive data redacted!
    await args.pool.query(
      `INSERT INTO request_logs (
         user_id, conversation_id, redacted_query, card_redacted,
         predicted_intent, confidence, margin, outcome_status, tool_called, latency_ms, portal_context
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
      [
        args.user.id,
        args.convId,
        args.safeQuery,
        args.cardRedacted,
        args.intent ?? null,
        args.confidence ?? null,
        args.margin ?? null,
        args.status,
        args.toolUsed,
        latencyMs,
        JSON.stringify(args.context),
      ]
    );

    return {
      messageId: msgIns.rows[0].id,
      ...payloadWithoutId,
    };
  }
}
