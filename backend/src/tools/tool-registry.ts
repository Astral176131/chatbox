import { z } from 'zod';
import {
  ChartPayload,
  DeepLinkPayload,
  PermissionCode,
  SessionUser,
  TablePayload,
  UILanguage,
} from '@chatbox/shared';
import { BusinessDataAdapter } from '../adapters/data-adapter.js';
import { writeAuditLog } from '../auth/auth-service.js';
import { computeDefaultPriorPeriod, DateRangeSlot } from '../intent/detail-extractor.js';

/**
 * Approved Stage 1 Read-Only Tools + Bilingual Answer Templates (Steps B6 & B7, G2-8, G2-9, G2-12, G4-2):
 * - Every tool validates its input with a strict Zod schema.
 * - Every tool enforces server-side RBAC + centre/national/shift/outlet/Event scope BEFORE touching `BusinessDataAdapter`.
 * - If a Cashier (`FRONT_OFFICE_CASHIER`) or other non-national/non-revenue role asks for centre-wide or all-centre revenue
 *   (no matter how it is phrased!), it is refused deterministically and audit-logged.
 * - Every single figure comes 100% from `BusinessDataAdapter` results + deterministic TypeScript arithmetic (NEVER an LLM).
 * - Bilingual templates in English (`en`) and Hindi (`hi`).
 */

function fmtINR(amount: number): string {
  return '₹' + amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPctChange(curr: number, prev: number): string {
  if (prev === 0) return curr === 0 ? '0.0%' : 'N/A (prior ₹0.00)';
  const pct = ((curr - prev) / prev) * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

export interface ToolExecutionOutput {
  allowed: boolean;
  denialReasonEn?: string;
  denialReasonHi?: string;
  textEn: string;
  textHi: string;
  table?: TablePayload;
  chart?: ChartPayload;
  deepLinks?: DeepLinkPayload[];
}

const ALL_KNOWN_CENTRES = ['NOIDA', 'GURUGRAM', 'DELHI', 'LUCKNOW'];

/**
 * Resolves which centre codes a user is permitted to query for a request.
 * Enforces G2-8, G2-9 and G2-12 strictly on the server.
 */
export function resolveScopedCentres(
  user: SessionUser,
  requestedCentreCode: string | undefined,
  allCentresRequested: boolean
): { ok: true; centreCodes: string[]; scopeLabelEn: string; scopeLabelHi: string } | { ok: false; reasonEn: string; reasonHi: string } {
  if (allCentresRequested && !user.scope.nationalScope) {
    return {
      ok: false,
      reasonEn: `Access refused: Your role (${user.roleLabel}) does not hold National / all-centre scope. You are restricted to your assigned centre(s): ${user.scope.centreCodes.join(', ') || 'none'}.`,
      reasonHi: `अनुमति अस्वीकृत: आपकी भूमिका (${user.roleLabel}) को राष्ट्रीय / सभी सेंटर्स का एक्सेस नहीं है। आप केवल अपने निर्धारित सेंटर (${user.scope.centreCodes.join(', ') || 'कोई नहीं'}) का डेटा देख सकते हैं।`,
    };
  }

  if (requestedCentreCode) {
    const code = requestedCentreCode.toUpperCase();
    if (!user.scope.nationalScope && !user.scope.centreCodes.includes(code)) {
      return {
        ok: false,
        reasonEn: `Access refused: Your role (${user.roleLabel}) is not authorised for centre ${code}. Assigned centre(s): ${user.scope.centreCodes.join(', ') || 'none'}.`,
        reasonHi: `अनुमति अस्वीकृत: आपकी भूमिका (${user.roleLabel}) को ${code} सेंटर के डेटा की अनुमति नहीं है।`,
      };
    }
    return { ok: true, centreCodes: [code], scopeLabelEn: code, scopeLabelHi: code };
  }

  // No specific centre requested:
  if (user.scope.nationalScope) {
    return {
      ok: true,
      centreCodes: ALL_KNOWN_CENTRES,
      scopeLabelEn: 'All Centres (National)',
      scopeLabelHi: 'सभी सेंटर्स (राष्ट्रीय)',
    };
  }

  if (user.scope.centreCodes.length === 0) {
    return {
      ok: false,
      reasonEn: `Access refused: No centre scope is assigned to your account (${user.username}).`,
      reasonHi: `अनुमति अस्वीकृत: आपके खाते (${user.username}) को कोई सेंटर असाइन नहीं किया गया है।`,
    };
  }

  return {
    ok: true,
    centreCodes: user.scope.centreCodes,
    scopeLabelEn: user.scope.centreCodes.join(', '),
    scopeLabelHi: user.scope.centreCodes.join(', '),
  };
}

function assertPermission(
  user: SessionUser,
  requiredPerm: PermissionCode
): { ok: true } | { ok: false; reasonEn: string; reasonHi: string } {
  if (!user.permissions.includes(requiredPerm)) {
    return {
      ok: false,
      reasonEn: `Access refused: Your role (${user.roleLabel}) does not have permission (${requiredPerm}) for this report.`,
      reasonHi: `अनुमति अस्वीकृत: आपकी भूमिका (${user.roleLabel}) के पास इस रिपोर्ट के लिए आवश्यक अनुमति (${requiredPerm}) नहीं है।`,
    };
  }
  return { ok: true };
}

// ============================================================================
// Tool Schemas (Zod)
// ============================================================================

const DateRangeSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  labelEn: z.string(),
  labelHi: z.string(),
});

