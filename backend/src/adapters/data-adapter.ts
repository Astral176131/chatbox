import pg from 'pg';
import { getAppPool } from '../db/pool.js';
import { computePhoneHmac } from '../security/pii-crypto.js';

/**
 * Data-Adapter Layer (PROJECT_RULES.md Section 17 & G4-1):
 * - Tools NEVER query PostgreSQL tables directly! Every business read goes through `BusinessDataAdapter`.
 * - Later, `PortalApiDataAdapter` can implement this exact interface against live portal REST/GraphQL APIs
 *   without touching intent classification, permission checks, or answer templates.
 * - Uses ONLY `getAppPool()` (`chatbox_app` least-privilege DB role with SELECT-only rights on business tables).
 */

export interface PeriodRevenueMetrics {
  netRevenue: number;
  grossRevenue: number;
  discountTotal: number;
  taxTotal: number;
  completedOrders: number;
  voidOrders: number;
  refundedOrders: number;
}

export interface BreakdownRow {
  dimensionKey: string;
  netRevenue: number;
  completedOrders: number;
}

export interface TopProductRow {
  sku: string;
  productName: string;
  category: string;
  unitsSold: number;
  netRevenue: number;
}

export interface ShiftSummaryRow {
  shiftCode: string;
  centreCode: string;
  businessDate: string;
  tillCode: string;
  outletCode: string | null;
  staffCode: string;
  openingFloat: number;
  expectedCash: number;
  countedCash: number | null;
  varianceCash: number | null;
  status: string;
  orderCount: number;
  netSales: number;
}

export interface BookingStatusRow {
  bookingType: string;
  status: string;
  bookingCount: number;
  totalGuests: number;
  totalAmount: number;
}

export interface PartyBookingRow {
  bookingCode: string;
  centreCode: string;
  bookingType: string;
  eventDate: string;
  slotStart: string;
  hallName: string | null;
  packageName: string;
  guestCount: number;
  status: string;
  totalAmount: number;
  manualDiscount: number;
  depositPaid: number;
  coordinatorStaffCode: string | null;
}

export interface MembershipSummaryMetrics {
  activeCount: number;
  expiredCount: number;
  expiringNext14Days: number;
  newInPeriodCount: number;
  byTier: Array<{ tierName: string; activeCount: number }>;
}

export interface CustomerMembershipLookupRow {
  membershipCode: string;
  customerCode: string;
  customerName: string;
  phoneMasked: string;
  centreCode: string;
  planName: string;
  tierName: string;
  startDate: string;
  endDate: string;
  status: string;
  balanceVisits: number;
}

export interface InventoryRow {
  centreCode: string;
  sku: string;
  productName: string;
  category: string;
  qtyOnHand: number;
  reorderLevel: number;
  isLowStock: boolean;
  asOfDate: string;
}

export interface AdmissionRow {
  centreCode: string;
  activityName: string;
  sessionSlot: string;
  scanEvents: number;
  totalGuestsAdmitted: number;
  waiverVerifiedGuests: number;
}

export interface BusinessDataAdapter {
  getDatasetTag(): Promise<'DEMO' | 'REAL'>;
  listCentres(allowedCentreCodes?: string[]): Promise<Array<{ code: string; name: string; city: string }>>;
  fuzzyMatchCentre(hint: string, allowedCentreCodes?: string[]): Promise<{ code: string; name: string; score: number } | null>;
  getRevenueMetrics(params: { centreCodes: string[]; startDate: string; endDate: string }): Promise<PeriodRevenueMetrics>;
  getRevenueBreakdown(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    dimension: 'centre' | 'category' | 'channel' | 'payment_mode';
  }): Promise<BreakdownRow[]>;
  getTopProducts(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    limit: number;
  }): Promise<TopProductRow[]>;
  getShiftSummaries(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    staffCode?: string | null;
    outletCode?: string | null;
  }): Promise<ShiftSummaryRow[]>;
  getBookingsSummary(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
  }): Promise<BookingStatusRow[]>;
  getPartyBookings(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    coordinatorStaffCode?: string | null;
  }): Promise<PartyBookingRow[]>;
  getMembershipSummary(params: {
    centreCodes: string[];
    asOfDate: string;
    periodStart: string;
    periodEnd: string;
  }): Promise<MembershipSummaryMetrics>;
  lookupCustomerMemberships(params: {
    centreCodes: string[];
    phoneE164?: string;
    customerNameHint?: string;
  }): Promise<CustomerMembershipLookupRow[]>;
  getInventoryStatus(params: {
    centreCodes: string[];
    onlyLowStock?: boolean;
  }): Promise<InventoryRow[]>;
  getActivityAdmissions(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    staffCode?: string | null;
  }): Promise<AdmissionRow[]>;
}

