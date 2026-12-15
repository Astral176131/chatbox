import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import Fastify, { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { PortalContextPayload, ROLES, ROLE_LABELS, SessionUser } from '@chatbox/shared';
import { LocalPostgresDataAdapter } from './adapters/data-adapter.js';
import { authenticateAndCreateSession, destroySession, validateSession } from './auth/auth-service.js';
import {
  decideChangeRequest,
  initiateCreateUserRequest,
  initiateRevokeOrActivateUserRequest,
  initiateUpdateUserRoleScopeRequest,
  listUsersAndRequests,
} from './auth/maker-checker.js';
import { getAppPool } from './db/pool.js';
import { AssistantEngine } from './intent/assistant-engine.js';
import { redactPaymentCards } from './security/card-redactor.js';
import { resolveScopedCentres } from './tools/tool-registry.js';

const execFileAsync = promisify(execFile);

const SESSION_COOKIE_NAME = 'chatbox_sid';

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: SessionUser;
    csrfToken?: string;
  }
}

async function detectGpuStatus(): Promise<{ present: boolean; usedByApp: false; details?: string }> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader'],
      { timeout: 1500 }
    );
    const line = stdout.trim();
    if (line) {
      return {
        present: true,
        usedByApp: false, // App strictly runs ONNX Runtime on CPU per Step B1 & Section 4!
        details: line,
      };
    }
  } catch {
    // No NVIDIA GPU or nvidia-smi not present
  }
  return { present: false, usedByApp: false };
}