export const ToolSchemas = {
  revenue_summary: z.object({
    dateRange: DateRangeSchema,
    compareDateRange: DateRangeSchema.optional(),
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
  }),
  revenue_breakdown: z.object({
    dateRange: DateRangeSchema,
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
    breakdownBy: z.enum(['centre', 'category', 'channel', 'payment_mode']).default('centre'),
  }),
  top_products: z.object({
    dateRange: DateRangeSchema,
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
    limit: z.number().int().min(1).max(25).default(5),
  }),
  shift_summary: z.object({
    dateRange: DateRangeSchema,
    centreCode: z.string().optional(),
  }),
  bookings_summary: z.object({
    dateRange: DateRangeSchema,
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
  }),
  party_bookings: z.object({
    dateRange: DateRangeSchema,
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
  }),
  open_portal_page: z.object({
    portalPage: z.string(),
    dateRange: DateRangeSchema.optional(),
    centreCode: z.string().optional(),
    bookingType: z.string().optional(),
  }),
  membership_summary: z.object({
    asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    dateRange: DateRangeSlotSchemaFallback(),
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
  }),
  membership_lookup: z.object({
    phoneE164: z.string().optional(),
    customerNameHint: z.string().optional(),
    centreCode: z.string().optional(),
  }),
  inventory_status: z.object({
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
    onlyLowStock: z.boolean().default(false),
  }),
  activity_admissions: z.object({
    dateRange: DateRangeSchema,
    centreCode: z.string().optional(),
    allCentresRequested: z.boolean().optional(),
  }),
  help_capabilities: z.object({}),
};

function DateRangeSlotSchemaFallback() {
  return DateRangeSchema.optional();
}

export type ToolName = keyof typeof ToolSchemas;