export class LocalPostgresDataAdapter implements BusinessDataAdapter {
  private pool: pg.Pool;

  constructor(pool?: pg.Pool) {
    this.pool = pool ?? getAppPool();
  }

  async getDatasetTag(): Promise<'DEMO' | 'REAL'> {
    const res = await this.pool.query<{ dataset_tag: 'DEMO' | 'REAL' }>('SELECT dataset_tag FROM centres LIMIT 1');
    return res.rows[0]?.dataset_tag ?? 'DEMO';
  }

  async listCentres(allowedCentreCodes?: string[]): Promise<Array<{ code: string; name: string; city: string }>> {
    if (allowedCentreCodes) {
      if (allowedCentreCodes.length === 0) return [];
      const res = await this.pool.query(
        'SELECT code, name, city FROM centres WHERE active = TRUE AND code = ANY($1::varchar[]) ORDER BY code',
        [allowedCentreCodes]
      );
      return res.rows;
    }
    const res = await this.pool.query('SELECT code, name, city FROM centres WHERE active = TRUE ORDER BY code');
    return res.rows;
  }

  async fuzzyMatchCentre(
    hint: string,
    allowedCentreCodes?: string[]
  ): Promise<{ code: string; name: string; score: number } | null> {
    const clean = hint.trim();
    if (!clean) return null;

    // 1. Direct code match first
    const upper = clean.toUpperCase();
    const exactSql = allowedCentreCodes
      ? 'SELECT code, name FROM centres WHERE code = $1 AND code = ANY($2::varchar[])'
      : 'SELECT code, name FROM centres WHERE code = $1';
    const exactParams = allowedCentreCodes ? [upper, allowedCentreCodes] : [upper];
    const exactRes = await this.pool.query(exactSql, exactParams);
    if (exactRes.rowCount) {
      return { code: exactRes.rows[0].code, name: exactRes.rows[0].name, score: 1.0 };
    }

    // 2. pg_trgm word_similarity + similarity against city or centre name, strictly filtered by user's allowed centres (G3-3)
    const trgmSql = allowedCentreCodes
      ? `SELECT code, name, GREATEST(similarity(city, $1), word_similarity($1, name)) AS score
         FROM centres
         WHERE active = TRUE AND code = ANY($2::varchar[])
         ORDER BY score DESC LIMIT 1`
      : `SELECT code, name, GREATEST(similarity(city, $1), word_similarity($1, name)) AS score
         FROM centres
         WHERE active = TRUE
         ORDER BY score DESC LIMIT 1`;
    const trgmParams = allowedCentreCodes ? [clean, allowedCentreCodes] : [clean];
    const res = await this.pool.query<{ code: string; name: string; score: number }>(trgmSql, trgmParams);
    if (!res.rowCount || res.rows[0].score < 0.2) return null;
    return res.rows[0];
  }