export async function buildServer(): Promise<{ app: FastifyInstance; engine: AssistantEngine }> {
  const app = Fastify({
    logger: false, // Custom redacting telemetry logger used so raw query bodies are NEVER logged unredacted!
    bodyLimit: 1024 * 1024,
  });

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: false,
  });
  await app.register(fastifyCookie);
  await app.register(fastifyRateLimit, {
    global: false,
  });

  const adapter = new LocalPostgresDataAdapter();
  const engine = new AssistantEngine(adapter);

  // Global error handler: redact any accidental card digits before sending or logging errors (Section 11)!
  app.setErrorHandler((error: any, _request, reply) => {
    const safeMsg = redactPaymentCards(String(error?.message || 'Internal server error')).redactedText;
    const status =
      safeMsg.includes('FORBIDDEN') || safeMsg.includes('Maker-Checker') || safeMsg.includes('IR-09')
        ? 403
        : safeMsg.includes('NOT_FOUND')
          ? 404
          : 400;
    reply.status(status).send({ error: safeMsg });
  });

  // Auth + CSRF preHandler helper
  async function requireAuth(req: FastifyRequest, reply: FastifyReply, checkCsrf = true): Promise<boolean> {
    const sid = req.cookies[SESSION_COOKIE_NAME];
    const sess = await validateSession(sid);
    if (!sess) {
      reply.status(401).send({ error: 'Authentication required or session expired.' });
      return false;
    }
    if (checkCsrf && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const headerToken = req.headers['x-csrf-token'];
      if (!headerToken || headerToken !== sess.csrfToken) {
        reply.status(403).send({ error: 'CSRF token missing or invalid.' });
        return false;
      }
    }
    req.authUser = sess.user;
    req.csrfToken = sess.csrfToken;
    return true;
  }

  // --------------------------------------------------------------------------
  // 1. Health & Resource Usage Check (Step B1: CPU, RAM, DB, and GPU only if present)
  // --------------------------------------------------------------------------
  app.get('/api/health', async () => {
    const pool = getAppPool();
    const dbStart = Date.now();
    await pool.query('SELECT 1');
    const dbPingMs = Date.now() - dbStart;

    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    const procMem = process.memoryUsage();
    const cpus = os.cpus();
    const gpu = await detectGpuStatus();
    const datasetTag = await adapter.getDatasetTag();

    const response: Record<string, unknown> = {
      status: 'ok',
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        executionMode: 'CPU_ONLY (no Docker, no Redis)',
        embeddingModel: process.env.EMBEDDING_MODEL_ID || 'Xenova/multilingual-e5-small',
      },
      database: {
        connected: true,
        pingMs: dbPingMs,
        datasetTag,
      },
      resources: {
        cpuModel: cpus[0]?.model?.trim(),
        logicalCores: cpus.length,
        processCpuUsageMicros: process.cpuUsage(),
        systemRamTotalMb: totalMemMb,
        systemRamFreeMb: freeMemMb,
        backendProcessRssMb: Math.round(procMem.rss / (1024 * 1024)),
        backendHeapUsedMb: Math.round(procMem.heapUsed / (1024 * 1024)),
        ...(gpu.present ? { gpu } : {}),
      },
    };
    return response;
  });

  // --------------------------------------------------------------------------
  // 2. Authentication & Session Routes (Step B2 & G2-4)
  // --------------------------------------------------------------------------
  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: 15,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const schema = z.object({
        username: z.string().min(1).max(64),
        password: z.string().min(1).max(128),
      });
      const body = schema.parse(req.body);
      const result = await authenticateAndCreateSession(
        body.username,
        body.password,
        req.ip || '127.0.0.1',
        String(req.headers['user-agent'] || '')
      );

      if (!result.ok) {
        const msg =
          result.reason === 'ACCOUNT_LOCKED'
            ? 'Account temporarily locked after repeated failed login attempts. Try again in 15 minutes.'
            : result.reason === 'ACCOUNT_INACTIVE'
              ? 'Account is inactive or revoked.'
              : 'Invalid username or password.';
        return reply.status(401).send({ error: msg });
      }

      reply.setCookie(SESSION_COOKIE_NAME, result.sessionId, {
        path: '/',
        httpOnly: true,
        sameSite: 'strict',
        secure: process.env.NODE_ENV === 'production',
        maxAge: Number(process.env.SESSION_MAX_HOURS || 12) * 3600,
      });

      return {
        user: result.user,
        csrfToken: result.csrfToken,
      };
    }
  );

  app.get('/api/auth/me', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const centres = await adapter.listCentres(
      req.authUser!.scope.nationalScope ? undefined : req.authUser!.scope.centreCodes
    );
    const datasetTag = await adapter.getDatasetTag();
    return {
      user: req.authUser,
      csrfToken: req.csrfToken,
      allowedCentres: centres,
      datasetTag,
      asOfDate: process.env.DEMO_AS_OF_DATE || '2026-12-15',
    };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;
    const sid = req.cookies[SESSION_COOKIE_NAME];
    await destroySession(sid, req.authUser!.id);
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  // --------------------------------------------------------------------------
  // 3. Conversations & Streaming SSE Chat Endpoint (Steps B2, B4..B9, G1-4)
  // --------------------------------------------------------------------------
  app.get('/api/conversations', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const pool = getAppPool();
    const res = await pool.query(
      `SELECT id, title, last_intent, created_at, updated_at
       FROM conversations
       WHERE user_id = $1
       ORDER BY updated_at DESC
       LIMIT 40`,
      [req.authUser!.id]
    );
    return { conversations: res.rows };
  });

  app.get('/api/conversations/:id', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const pool = getAppPool();

    // Strict server-side ownership enforcement: guessing another user's UUID returns 404!
    const conv = await pool.query('SELECT id, title, user_id, created_at FROM conversations WHERE id = $1', [id]);
    if (!conv.rowCount || conv.rows[0].user_id !== req.authUser!.id) {
      return reply.status(404).send({ error: 'Conversation not found.' });
    }

    const msgs = await pool.query(
      `SELECT id, sender, content_text, structured_payload, feedback, created_at
       FROM conversation_messages
       WHERE conversation_id = $1
       ORDER BY created_at ASC`,
      [id]
    );
    return {
      conversation: { id: conv.rows[0].id, title: conv.rows[0].title, created_at: conv.rows[0].created_at },
      messages: msgs.rows,
    };
  });

  // Thumbs up / down feedback on assistant message (Step B8)
  app.post('/api/messages/:id/feedback', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { feedback } = z.object({ feedback: z.union([z.literal(1), z.literal(-1)]) }).parse(req.body);
    const pool = getAppPool();

    const upd = await pool.query(
      `UPDATE conversation_messages cm
       SET feedback = $1
       FROM conversations c
       WHERE cm.id = $2 AND cm.conversation_id = c.id AND c.user_id = $3
       RETURNING cm.id`,
      [feedback, id, req.authUser!.id]
    );
    if (!upd.rowCount) return reply.status(404).send({ error: 'Message not found.' });
    return { ok: true };
  });

  // SSE Streaming Chat Endpoint (`POST /api/chat/stream` -> text/event-stream)
  app.post('/api/chat/stream', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;

    const schema = z.object({
      message: z.string().min(1).max(1500),
      conversationId: z.string().uuid().nullable().optional(),
      explicitIntentOverride: z.string().max(64).nullable().optional(),
      context: z.object({
        currentPage: z.string().default('/'),
        selectedRecordId: z.string().nullable().optional(),
        activeCentreCode: z.string().nullable().optional(),
        language: z.enum(['en', 'hi']).default('en'),
      }),
    });

    const body = schema.parse(req.body);

    let result;
    try {
      result = await engine.handleUserMessage({
        user: req.authUser!,
        rawMessage: body.message,
        conversationId: body.conversationId ?? null,
        explicitIntentOverride: body.explicitIntentOverride ?? null,
        context: body.context as PortalContextPayload,
      });
    } catch (err: any) {
      if (String(err?.message).includes('CONVERSATION_NOT_FOUND_OR_FORBIDDEN')) {
        return reply.status(404).send({ error: 'Conversation not found.' });
      }
      throw err;
    }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const sendEvent = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Stream text tokens smoothly over SSE, then emit final structured payload (table, chart, deepLinks, options)
    sendEvent('meta', {
      conversationId: result.conversationId,
      messageId: result.messageId,
      status: result.status,
      intent: result.intent,
      confidence: result.confidence,
      margin: result.margin,
    });

    const chunks = result.text.match(/.{1,18}(\s|$)|\S+/g) || [result.text];
    for (const chunk of chunks) {
      sendEvent('token', { delta: chunk });
      await new Promise((r) => setTimeout(r, 12));
    }

    sendEvent('complete', result);
    reply.raw.end();
  });

  // Non-streaming JSON convenience endpoint (used by automated evaluation harness & CLI checks)
  app.post('/api/chat', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;
    const schema = z.object({
      message: z.string().min(1).max(1500),
      conversationId: z.string().uuid().nullable().optional(),
      explicitIntentOverride: z.string().max(64).nullable().optional(),
      context: z.object({
        currentPage: z.string().default('/'),
        selectedRecordId: z.string().nullable().optional(),
        activeCentreCode: z.string().nullable().optional(),
        language: z.enum(['en', 'hi']).default('en'),
      }),
    });
    const body = schema.parse(req.body);
    try {
      return await engine.handleUserMessage({
        user: req.authUser!,
        rawMessage: body.message,
        conversationId: body.conversationId ?? null,
        explicitIntentOverride: body.explicitIntentOverride ?? null,
        context: body.context as PortalContextPayload,
      });
    } catch (err: any) {
      if (String(err?.message).includes('CONVERSATION_NOT_FOUND_OR_FORBIDDEN')) {
        return reply.status(404).send({ error: 'Conversation not found.' });
      }
      throw err;
    }
  });

  // --------------------------------------------------------------------------
  // 4. Mock Portal Read-Only Filtered Lists (G4-3: labelled Mock Portal, RBAC-enforced)
  // --------------------------------------------------------------------------
  app.get('/api/portal/dashboard', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const q = z.object({ centre: z.string().optional() }).parse(req.query);
    const user = req.authUser!;
    const asOf = process.env.DEMO_AS_OF_DATE || '2026-12-15';

    const scopeCheck = resolveScopedCentres(user, q.centre && q.centre !== 'ALL' ? q.centre : undefined, false);
    if (!scopeCheck.ok) return reply.status(403).send({ error: scopeCheck.reasonEn });

    const canRev = user.permissions.includes('REPORT_REVENUE_CENTRE');
    const rev = canRev
      ? await adapter.getRevenueMetrics({ centreCodes: scopeCheck.centreCodes, startDate: asOf, endDate: asOf })
      : null;
    const parties =
      user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE') || user.permissions.includes('REPORT_PARTY_EVENTS_ASSIGNED')
        ? await adapter.getPartyBookings({
            centreCodes: scopeCheck.centreCodes,
            startDate: asOf,
            endDate: asOf,
            coordinatorStaffCode:
              !user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE') ? user.scope.staffCode : null,
          })
        : [];
    const lowStock = user.permissions.includes('REPORT_INVENTORY_CENTRE')
      ? await adapter.getInventoryStatus({ centreCodes: scopeCheck.centreCodes, onlyLowStock: true })
      : [];

    return {
      asOfDate: asOf,
      scopeLabel: scopeCheck.scopeLabelEn,
      todayRevenue: rev,
      todayPartiesCount: parties.length,
      lowStockCount: lowStock.length,
    };
  });

  app.get('/api/portal/parties', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const user = req.authUser!;
    if (!user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE') && !user.permissions.includes('REPORT_PARTY_EVENTS_ASSIGNED')) {
      return reply.status(403).send({ error: 'Not authorised for Parties view.' });
    }
    const q = z.object({ centre: z.string().optional(), date: z.string().optional() }).parse(req.query);
    const asOf = process.env.DEMO_AS_OF_DATE || '2026-12-15';
    const targetDate = q.date || asOf;
    const scopeCheck = resolveScopedCentres(user, q.centre && q.centre !== 'ALL' ? q.centre : undefined, false);
    if (!scopeCheck.ok) return reply.status(403).send({ error: scopeCheck.reasonEn });

    const rows = await adapter.getPartyBookings({
      centreCodes: scopeCheck.centreCodes,
      startDate: targetDate,
      endDate: targetDate,
      coordinatorStaffCode: !user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE') ? user.scope.staffCode : null,
    });
    return { date: targetDate, scope: scopeCheck.scopeLabelEn, rows };
  });

  app.get('/api/portal/bookings', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const user = req.authUser!;
    if (!user.permissions.includes('REPORT_CENTRE_ORDERS') && !user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE')) {
      return reply.status(403).send({ error: 'Not authorised for Bookings view.' });
    }
    const q = z.object({ centre: z.string().optional(), date: z.string().optional() }).parse(req.query);
    const targetDate = q.date || process.env.DEMO_AS_OF_DATE || '2026-12-15';
    const scopeCheck = resolveScopedCentres(user, q.centre && q.centre !== 'ALL' ? q.centre : undefined, false);
    if (!scopeCheck.ok) return reply.status(403).send({ error: scopeCheck.reasonEn });

    const pool = getAppPool();
    const res = await pool.query(
      `SELECT booking_code, centre_code, booking_type, event_date::text AS event_date, slot_start,
              hall_name, package_name, guest_count, status, total_amount, deposit_paid
       FROM bookings
       WHERE centre_code = ANY($1::varchar[]) AND event_date = $2::date
       ORDER BY slot_start ASC, booking_code ASC LIMIT 60`,
      [scopeCheck.centreCodes, targetDate]
    );
    return { date: targetDate, scope: scopeCheck.scopeLabelEn, rows: res.rows };
  });

  app.get('/api/portal/inventory', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const user = req.authUser!;
    if (!user.permissions.includes('REPORT_INVENTORY_CENTRE')) {
      return reply.status(403).send({ error: 'Not authorised for Inventory view.' });
    }
    const q = z.object({ centre: z.string().optional(), lowOnly: z.string().optional() }).parse(req.query);
    const scopeCheck = resolveScopedCentres(user, q.centre && q.centre !== 'ALL' ? q.centre : undefined, false);
    if (!scopeCheck.ok) return reply.status(403).send({ error: scopeCheck.reasonEn });

    const rows = await adapter.getInventoryStatus({
      centreCodes: scopeCheck.centreCodes,
      onlyLowStock: q.lowOnly === 'true',
    });
    return { scope: scopeCheck.scopeLabelEn, rows };
  });

  app.get('/api/portal/memberships', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const user = req.authUser!;
    if (!user.permissions.includes('REPORT_MEMBERSHIPS_SUMMARY') && !user.permissions.includes('REPORT_MEMBERSHIP_LOOKUP')) {
      return reply.status(403).send({ error: 'Not authorised for Memberships view.' });
    }
    const q = z.object({ centre: z.string().optional() }).parse(req.query);
    const scopeCheck = resolveScopedCentres(user, q.centre && q.centre !== 'ALL' ? q.centre : undefined, false);
    if (!scopeCheck.ok) return reply.status(403).send({ error: scopeCheck.reasonEn });

    const pool = getAppPool();
    const res = await pool.query(
      `SELECT m.membership_code, c.full_name AS customer_name, c.phone_masked, m.centre_code,
              m.plan_name, m.tier_name, m.start_date::text AS start_date, m.end_date::text AS end_date,
              m.status, m.balance_visits
       FROM memberships m
       JOIN customers c ON c.customer_code = m.customer_code
       WHERE m.centre_code = ANY($1::varchar[])
       ORDER BY m.end_date ASC LIMIT 50`,
      [scopeCheck.centreCodes]
    );
    return { scope: scopeCheck.scopeLabelEn, rows: res.rows };
  });

  app.get('/api/portal/products', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const pool = getAppPool();
    const res = await pool.query(
      'SELECT sku, name, category, product_type, outlet_code, unit_price, active FROM products ORDER BY sku ASC LIMIT 120'
    );
    return { rows: res.rows };
  });

  app.get('/api/portal/customers', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const user = req.authUser!;
    if (!user.permissions.includes('REPORT_MEMBERSHIP_LOOKUP') && !user.permissions.includes('REPORT_REVENUE_CENTRE')) {
      return reply.status(403).send({ error: 'Not authorised for Customers view.' });
    }
    const q = z.object({ centre: z.string().optional(), search: z.string().optional() }).parse(req.query);
    const scopeCheck = resolveScopedCentres(user, q.centre && q.centre !== 'ALL' ? q.centre : undefined, false);
    if (!scopeCheck.ok) return reply.status(403).send({ error: scopeCheck.reasonEn });

    const pool = getAppPool();
    const res = await pool.query(
      `SELECT customer_code, full_name, phone_masked, home_centre_code, created_date::text AS created_date
       FROM customers
       WHERE home_centre_code = ANY($1::varchar[])
         AND ($2::varchar IS NULL OR full_name ILIKE ('%' || $2 || '%'))
       ORDER BY customer_code ASC LIMIT 50`,
      [scopeCheck.centreCodes, q.search?.trim() || null]
    );
    return { scope: scopeCheck.scopeLabelEn, rows: res.rows };
  });

  app.get('/api/portal/reports', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const user = req.authUser!;
    if (!user.permissions.includes('REPORT_REVENUE_CENTRE')) {
      return reply.status(403).send({ error: 'Not authorised for Revenue Reports view.' });
    }
    const asOf = process.env.DEMO_AS_OF_DATE || '2026-12-15';
    const q = z
      .object({
        centre: z.string().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
      })
      .parse(req.query);
    const sDate = q.startDate || '2026-12-01';
    const eDate = q.endDate || asOf;
    const scopeCheck = resolveScopedCentres(user, q.centre && q.centre !== 'ALL' ? q.centre : undefined, false);
    if (!scopeCheck.ok) return reply.status(403).send({ error: scopeCheck.reasonEn });

    const [summary, byCentre, byMode] = await Promise.all([
      adapter.getRevenueMetrics({ centreCodes: scopeCheck.centreCodes, startDate: sDate, endDate: eDate }),
      adapter.getRevenueBreakdown({ centreCodes: scopeCheck.centreCodes, startDate: sDate, endDate: eDate, dimension: 'centre' }),
      adapter.getRevenueBreakdown({ centreCodes: scopeCheck.centreCodes, startDate: sDate, endDate: eDate, dimension: 'payment_mode' }),
    ]);
    return { startDate: sDate, endDate: eDate, scope: scopeCheck.scopeLabelEn, summary, byCentre, byMode };
  });

  // --------------------------------------------------------------------------
  // 5. ADM19 In-App User & Role Administration Maker-Checker Routes (G2-10)
  // --------------------------------------------------------------------------
  app.get('/api/admin/users', async (req, reply) => {
    const ok = await requireAuth(req, reply, false);
    if (!ok) return;
    const data = await listUsersAndRequests(req.authUser!);
    return {
      ...data,
      availableRoles: ROLES.map((code) => ({ code, label: ROLE_LABELS[code] })),
      availableCentres: await adapter.listCentres(),
    };
  });

  app.post('/api/admin/requests/create-user', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;
    const schema = z.object({
      username: z.string().min(3).max(64),
      displayName: z.string().min(2).max(120),
      initialPasswordPlain: z.string().min(8).max(128),
      roleCode: z.enum(ROLES),
      nationalScope: z.boolean().default(false),
      centreCodes: z.array(z.string()).default([]),
      outletCode: z.string().nullable().optional(),
      staffCode: z.string().nullable().optional(),
      reason: z.string().min(4).max(400),
    });
    const body = schema.parse(req.body);
    return initiateCreateUserRequest(req.authUser!, body, body.reason);
  });

  app.post('/api/admin/requests/update-user/:id', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const schema = z.object({
      roleCode: z.enum(ROLES),
      nationalScope: z.boolean().default(false),
      centreCodes: z.array(z.string()).default([]),
      outletCode: z.string().nullable().optional(),
      staffCode: z.string().nullable().optional(),
      reason: z.string().min(4).max(400),
    });
    const body = schema.parse(req.body);
    return initiateUpdateUserRoleScopeRequest(req.authUser!, id, body, body.reason);
  });

  app.post('/api/admin/requests/toggle-user/:id', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const schema = z.object({
      action: z.enum(['REVOKE_USER', 'ACTIVATE_USER']),
      reason: z.string().min(4).max(400),
    });
    const body = schema.parse(req.body);
    return initiateRevokeOrActivateUserRequest(req.authUser!, id, body.action, body.reason);
  });

  app.post('/api/admin/requests/:id/decide', async (req, reply) => {
    const ok = await requireAuth(req, reply, true);
    if (!ok) return;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const schema = z.object({
      decision: z.enum(['APPROVE', 'REJECT']),
      checkerNote: z.string().max(400).default(''),
    });
    const body = schema.parse(req.body);
    return decideChangeRequest(req.authUser!, id, body.decision, body.checkerNote);
  });

  return { app, engine };
}

async function start() {
  const port = Number(process.env.BACKEND_PORT || 3100);
  const host = process.env.BACKEND_HOST || '127.0.0.1';
  const { app, engine } = await buildServer();
  console.log('[backend] Initialising local CPU embedding & hybrid intent engine...');
  await engine.init();
  await app.listen({ port, host });
  console.log(`[backend] Listening on http://${host}:${port} (CPU-only, PostgreSQL 18 least-privilege role)`);
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('server.ts')) {
  start().catch((err) => {
    console.error('[backend] Fatal startup error:', err);
    process.exit(1);
  });
}