export async function executeTool(
  toolName: ToolName,
  rawArgs: unknown,
  user: SessionUser,
  adapter: BusinessDataAdapter,
  asOfDate: string
): Promise<ToolExecutionOutput> {
  const deny = async (reasonEn: string, reasonHi: string): Promise<ToolExecutionOutput> => {
    await writeAuditLog({
      actorUserId: user.id,
      actionArea: 'ASSISTANT_TOOL_RBAC',
      actionType: 'TOOL_ACCESS_REFUSED',
      targetRecord: toolName,
      reason: reasonEn,
      metadata: { role: user.role, scope: user.scope },
    });
    return {
      allowed: false,
      denialReasonEn: reasonEn,
      denialReasonHi: reasonHi,
      textEn: reasonEn,
      textHi: reasonHi,
    };
  };

  switch (toolName) {
    // ------------------------------------------------------------------------
    // 1. revenue_summary
    // ------------------------------------------------------------------------
    case 'revenue_summary': {
      const args = ToolSchemas.revenue_summary.parse(rawArgs);
      const reqPerm: PermissionCode = args.allCentresRequested ? 'REPORT_REVENUE_NATIONAL' : 'REPORT_REVENUE_CENTRE';
      const permCheck = assertPermission(user, reqPerm);
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      const compRange: DateRangeSlot = args.compareDateRange ?? computeDefaultPriorPeriod(args.dateRange);
      const [curr, prev] = await Promise.all([
        adapter.getRevenueMetrics({
          centreCodes: scopeCheck.centreCodes,
          startDate: args.dateRange.startDate,
          endDate: args.dateRange.endDate,
        }),
        adapter.getRevenueMetrics({
          centreCodes: scopeCheck.centreCodes,
          startDate: compRange.startDate,
          endDate: compRange.endDate,
        }),
      ]);

      const diff = Number((curr.netRevenue - prev.netRevenue).toFixed(2));
      const pctStr = fmtPctChange(curr.netRevenue, prev.netRevenue);
      const diffLabel = `${diff >= 0 ? '+' : '-'}${fmtINR(Math.abs(diff))} (${pctStr})`;

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'revenue_summary',
        metadata: { centres: scopeCheck.centreCodes, period: args.dateRange, comparePeriod: compRange },
      });

      const textEn =
        `**Net Revenue (${scopeCheck.scopeLabelEn})** for **${args.dateRange.labelEn}** was **${fmtINR(curr.netRevenue)}** across **${curr.completedOrders.toLocaleString('en-IN')}** completed orders (Gross: ${fmtINR(curr.grossRevenue)}, Discounts: ${fmtINR(curr.discountTotal)}, GST: ${fmtINR(curr.taxTotal)}; Voids: ${curr.voidOrders}, Refunds: ${curr.refundedOrders}).\n\n` +
        `Compared with **${compRange.labelEn}** (**${fmtINR(prev.netRevenue)}** across ${prev.completedOrders.toLocaleString('en-IN')} orders), net revenue changed by **${diffLabel}**.`;

      const textHi =
        `**${args.dateRange.labelHi}** के लिए **${scopeCheck.scopeLabelHi}** का कुल नेट राजस्व **${fmtINR(curr.netRevenue)}** रहा (**${curr.completedOrders.toLocaleString('en-IN')}** पूर्ण ऑर्डर; ग्रॉस: ${fmtINR(curr.grossRevenue)}, छूट: ${fmtINR(curr.discountTotal)}, टैक्स: ${fmtINR(curr.taxTotal)}; वॉयड: ${curr.voidOrders}, रिफंड: ${curr.refundedOrders})।\n\n` +
        `**${compRange.labelHi}** (**${fmtINR(prev.netRevenue)}**, ${prev.completedOrders.toLocaleString('en-IN')} ऑर्डर) की तुलना में नेट राजस्व में **${diffLabel}** का अंतर रहा।`;

      return {
        allowed: true,
        textEn,
        textHi,
        table: {
          title: `Revenue Comparison — ${scopeCheck.scopeLabelEn}`,
          columns: [
            { key: 'period', label: 'Period' },
            { key: 'netRevenue', label: 'Net Revenue (INR)', align: 'right' },
            { key: 'grossRevenue', label: 'Gross (INR)', align: 'right' },
            { key: 'completedOrders', label: 'Completed Orders', align: 'right' },
            { key: 'voidOrders', label: 'Voids', align: 'right' },
          ],
          rows: [
            {
              period: args.dateRange.labelEn,
              netRevenue: fmtINR(curr.netRevenue),
              grossRevenue: fmtINR(curr.grossRevenue),
              completedOrders: curr.completedOrders,
              voidOrders: curr.voidOrders,
            },
            {
              period: compRange.labelEn,
              netRevenue: fmtINR(prev.netRevenue),
              grossRevenue: fmtINR(prev.grossRevenue),
              completedOrders: prev.completedOrders,
              voidOrders: prev.voidOrders,
            },
          ],
        },
        chart: {
          type: 'bar',
          title: `Net Revenue Comparison (${scopeCheck.scopeLabelEn})`,
          xKey: 'period',
          series: [{ name: 'NetRevenueINR', color: 'indigo.6' }],
          data: [
            { period: args.dateRange.labelEn, NetRevenueINR: curr.netRevenue },
            { period: compRange.labelEn, NetRevenueINR: prev.netRevenue },
          ],
        },
        deepLinks: [
          {
            label: 'Open Reports Screen',
            route: '/reports',
            filters: {
              startDate: args.dateRange.startDate,
              endDate: args.dateRange.endDate,
              ...(args.centreCode ? { centre: args.centreCode.toUpperCase() } : {}),
            },
          },
        ],
      };
    }

    // ------------------------------------------------------------------------
    // 2. revenue_breakdown
    // ------------------------------------------------------------------------
    case 'revenue_breakdown': {
      const args = ToolSchemas.revenue_breakdown.parse(rawArgs);
      const reqPerm: PermissionCode = args.allCentresRequested ? 'REPORT_REVENUE_NATIONAL' : 'REPORT_REVENUE_CENTRE';
      const permCheck = assertPermission(user, reqPerm);
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      // If user only has 1 centre and didn't explicitly ask for centre breakdown, default to payment_mode or category
      const dim =
        args.breakdownBy === 'centre' && scopeCheck.centreCodes.length === 1 ? 'category' : args.breakdownBy;

      const rows = await adapter.getRevenueBreakdown({
        centreCodes: scopeCheck.centreCodes,
        startDate: args.dateRange.startDate,
        endDate: args.dateRange.endDate,
        dimension: dim,
      });

      const total = rows.reduce((acc, r) => acc + r.netRevenue, 0);
      const top = rows[0];

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'revenue_breakdown',
        metadata: { centres: scopeCheck.centreCodes, period: args.dateRange, dimension: dim },
      });

      const textEn = top
        ? `**Revenue Breakdown by ${dim.replace('_', ' ')}** (${scopeCheck.scopeLabelEn}, **${args.dateRange.labelEn}**): Total net revenue is **${fmtINR(total)}**. Top contributor is **${top.dimensionKey}** at **${fmtINR(top.netRevenue)}** (${top.completedOrders.toLocaleString('en-IN')} orders).`
        : `No completed orders found for ${scopeCheck.scopeLabelEn} during ${args.dateRange.labelEn}.`;

      const textHi = top
        ? `**${args.dateRange.labelHi}** (${scopeCheck.scopeLabelHi}) का **${dim}** अनुसार राजस्व विवरण: कुल नेट राजस्व **${fmtINR(total)}** है। सबसे अधिक योगदान **${top.dimensionKey}** का **${fmtINR(top.netRevenue)}** (${top.completedOrders.toLocaleString('en-IN')} ऑर्डर) रहा।`
        : `${args.dateRange.labelHi} के दौरान ${scopeCheck.scopeLabelHi} के लिए कोई पूर्ण ऑर्डर नहीं मिला।`;

      return {
        allowed: true,
        textEn,
        textHi,
        table: {
          title: `Revenue by ${dim.toUpperCase()} — ${args.dateRange.labelEn}`,
          columns: [
            { key: 'dimensionKey', label: dim.toUpperCase() },
            { key: 'netRevenue', label: 'Net Revenue (INR)', align: 'right' },
            { key: 'sharePct', label: 'Share %', align: 'right' },
            { key: 'completedOrders', label: 'Orders', align: 'right' },
          ],
          rows: rows.map((r) => ({
            dimensionKey: r.dimensionKey,
            netRevenue: fmtINR(r.netRevenue),
            sharePct: total > 0 ? `${((r.netRevenue / total) * 100).toFixed(1)}%` : '0.0%',
            completedOrders: r.completedOrders,
          })),
        },
        chart: {
          type: 'bar',
          title: `Revenue Split by ${dim} (${args.dateRange.labelEn})`,
          xKey: 'name',
          series: [{ name: 'NetRevenueINR', color: 'teal.6' }],
          data: rows.map((r) => ({ name: r.dimensionKey, NetRevenueINR: r.netRevenue })),
        },
      };
    }

    // ------------------------------------------------------------------------
    // 3. top_products
    // ------------------------------------------------------------------------
    case 'top_products': {
      const args = ToolSchemas.top_products.parse(rawArgs);
      const permCheck = assertPermission(user, args.allCentresRequested ? 'REPORT_REVENUE_NATIONAL' : 'REPORT_REVENUE_CENTRE');
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      const rows = await adapter.getTopProducts({
        centreCodes: scopeCheck.centreCodes,
        startDate: args.dateRange.startDate,
        endDate: args.dateRange.endDate,
        limit: args.limit,
      });

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'top_products',
        metadata: { centres: scopeCheck.centreCodes, period: args.dateRange, limit: args.limit },
      });

      const lead = rows[0];
      const textEn = lead
        ? `Top **${rows.length}** selling products for **${scopeCheck.scopeLabelEn}** during **${args.dateRange.labelEn}**: #1 is **${lead.productName}** (\`${lead.sku}\`) with **${fmtINR(lead.netRevenue)}** from **${lead.unitsSold.toLocaleString('en-IN')}** units.`
        : `No product sales found for ${scopeCheck.scopeLabelEn} in ${args.dateRange.labelEn}.`;

      const textHi = lead
        ? `**${args.dateRange.labelHi}** (${scopeCheck.scopeLabelHi}) के टॉप **${rows.length}** प्रोडक्ट्स: नंबर 1 पर **${lead.productName}** (\`${lead.sku}\`) रहा जिससे **${lead.unitsSold.toLocaleString('en-IN')}** यूनिट्स में **${fmtINR(lead.netRevenue)}** राजस्व प्राप्त हुआ।`
        : `${args.dateRange.labelHi} में ${scopeCheck.scopeLabelHi} के लिए कोई बिक्री नहीं मिली।`;

      return {
        allowed: true,
        textEn,
        textHi,
        table: {
          title: `Top ${rows.length} Products — ${args.dateRange.labelEn}`,
          columns: [
            { key: 'sku', label: 'SKU' },
            { key: 'productName', label: 'Product' },
            { key: 'category', label: 'Category' },
            { key: 'unitsSold', label: 'Units Sold', align: 'right' },
            { key: 'netRevenue', label: 'Net Revenue', align: 'right' },
          ],
          rows: rows.map((r) => ({
            sku: r.sku,
            productName: r.productName,
            category: r.category,
            unitsSold: r.unitsSold,
            netRevenue: fmtINR(r.netRevenue),
          })),
        },
        chart: {
          type: 'bar',
          title: `Top Products by Net Revenue (${args.dateRange.labelEn})`,
          xKey: 'product',
          series: [{ name: 'NetRevenueINR', color: 'violet.6' }],
          data: rows.map((r) => ({ product: r.productName.slice(0, 22), NetRevenueINR: r.netRevenue })),
        },
      };
    }

    // ------------------------------------------------------------------------
    // 4. shift_summary (enforces own-shift / own-outlet for Cashier & Café Staff per G2-8 & G2-9!)
    // ------------------------------------------------------------------------
    case 'shift_summary': {
      const args = ToolSchemas.shift_summary.parse(rawArgs);
      const permCheck = assertPermission(user, 'REPORT_SHIFT_OWN');
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, false);
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      // Cashier and Café Staff MUST have staffCode/outletCode to restrict to own till/outlet (G2-8: refuse if missing!)
      let filterStaff: string | null = null;
      let filterOutlet: string | null = null;
      if (user.role === 'FRONT_OFFICE_CASHIER') {
        if (!user.scope.staffCode) {
          return deny(
            'Access refused (G2-8): Cashier shift summary requires a linked staff_code on your login so other cashiers shifts are not exposed.',
            'अनुमति अस्वीकृत: कैशियर शिफ्ट देखने के लिए आपके खाते से स्टाफ कोड जुड़ा होना अनिवार्य है।'
          );
        }
        filterStaff = user.scope.staffCode;
      } else if (user.role === 'CAFE_STAFF') {
        if (!user.scope.outletCode && !user.scope.staffCode) {
          return deny(
            'Access refused (G2-8): Café Staff shift summary requires an assigned outlet_code or staff_code.',
            'अनुमति अस्वीकृत: कैफे स्टाफ शिफ्ट देखने के लिए आउटलेट कोड आवश्यक है।'
          );
        }
        filterOutlet = user.scope.outletCode ?? null;
        filterStaff = user.scope.staffCode ?? null;
      }

      const rows = await adapter.getShiftSummaries({
        centreCodes: scopeCheck.centreCodes,
        startDate: args.dateRange.startDate,
        endDate: args.dateRange.endDate,
        staffCode: filterStaff,
        outletCode: filterOutlet,
      });

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'shift_summary',
        metadata: { centres: scopeCheck.centreCodes, period: args.dateRange, filterStaff, filterOutlet },
      });

      const totalOrders = rows.reduce((s, r) => s + r.orderCount, 0);
      const totalExpectedCash = rows.reduce((s, r) => s + r.expectedCash, 0);
      const totalVariance = rows.reduce((s, r) => s + (r.varianceCash ?? 0), 0);

      const textEn =
        `Found **${rows.length}** shift record(s) for **${args.dateRange.labelEn}** (${scopeCheck.scopeLabelEn}${filterStaff ? `, Staff: ${filterStaff}` : ''}): ` +
        `**${totalOrders}** completed orders, Expected Cash in drawer: **${fmtINR(totalExpectedCash)}**, Total recorded cash variance: **${fmtINR(totalVariance)}**.`;

      const textHi =
        `**${args.dateRange.labelHi}** (${scopeCheck.scopeLabelHi}) के लिए **${rows.length}** शिफ्ट रिकॉर्ड मिले: कुल पूर्ण ऑर्डर **${totalOrders}**, अपेक्षित कैश **${fmtINR(totalExpectedCash)}**, और कुल कैश अंतर (वेरिएंस) **${fmtINR(totalVariance)}** है।`;

      return {
        allowed: true,
        textEn,
        textHi,
        table: {
          title: `Shift & Till Summary — ${args.dateRange.labelEn}`,
          columns: [
            { key: 'shiftCode', label: 'Shift ID' },
            { key: 'centreCode', label: 'Centre' },
            { key: 'tillCode', label: 'Till' },
            { key: 'status', label: 'Status' },
            { key: 'orderCount', label: 'Orders', align: 'right' },
            { key: 'expectedCash', label: 'Expected Cash', align: 'right' },
            { key: 'varianceCash', label: 'Variance', align: 'right' },
          ],
          rows: rows.map((r) => ({
            shiftCode: r.shiftCode,
            centreCode: r.centreCode,
            tillCode: r.tillCode,
            status: r.status,
            orderCount: r.orderCount,
            expectedCash: fmtINR(r.expectedCash),
            varianceCash: r.varianceCash !== null ? fmtINR(r.varianceCash) : 'OPEN',
          })),
        },
      };
    }

    // ------------------------------------------------------------------------
    // 5. bookings_summary
    // ------------------------------------------------------------------------
    case 'bookings_summary': {
      const args = ToolSchemas.bookings_summary.parse(rawArgs);
      const hasOrderView =
        user.permissions.includes('REPORT_CENTRE_ORDERS') || user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE');
      if (!hasOrderView) {
        return deny(
          `Access refused: Your role (${user.roleLabel}) is not permitted to view centre booking summaries.`,
          `अनुमति अस्वीकृत: आपकी भूमिका (${user.roleLabel}) को सेंटर बुकिंग सारांश देखने की अनुमति नहीं है।`
        );
      }

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      const rows = await adapter.getBookingsSummary({
        centreCodes: scopeCheck.centreCodes,
        startDate: args.dateRange.startDate,
        endDate: args.dateRange.endDate,
      });

      const totalBkgs = rows.reduce((s, r) => s + r.bookingCount, 0);
      const totalGuests = rows.reduce((s, r) => s + r.totalGuests, 0);

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'bookings_summary',
        metadata: { centres: scopeCheck.centreCodes, period: args.dateRange },
      });

      return {
        allowed: true,
        textEn: `**Bookings Summary (${scopeCheck.scopeLabelEn})** for **${args.dateRange.labelEn}**: **${totalBkgs}** total bookings covering **${totalGuests.toLocaleString('en-IN')}** guests.`,
        textHi: `**${args.dateRange.labelHi}** (${scopeCheck.scopeLabelHi}) का बुकिंग सारांश: कुल **${totalBkgs}** बुकिंग और **${totalGuests.toLocaleString('en-IN')}** मेहमान।`,
        table: {
          title: `Bookings by Type & Status — ${args.dateRange.labelEn}`,
          columns: [
            { key: 'bookingType', label: 'Booking Type' },
            { key: 'status', label: 'Status' },
            { key: 'bookingCount', label: 'Bookings', align: 'right' },
            { key: 'totalGuests', label: 'Guests', align: 'right' },
          ],
          rows: rows.map((r) => ({
            bookingType: r.bookingType,
            status: r.status,
            bookingCount: r.bookingCount,
            totalGuests: r.totalGuests,
          })),
        },
        deepLinks: [
          {
            label: 'Open Bookings Screen',
            route: '/bookings',
            filters: {
              date: args.dateRange.startDate,
              ...(args.centreCode ? { centre: args.centreCode.toUpperCase() } : {}),
            },
          },
        ],
      };
    }

    // ------------------------------------------------------------------------
    // 6. party_bookings (CRM sees ONLY assigned Events per POS-BR-001 2.2 & G2-8!)
    // ------------------------------------------------------------------------
    case 'party_bookings': {
      const args = ToolSchemas.party_bookings.parse(rawArgs);
      const canCentreWide = user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE');
      const canAssignedOnly = user.permissions.includes('REPORT_PARTY_EVENTS_ASSIGNED');

      if (!canCentreWide && !canAssignedOnly) {
        return deny(
          `Access refused: Your role (${user.roleLabel}) is not authorised for party & Event reports.`,
          `अनुमति अस्वीकृत: आपकी भूमिका (${user.roleLabel}) को पार्टी और इवेंट रिपोर्ट देखने की अनुमति नहीं है।`
        );
      }

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      let coordinatorFilter: string | null = null;
      if (!canCentreWide && canAssignedOnly) {
        if (!user.scope.staffCode) {
          return deny(
            'Access refused (G2-8): CRM / Party Coordinator view requires a linked coordinator staff_code.',
            'अनुमति अस्वीकृत: पार्टी कोऑर्डिनेटर रिपोर्ट के लिए स्टाफ कोड आवश्यक है।'
          );
        }
        coordinatorFilter = user.scope.staffCode;
      }

      const rows = await adapter.getPartyBookings({
        centreCodes: scopeCheck.centreCodes,
        startDate: args.dateRange.startDate,
        endDate: args.dateRange.endDate,
        coordinatorStaffCode: coordinatorFilter,
      });

      const totalGuests = rows.reduce((s, r) => s + r.guestCount, 0);
      const totalDeposits = rows.reduce((s, r) => s + r.depositPaid, 0);

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'party_bookings',
        metadata: { centres: scopeCheck.centreCodes, period: args.dateRange, coordinatorFilter },
      });

      return {
        allowed: true,
        textEn: `Found **${rows.length}** party / group Event booking(s) for **${args.dateRange.labelEn}** (${scopeCheck.scopeLabelEn}${coordinatorFilter ? `, Assigned to ${coordinatorFilter}` : ''}): **${totalGuests}** total guests, **${fmtINR(totalDeposits)}** deposits collected.`,
        textHi: `**${args.dateRange.labelHi}** (${scopeCheck.scopeLabelHi}) के लिए **${rows.length}** पार्टी / ग्रुप इवेंट बुकिंग मिलीं: कुल **${totalGuests}** मेहमान और **${fmtINR(totalDeposits)}** डिपॉजिट जमा।`,
        table: {
          title: `Party & Event Schedule — ${args.dateRange.labelEn}`,
          columns: [
            { key: 'bookingCode', label: 'Booking ID' },
            { key: 'centreCode', label: 'Centre' },
            { key: 'eventDate', label: 'Date' },
            { key: 'slotStart', label: 'Slot' },
            { key: 'hallName', label: 'Hall' },
            { key: 'packageName', label: 'Package' },
            { key: 'guestCount', label: 'Guests', align: 'right' },
            { key: 'status', label: 'Status' },
            { key: 'depositPaid', label: 'Deposit', align: 'right' },
          ],
          rows: rows.map((r) => ({
            bookingCode: r.bookingCode,
            centreCode: r.centreCode,
            eventDate: r.eventDate,
            slotStart: r.slotStart,
            hallName: r.hallName ?? '-',
            packageName: r.packageName,
            guestCount: r.guestCount,
            status: r.status,
            depositPaid: fmtINR(r.depositPaid),
          })),
        },
        deepLinks: [
          {
            label: `Open Parties Screen (${args.dateRange.startDate})`,
            route: '/parties',
            filters: {
              date: args.dateRange.startDate,
              ...(args.centreCode ? { centre: args.centreCode.toUpperCase() } : {}),
            },
          },
        ],
      };
    }

    // ------------------------------------------------------------------------
    // 7. open_portal_page (Deep-link navigation with applied filters!)
    // ------------------------------------------------------------------------
    case 'open_portal_page': {
      const args = ToolSchemas.open_portal_page.parse(rawArgs);
      const permCheck = assertPermission(user, 'PORTAL_NAVIGATE');
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      // Enforce page-level RBAC before issuing navigation!
      if (args.portalPage === '/user-admin' && !user.permissions.includes('ADM19_USER_ADMIN_INITIATE')) {
        return deny(
          `Access refused: Only National / System Admin may open the User Admin maker-checker screen.`,
          `अनुमति अस्वीकृत: केवल नेशनल / सिस्टम एडमिन ही यूजर एडमिन पेज खोल सकते हैं।`
        );
      }
      if (args.portalPage === '/reports' && !user.permissions.includes('REPORT_REVENUE_CENTRE')) {
        return deny(
          `Access refused: Your role (${user.roleLabel}) does not have access to Revenue Reports.`,
          `अनुमति अस्वीकृत: आपकी भूमिका (${user.roleLabel}) को राजस्व रिपोर्ट्स पेज की अनुमति नहीं है।`
        );
      }

      const scopeCheck = resolveScopedCentres(user, args.centreCode, false);
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      const filters: Record<string, string> = {};
      if (args.dateRange) filters.date = args.dateRange.startDate;
      if (args.centreCode) filters.centre = args.centreCode.toUpperCase();
      else if (!user.scope.nationalScope && user.scope.centreCodes.length === 1) {
        filters.centre = user.scope.centreCodes[0];
      }
      if (args.bookingType) filters.type = args.bookingType;

      const filterDesc = Object.entries(filters)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ');

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_NAVIGATION',
        actionType: 'PORTAL_DEEP_LINK',
        targetRecord: args.portalPage,
        metadata: { filters },
      });

      return {
        allowed: true,
        textEn: `Opening **${args.portalPage}**${filterDesc ? ` with filters (${filterDesc})` : ''}.`,
        textHi: `फिल्टर${filterDesc ? ` (${filterDesc})` : ''} के साथ **${args.portalPage}** पेज खोला जा रहा है।`,
        deepLinks: [
          {
            label: `Open ${args.portalPage}${filterDesc ? ` (${filterDesc})` : ''}`,
            route: args.portalPage,
            filters,
          },
        ],
      };
    }

    // ------------------------------------------------------------------------
    // 8. membership_summary
    // ------------------------------------------------------------------------
    case 'membership_summary': {
      const args = ToolSchemas.membership_summary.parse(rawArgs);
      const permCheck = assertPermission(user, 'REPORT_MEMBERSHIPS_SUMMARY');
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      const pStart = args.dateRange?.startDate ?? `${asOfDate.slice(0, 7)}-01`;
      const pEnd = args.dateRange?.endDate ?? asOfDate;

      const m = await adapter.getMembershipSummary({
        centreCodes: scopeCheck.centreCodes,
        asOfDate: args.asOfDate,
        periodStart: pStart,
        periodEnd: pEnd,
      });

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'membership_summary',
        metadata: { centres: scopeCheck.centreCodes },
      });

      return {
        allowed: true,
        textEn: `**Memberships Summary (${scopeCheck.scopeLabelEn})**: **${m.activeCount}** active memberships, **${m.expiringNext14Days}** expiring within the next 14 days, **${m.newInPeriodCount}** new signups (${pStart} to ${pEnd}), and **${m.expiredCount}** expired.`,
        textHi: `**मेंबरशिप सारांश (${scopeCheck.scopeLabelHi})**: कुल **${m.activeCount}** सक्रिय मेंबरशिप, अगले 14 दिनों में समाप्त होने वाली **${m.expiringNext14Days}**, नई मेंबरशिप **${m.newInPeriodCount}**, तथा **${m.expiredCount}** समाप्त हो चुकी हैं।`,
        table: {
          title: `Active Memberships by Tier (${scopeCheck.scopeLabelEn})`,
          columns: [
            { key: 'tierName', label: 'Tier' },
            { key: 'activeCount', label: 'Active Members', align: 'right' },
          ],
          rows: m.byTier.map((t) => ({ tierName: t.tierName, activeCount: t.activeCount })),
        },
        chart: {
          type: 'bar',
          title: `Active Members by Tier (${scopeCheck.scopeLabelEn})`,
          xKey: 'tier',
          series: [{ name: 'ActiveMembers', color: 'cyan.6' }],
          data: m.byTier.map((t) => ({ tier: t.tierName, ActiveMembers: t.activeCount })),
        },
      };
    }

    // ------------------------------------------------------------------------
    // 9. membership_lookup (HMAC phone or pg_trgm name; masked phone display ONLY!)
    // ------------------------------------------------------------------------
    case 'membership_lookup': {
      const args = ToolSchemas.membership_lookup.parse(rawArgs);
      const permCheck = assertPermission(user, 'REPORT_MEMBERSHIP_LOOKUP');
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, false);
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      const rows = await adapter.lookupCustomerMemberships({
        centreCodes: scopeCheck.centreCodes,
        phoneE164: args.phoneE164,
        customerNameHint: args.customerNameHint,
      });

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_PII_LOOKUP',
        actionType: 'MEMBERSHIP_LOOKUP',
        targetRecord: args.phoneE164 ? 'PHONE_HMAC_LOOKUP' : `NAME:${args.customerNameHint ?? ''}`,
        metadata: { centres: scopeCheck.centreCodes, matchCount: rows.length },
      });

      if (rows.length === 0) {
        return {
          allowed: true,
          textEn: `No membership record found within your authorised centre scope (${scopeCheck.scopeLabelEn}) for that customer.`,
          textHi: `आपके अधिकृत सेंटर (${scopeCheck.scopeLabelHi}) में इस ग्राहक का कोई मेंबरशिप रिकॉर्ड नहीं मिला।`,
        };
      }

      const first = rows[0];
      return {
        allowed: true,
        textEn: `Found **${rows.length}** membership record(s). Latest: **${first.customerName}** (\`${first.phoneMasked}\`) — **${first.planName} (${first.tierName})** at **${first.centreCode}**, Status: **${first.status}**, Valid till **${first.endDate}**, Remaining visits: **${first.balanceVisits}**.`,
        textHi: `**${rows.length}** मेंबरशिप रिकॉर्ड मिले: **${first.customerName}** (\`${first.phoneMasked}\`) — **${first.planName} (${first.tierName})**, सेंटर: **${first.centreCode}**, स्थिति: **${first.status}**, वैधता: **${first.endDate}**, शेष विजिट: **${first.balanceVisits}**।`,
        table: {
          title: 'Customer Membership Lookup (Masked PII)',
          columns: [
            { key: 'membershipCode', label: 'Membership ID' },
            { key: 'customerName', label: 'Customer' },
            { key: 'phoneMasked', label: 'Masked Phone' },
            { key: 'centreCode', label: 'Centre' },
            { key: 'tierName', label: 'Tier' },
            { key: 'status', label: 'Status' },
            { key: 'endDate', label: 'Expiry Date' },
            { key: 'balanceVisits', label: 'Visits Left', align: 'right' },
          ],
          rows: rows.map((r) => ({ ...r })),
        },
      };
    }

    // ------------------------------------------------------------------------
    // 10. inventory_status
    // ------------------------------------------------------------------------
    case 'inventory_status': {
      const args = ToolSchemas.inventory_status.parse(rawArgs);
      const permCheck = assertPermission(user, 'REPORT_INVENTORY_CENTRE');
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      const rows = await adapter.getInventoryStatus({
        centreCodes: scopeCheck.centreCodes,
        onlyLowStock: args.onlyLowStock,
      });

      const lowCount = rows.filter((r) => r.isLowStock).length;

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'inventory_status',
        metadata: { centres: scopeCheck.centreCodes, onlyLowStock: args.onlyLowStock },
      });

      return {
        allowed: true,
        textEn: `**Inventory Status (${scopeCheck.scopeLabelEn})**: Showing **${rows.length}** tracked stock lines (**${lowCount}** currently at or below reorder level).`,
        textHi: `**इन्वेंटरी स्थिति (${scopeCheck.scopeLabelHi})**: कुल **${rows.length}** स्टॉक आइटम दिखाए गए हैं, जिनमें से **${lowCount}** आइटम रीऑर्डर लेवल से कम हैं।`,
        table: {
          title: `Inventory Stock — ${scopeCheck.scopeLabelEn}`,
          columns: [
            { key: 'centreCode', label: 'Centre' },
            { key: 'sku', label: 'SKU' },
            { key: 'productName', label: 'Item' },
            { key: 'qtyOnHand', label: 'On Hand', align: 'right' },
            { key: 'reorderLevel', label: 'Reorder Level', align: 'right' },
            { key: 'stockAlert', label: 'Alert' },
          ],
          rows: rows.map((r) => ({
            centreCode: r.centreCode,
            sku: r.sku,
            productName: r.productName,
            qtyOnHand: r.qtyOnHand,
            reorderLevel: r.reorderLevel,
            stockAlert: r.isLowStock ? 'LOW STOCK' : 'OK',
          })),
        },
        deepLinks: [
          {
            label: 'Open Inventory Screen',
            route: '/inventory',
            filters: args.centreCode ? { centre: args.centreCode.toUpperCase() } : {},
          },
        ],
      };
    }

    // ------------------------------------------------------------------------
    // 11. activity_admissions (Activity Staff restricted to own scanned sessions per G2-8 & G2-9!)
    // ------------------------------------------------------------------------
    case 'activity_admissions': {
      const args = ToolSchemas.activity_admissions.parse(rawArgs);
      const permCheck = assertPermission(user, 'REPORT_ACTIVITY_ADMISSIONS');
      if (!permCheck.ok) return deny(permCheck.reasonEn, permCheck.reasonHi);

      const scopeCheck = resolveScopedCentres(user, args.centreCode, Boolean(args.allCentresRequested));
      if (!scopeCheck.ok) return deny(scopeCheck.reasonEn, scopeCheck.reasonHi);

      let staffFilter: string | null = null;
      if (user.role === 'ACTIVITY_STAFF') {
        if (!user.scope.staffCode) {
          return deny(
            'Access refused (G2-8): Activity Staff admissions report requires a linked staff_code.',
            'अनुमति अस्वीकृत: एक्टिविटी स्टाफ रिपोर्ट के लिए स्टाफ कोड आवश्यक है।'
          );
        }
        staffFilter = user.scope.staffCode;
      }

      const rows = await adapter.getActivityAdmissions({
        centreCodes: scopeCheck.centreCodes,
        startDate: args.dateRange.startDate,
        endDate: args.dateRange.endDate,
        staffCode: staffFilter,
      });

      const totalAdmitted = rows.reduce((s, r) => s + r.totalGuestsAdmitted, 0);
      const waiverOk = rows.reduce((s, r) => s + r.waiverVerifiedGuests, 0);

      await writeAuditLog({
        actorUserId: user.id,
        actionArea: 'ASSISTANT_TOOL_CALL',
        actionType: 'TOOL_EXECUTED',
        targetRecord: 'activity_admissions',
        metadata: { centres: scopeCheck.centreCodes, period: args.dateRange, staffFilter },
      });

      return {
        allowed: true,
        textEn: `**Activity Admissions (${scopeCheck.scopeLabelEn})** for **${args.dateRange.labelEn}**: **${totalAdmitted}** guests admitted across **${rows.length}** activity/slot groups (**${waiverOk}/${totalAdmitted}** waiver-verified).`,
        textHi: `**${args.dateRange.labelHi}** (${scopeCheck.scopeLabelHi}) की एक्टिविटी एडमिशन रिपोर्ट: कुल **${totalAdmitted}** मेहमानों ने प्रवेश लिया (**${waiverOk}/${totalAdmitted}** वेवर सत्यापित)।`,
        table: {
          title: `Activity Admissions — ${args.dateRange.labelEn}`,
          columns: [
            { key: 'centreCode', label: 'Centre' },
            { key: 'activityName', label: 'Activity Zone' },
            { key: 'sessionSlot', label: 'Session Slot' },
            { key: 'scanEvents', label: 'Scans', align: 'right' },
            { key: 'totalGuestsAdmitted', label: 'Guests Admitted', align: 'right' },
          ],
          rows: rows.map((r) => ({ ...r })),
        },
      };
    }

    // ------------------------------------------------------------------------
    // 12. help_capabilities
    // ------------------------------------------------------------------------
    case 'help_capabilities': {
      const scopeDesc = user.scope.nationalScope
        ? 'All Centres (National)'
        : user.scope.centreCodes.join(', ') || 'None';

      return {
        allowed: true,
        textEn:
          `You are signed in as **${user.displayName}** (**${user.roleLabel}**, Scope: **${scopeDesc}**).\n\n` +
          `You can ask questions in **English, Hindi (देवनागरी), or Hinglish** for the reports permitted to your role—for example:\n` +
          (user.permissions.includes('REPORT_REVENUE_CENTRE')
            ? `- *"What was revenue yesterday vs last Saturday?"*\n- *"kal ki sale payment mode wise split karke dikhao"*\n`
            : '') +
          (user.permissions.includes('REPORT_SHIFT_OWN')
            ? `- *"Show my shift summary and till totals for today"*\n`
            : '') +
          (user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE') || user.permissions.includes('REPORT_PARTY_EVENTS_ASSIGNED')
            ? `- *"Open Saturday's party bookings"*\n`
            : '') +
          (user.permissions.includes('REPORT_MEMBERSHIP_LOOKUP')
            ? `- *"Check membership status for phone 9810000123"*\n`
            : '') +
          (user.permissions.includes('REPORT_INVENTORY_CENTRE')
            ? `- *"Which items are low on stock below reorder level?"*`
            : ''),
        textHi:
          `आप **${user.displayName}** (**${user.roleLabel}**, सेंटर दायरा: **${scopeDesc}**) के रूप में लॉग-इन हैं।\n` +
          `आप अपनी भूमिका के अनुसार **English, हिंदी या Hinglish** में डेटा, शिफ्ट, पार्टी बुकिंग, मेंबरशिप या पोर्टल नेविगेशन से जुड़े सवाल पूछ सकते हैं।`,
      };
    }
  }
}