  async getRevenueMetrics(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
  }): Promise<PeriodRevenueMetrics> {
    const res = await this.pool.query(
      `SELECT
         COALESCE(SUM(net_amount) FILTER (WHERE status = 'COMPLETED'), 0)::numeric(14,2) AS net_revenue,
         COALESCE(SUM(gross_amount) FILTER (WHERE status = 'COMPLETED'), 0)::numeric(14,2) AS gross_revenue,
         COALESCE(SUM(discount_amount) FILTER (WHERE status = 'COMPLETED'), 0)::numeric(14,2) AS discount_total,
         COALESCE(SUM(tax_amount) FILTER (WHERE status = 'COMPLETED'), 0)::numeric(14,2) AS tax_total,
         COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_orders,
         COUNT(*) FILTER (WHERE status = 'VOID')::int AS void_orders,
         COUNT(*) FILTER (WHERE status = 'REFUNDED')::int AS refunded_orders
       FROM orders
       WHERE centre_code = ANY($1::varchar[])
         AND business_date BETWEEN $2::date AND $3::date`,
      [params.centreCodes, params.startDate, params.endDate]
    );
    const r = res.rows[0];
    return {
      netRevenue: Number(r.net_revenue),
      grossRevenue: Number(r.gross_revenue),
      discountTotal: Number(r.discount_total),
      taxTotal: Number(r.tax_total),
      completedOrders: Number(r.completed_orders),
      voidOrders: Number(r.void_orders),
      refundedOrders: Number(r.refunded_orders),
    };
  }

  async getRevenueBreakdown(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    dimension: 'centre' | 'category' | 'channel' | 'payment_mode';
  }): Promise<BreakdownRow[]> {
    if (params.dimension === 'category') {
      const res = await this.pool.query(
        `SELECT p.category AS dim_key,
                COALESCE(SUM(ol.net_line_amount), 0)::numeric(14,2) AS net_revenue,
                COUNT(DISTINCT o.order_code)::int AS completed_orders
         FROM orders o
         JOIN order_lines ol ON ol.order_code = o.order_code
         JOIN products p ON p.sku = ol.sku
         WHERE o.status = 'COMPLETED'
           AND o.centre_code = ANY($1::varchar[])
           AND o.business_date BETWEEN $2::date AND $3::date
         GROUP BY p.category
         ORDER BY net_revenue DESC`,
        [params.centreCodes, params.startDate, params.endDate]
      );
      return res.rows.map((r) => ({
        dimensionKey: r.dim_key,
        netRevenue: Number(r.net_revenue),
        completedOrders: Number(r.completed_orders),
      }));
    }

    const col =
      params.dimension === 'payment_mode'
        ? 'payment_mode'
        : params.dimension === 'channel'
          ? 'channel_code'
          : 'centre_code';

    const res = await this.pool.query(
      `SELECT ${col} AS dim_key,
              COALESCE(SUM(net_amount), 0)::numeric(14,2) AS net_revenue,
              COUNT(*)::int AS completed_orders
       FROM orders
       WHERE status = 'COMPLETED'
         AND centre_code = ANY($1::varchar[])
         AND business_date BETWEEN $2::date AND $3::date
       GROUP BY ${col}
       ORDER BY net_revenue DESC`,
      [params.centreCodes, params.startDate, params.endDate]
    );
    return res.rows.map((r) => ({
      dimensionKey: r.dim_key,
      netRevenue: Number(r.net_revenue),
      completedOrders: Number(r.completed_orders),
    }));
  }

  async getTopProducts(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    limit: number;
  }): Promise<TopProductRow[]> {
    const res = await this.pool.query(
      `SELECT p.sku,
              p.name AS product_name,
              p.category,
              COALESCE(SUM(ol.quantity), 0)::int AS units_sold,
              COALESCE(SUM(ol.net_line_amount), 0)::numeric(14,2) AS net_revenue
       FROM orders o
       JOIN order_lines ol ON ol.order_code = o.order_code
       JOIN products p ON p.sku = ol.sku
       WHERE o.status = 'COMPLETED'
         AND o.centre_code = ANY($1::varchar[])
         AND o.business_date BETWEEN $2::date AND $3::date
       GROUP BY p.sku, p.name, p.category
       ORDER BY net_revenue DESC
       LIMIT $4`,
      [params.centreCodes, params.startDate, params.endDate, params.limit]
    );
    return res.rows.map((r) => ({
      sku: r.sku,
      productName: r.product_name,
      category: r.category,
      unitsSold: Number(r.units_sold),
      netRevenue: Number(r.net_revenue),
    }));
  }

  async getShiftSummaries(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    staffCode?: string | null;
    outletCode?: string | null;
  }): Promise<ShiftSummaryRow[]> {
    const res = await this.pool.query(
      `SELECT s.shift_code,
              s.centre_code,
              s.business_date::text AS business_date,
              s.till_code,
              s.outlet_code,
              s.staff_code,
              s.opening_float,
              s.expected_cash,
              s.counted_cash,
              s.variance_cash,
              s.status,
              COUNT(o.order_code) FILTER (WHERE o.status = 'COMPLETED')::int AS order_count,
              COALESCE(SUM(o.net_amount) FILTER (WHERE o.status = 'COMPLETED'), 0)::numeric(14,2) AS net_sales
       FROM shifts s
       LEFT JOIN orders o ON o.shift_code = s.shift_code
       WHERE s.centre_code = ANY($1::varchar[])
         AND s.business_date BETWEEN $2::date AND $3::date
         AND ($4::varchar IS NULL OR s.staff_code = $4)
         AND ($5::varchar IS NULL OR s.outlet_code = $5)
       GROUP BY s.shift_code
       ORDER BY s.business_date DESC, s.centre_code ASC, s.till_code ASC
       LIMIT 30`,
      [params.centreCodes, params.startDate, params.endDate, params.staffCode ?? null, params.outletCode ?? null]
    );
    return res.rows.map((r) => ({
      shiftCode: r.shift_code,
      centreCode: r.centre_code,
      businessDate: r.business_date,
      tillCode: r.till_code,
      outletCode: r.outlet_code,
      staffCode: r.staff_code,
      openingFloat: Number(r.opening_float),
      expectedCash: Number(r.expected_cash),
      countedCash: r.counted_cash !== null ? Number(r.counted_cash) : null,
      varianceCash: r.variance_cash !== null ? Number(r.variance_cash) : null,
      status: r.status,
      orderCount: Number(r.order_count),
      netSales: Number(r.net_sales),
    }));
  }

  async getBookingsSummary(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
  }): Promise<BookingStatusRow[]> {
    const res = await this.pool.query(
      `SELECT booking_type,
              status,
              COUNT(*)::int AS booking_count,
              COALESCE(SUM(guest_count), 0)::int AS total_guests,
              COALESCE(SUM(total_amount), 0)::numeric(14,2) AS total_amount
       FROM bookings
       WHERE centre_code = ANY($1::varchar[])
         AND event_date BETWEEN $2::date AND $3::date
       GROUP BY booking_type, status
       ORDER BY booking_type ASC, booking_count DESC`,
      [params.centreCodes, params.startDate, params.endDate]
    );
    return res.rows.map((r) => ({
      bookingType: r.booking_type,
      status: r.status,
      bookingCount: Number(r.booking_count),
      totalGuests: Number(r.total_guests),
      totalAmount: Number(r.total_amount),
    }));
  }

  async getPartyBookings(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    coordinatorStaffCode?: string | null;
  }): Promise<PartyBookingRow[]> {
    const res = await this.pool.query(
      `SELECT booking_code,
              centre_code,
              booking_type,
              event_date::text AS event_date,
              slot_start,
              hall_name,
              package_name,
              guest_count,
              status,
              total_amount,
              manual_discount,
              deposit_paid,
              coordinator_staff_code
       FROM bookings
       WHERE centre_code = ANY($1::varchar[])
         AND booking_type IN ('PARTY', 'GROUP_EVENT')
         AND event_date BETWEEN $2::date AND $3::date
         AND ($4::varchar IS NULL OR coordinator_staff_code = $4)
       ORDER BY event_date ASC, slot_start ASC, centre_code ASC
       LIMIT 50`,
      [params.centreCodes, params.startDate, params.endDate, params.coordinatorStaffCode ?? null]
    );
    return res.rows.map((r) => ({
      bookingCode: r.booking_code,
      centreCode: r.centre_code,
      bookingType: r.booking_type,
      eventDate: r.event_date,
      slotStart: r.slot_start,
      hallName: r.hall_name,
      packageName: r.package_name,
      guestCount: Number(r.guest_count),
      status: r.status,
      totalAmount: Number(r.total_amount),
      manualDiscount: Number(r.manual_discount),
      depositPaid: Number(r.deposit_paid),
      coordinatorStaffCode: r.coordinator_staff_code,
    }));
  }

  async getMembershipSummary(params: {
    centreCodes: string[];
    asOfDate: string;
    periodStart: string;
    periodEnd: string;
  }): Promise<MembershipSummaryMetrics> {
    const [countsRes, tierRes] = await Promise.all([
      this.pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active_count,
           COUNT(*) FILTER (WHERE status = 'EXPIRED')::int AS expired_count,
           COUNT(*) FILTER (WHERE status = 'ACTIVE' AND end_date BETWEEN $2::date AND ($2::date + INTERVAL '14 days'))::int AS expiring_14d,
           COUNT(*) FILTER (WHERE start_date BETWEEN $3::date AND $4::date)::int AS new_in_period
         FROM memberships
         WHERE centre_code = ANY($1::varchar[])`,
        [params.centreCodes, params.asOfDate, params.periodStart, params.periodEnd]
      ),
      this.pool.query(
        `SELECT tier_name, COUNT(*)::int AS active_count
         FROM memberships
         WHERE centre_code = ANY($1::varchar[]) AND status = 'ACTIVE'
         GROUP BY tier_name
         ORDER BY active_count DESC`,
        [params.centreCodes]
      ),
    ]);

    const c = countsRes.rows[0];
    return {
      activeCount: Number(c.active_count),
      expiredCount: Number(c.expired_count),
      expiringNext14Days: Number(c.expiring_14d),
      newInPeriodCount: Number(c.new_in_period),
      byTier: tierRes.rows.map((r) => ({ tierName: r.tier_name, activeCount: Number(r.active_count) })),
    };
  }

  async lookupCustomerMemberships(params: {
    centreCodes: string[];
    phoneE164?: string;
    customerNameHint?: string;
  }): Promise<CustomerMembershipLookupRow[]> {
    if (params.phoneE164) {
      const hmac = computePhoneHmac(params.phoneE164);
      const res = await this.pool.query(
        `SELECT m.membership_code, c.customer_code, c.full_name, c.phone_masked,
                m.centre_code, m.plan_name, m.tier_name, m.start_date::text AS start_date,
                m.end_date::text AS end_date, m.status, m.balance_visits
         FROM customers c
         JOIN memberships m ON m.customer_code = c.customer_code
         WHERE c.phone_hmac = $1
           AND m.centre_code = ANY($2::varchar[])
         ORDER BY m.end_date DESC
         LIMIT 10`,
        [hmac, params.centreCodes]
      );
      return res.rows.map(this.mapMembershipRow);
    }

    if (params.customerNameHint) {
      // pg_trgm fuzzy name search scoped strictly to user's permitted centres (G3-3 & G4-5)
      const res = await this.pool.query(
        `SELECT m.membership_code, c.customer_code, c.full_name, c.phone_masked,
                m.centre_code, m.plan_name, m.tier_name, m.start_date::text AS start_date,
                m.end_date::text AS end_date, m.status, m.balance_visits,
                similarity(c.full_name, $1) AS sim
         FROM customers c
         JOIN memberships m ON m.customer_code = c.customer_code
         WHERE m.centre_code = ANY($2::varchar[])
           AND (c.full_name ILIKE ('%' || $1 || '%') OR similarity(c.full_name, $1) >= 0.35)
         ORDER BY sim DESC, m.end_date DESC
         LIMIT 10`,
        [params.customerNameHint.trim(), params.centreCodes]
      );
      return res.rows.map(this.mapMembershipRow);
    }

    return [];
  }

  private mapMembershipRow(r: any): CustomerMembershipLookupRow {
    return {
      membershipCode: r.membership_code,
      customerCode: r.customer_code,
      customerName: r.full_name,
      phoneMasked: r.phone_masked, // Masked display ONLY (G4-5)!
      centreCode: r.centre_code,
      planName: r.plan_name,
      tierName: r.tier_name,
      startDate: r.start_date,
      endDate: r.end_date,
      status: r.status,
      balanceVisits: Number(r.balance_visits),
    };
  }

  async getInventoryStatus(params: {
    centreCodes: string[];
    onlyLowStock?: boolean;
  }): Promise<InventoryRow[]> {
    const res = await this.pool.query(
      `SELECT i.centre_code, i.sku, p.name AS product_name, p.category,
              i.qty_on_hand, i.reorder_level, (i.qty_on_hand <= i.reorder_level) AS is_low_stock,
              i.as_of_date::text AS as_of_date
       FROM inventory i
       JOIN products p ON p.sku = i.sku
       WHERE i.centre_code = ANY($1::varchar[])
         AND ($2::boolean = FALSE OR i.qty_on_hand <= i.reorder_level)
       ORDER BY (i.qty_on_hand <= i.reorder_level) DESC, i.qty_on_hand ASC, i.centre_code ASC
       LIMIT 40`,
      [params.centreCodes, Boolean(params.onlyLowStock)]
    );
    return res.rows.map((r) => ({
      centreCode: r.centre_code,
      sku: r.sku,
      productName: r.product_name,
      category: r.category,
      qtyOnHand: Number(r.qty_on_hand),
      reorderLevel: Number(r.reorder_level),
      isLowStock: Boolean(r.is_low_stock),
      asOfDate: r.as_of_date,
    }));
  }

  async getActivityAdmissions(params: {
    centreCodes: string[];
    startDate: string;
    endDate: string;
    staffCode?: string | null;
  }): Promise<AdmissionRow[]> {
    const res = await this.pool.query(
      `SELECT centre_code,
              activity_name,
              session_slot,
              COUNT(*)::int AS scan_events,
              COALESCE(SUM(guest_count), 0)::int AS total_guests_admitted,
              COALESCE(SUM(guest_count) FILTER (WHERE waiver_verified = TRUE), 0)::int AS waiver_verified_guests
       FROM activity_admissions
       WHERE centre_code = ANY($1::varchar[])
         AND business_date BETWEEN $2::date AND $3::date
         AND ($4::varchar IS NULL OR staff_code = $4)
       GROUP BY centre_code, activity_name, session_slot
       ORDER BY total_guests_admitted DESC
       LIMIT 30`,
      [params.centreCodes, params.startDate, params.endDate, params.staffCode ?? null]
    );
    return res.rows.map((r) => ({
      centreCode: r.centre_code,
      activityName: r.activity_name,
      sessionSlot: r.session_slot,
      scanEvents: Number(r.scan_events),
      totalGuestsAdmitted: Number(r.total_guests_admitted),
      waiverVerifiedGuests: Number(r.waiver_verified_guests),
    }));
  }
}
