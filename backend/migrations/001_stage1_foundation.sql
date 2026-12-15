-- ============================================================================
-- Migration 001: Stage 1 Core Schema, RBAC, Maker-Checker, Conversations,
-- Audit Logs (Append-Only per ADM26), Staging & Canonical Business Tables
-- Terminology: "centre" everywhere (G2-6).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ----------------------------------------------------------------------------
-- 1. Master Centres (ADM01)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS centres (
  code            VARCHAR(32) PRIMARY KEY,
  name            VARCHAR(120) NOT NULL,
  city            VARCHAR(80) NOT NULL,
  timezone        VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  legal_entity    VARCHAR(120) NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO' CHECK (dataset_tag IN ('DEMO', 'REAL')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_centres_name_trgm ON centres USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_centres_city_trgm ON centres USING GIN (city gin_trgm_ops);

-- ----------------------------------------------------------------------------
-- 2. Roles & Role Permissions (POS-BR-001 Section 17 + Head Office per G2-7)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS roles (
  code            VARCHAR(40) PRIMARY KEY,
  label           VARCHAR(80) NOT NULL,
  description     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_code       VARCHAR(40) NOT NULL REFERENCES roles(code) ON DELETE RESTRICT,
  permission_code VARCHAR(64) NOT NULL,
  PRIMARY KEY (role_code, permission_code)
);

-- ----------------------------------------------------------------------------
-- 3. Staff Users, Scope Grants, Sessions & ADM19 Maker-Checker Requests
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username              VARCHAR(64) NOT NULL UNIQUE,
  display_name          VARCHAR(120) NOT NULL,
  password_hash         TEXT NOT NULL,
  role_code             VARCHAR(40) NOT NULL REFERENCES roles(code) ON DELETE RESTRICT,
  national_scope        BOOLEAN NOT NULL DEFAULT FALSE,
  finance_statutory_grant BOOLEAN NOT NULL DEFAULT FALSE,
  outlet_code           VARCHAR(40),
  staff_code            VARCHAR(40) UNIQUE,
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  failed_login_attempts INT NOT NULL DEFAULT 0,
  locked_until          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_centre_access (
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  centre_code     VARCHAR(32) NOT NULL REFERENCES centres(code) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, centre_code)
);

CREATE TABLE IF NOT EXISTS user_channel_access (
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_code    VARCHAR(32) NOT NULL,
  PRIMARY KEY (user_id, channel_code)
);

-- Bootstrap state lock (G2-13: one-time CLI bootstrap creates 2 National/System Admins, then locks)
CREATE TABLE IF NOT EXISTS system_bootstrap_lock (
  lock_key        VARCHAR(40) PRIMARY KEY,
  locked_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  details         JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- Server-side PostgreSQL sessions (G2-4: 30m idle, 12h max, immediate logout revocation)
CREATE TABLE IF NOT EXISTS sessions (
  id              VARCHAR(128) PRIMARY KEY,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_secret     VARCHAR(128) NOT NULL,
  ip_address      VARCHAR(64),
  user_agent      VARCHAR(256),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- ADM19 In-App User & Role Administration Maker-Checker Requests (G2-10, D05, IR-09)
CREATE TABLE IF NOT EXISTS admin_change_requests (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_type      VARCHAR(40) NOT NULL CHECK (
    request_type IN ('CREATE_USER', 'UPDATE_ROLE_SCOPE', 'REVOKE_USER', 'ACTIVATE_USER')
  ),
  target_user_id    UUID REFERENCES users(id) ON DELETE RESTRICT,
  payload           JSONB NOT NULL,
  reason            TEXT NOT NULL,
  status            VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'APPROVED', 'REJECTED')
  ),
  maker_user_id     UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  checker_user_id   UUID REFERENCES users(id) ON DELETE RESTRICT,
  checker_note      TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at        TIMESTAMPTZ,
  -- D05 Hard database constraint: Maker CANNOT approve or decide their own request!
  CONSTRAINT chk_maker_not_checker CHECK (checker_user_id IS NULL OR checker_user_id <> maker_user_id)
);

-- ----------------------------------------------------------------------------
-- 4. Append-Only Audit Log & Request Telemetry Log (ADM26 & Step B9)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id              BIGSERIAL PRIMARY KEY,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_user_id   UUID REFERENCES users(id) ON DELETE RESTRICT,
  approver_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  action_area     VARCHAR(64) NOT NULL,
  action_type     VARCHAR(64) NOT NULL,
  target_record   VARCHAR(128),
  old_value       JSONB,
  new_value       JSONB,
  reason          TEXT,
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS request_logs (
  id              BIGSERIAL PRIMARY KEY,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id         UUID REFERENCES users(id) ON DELETE RESTRICT,
  conversation_id UUID,
  redacted_query  TEXT NOT NULL,
  card_redacted   BOOLEAN NOT NULL DEFAULT FALSE,
  predicted_intent VARCHAR(64),
  confidence      NUMERIC(6,4),
  margin          NUMERIC(6,4),
  outcome_status  VARCHAR(40) NOT NULL,
  tool_called     VARCHAR(64),
  latency_ms      INT NOT NULL,
  portal_context  JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- ADM26 Hard database trigger: Audit logs are strictly append-only (no UPDATE or DELETE for ANY role)
CREATE OR REPLACE FUNCTION prevent_audit_modification()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'ADM26 violation: audit_logs are strictly append-only; UPDATE and DELETE are prohibited for every role.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION prevent_audit_modification();

-- ----------------------------------------------------------------------------
-- 5. User-Private Conversations & Messages (Step B2 & B8)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS conversations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           VARCHAR(160) NOT NULL,
  last_intent     VARCHAR(64),
  last_slots      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_updated ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender          VARCHAR(16) NOT NULL CHECK (sender IN ('user', 'assistant')),
  content_text    TEXT NOT NULL,
  structured_payload JSONB,
  feedback        SMALLINT CHECK (feedback IN (-1, 1)),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conv_messages_conv_created ON conversation_messages(conversation_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 6. Staging Import Tracking & Raw Staging Rows (G2-3 & G4-1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS import_batches (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name       VARCHAR(255) NOT NULL,
  file_path       TEXT NOT NULL,
  file_sha256     CHAR(64) NOT NULL UNIQUE,
  entity_type     VARCHAR(40) NOT NULL,
  dataset_tag     VARCHAR(16) NOT NULL CHECK (dataset_tag IN ('DEMO', 'REAL')),
  total_rows      INT NOT NULL DEFAULT 0,
  accepted_rows   INT NOT NULL DEFAULT 0,
  rejected_rows   INT NOT NULL DEFAULT 0,
  report_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
  imported_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staging_raw_rows (
  id              BIGSERIAL PRIMARY KEY,
  batch_id        UUID NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  row_number      INT NOT NULL,
  raw_record      JSONB NOT NULL,
  status          VARCHAR(16) NOT NULL CHECK (status IN ('ACCEPTED', 'REJECTED')),
  reject_reason   TEXT
);

-- ----------------------------------------------------------------------------
-- 7. Canonical Business Tables (G4-1, G4-5, G4-6)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  sku             VARCHAR(40) PRIMARY KEY,
  name            VARCHAR(160) NOT NULL,
  category        VARCHAR(64) NOT NULL,
  product_type    VARCHAR(40) NOT NULL, -- ACTIVITY, GAME, FOOD, RETAIL, PACKAGE, MEMBERSHIP
  outlet_code     VARCHAR(40),          -- e.g. CAFE_MAIN, RETAIL_DESK
  unit_price      NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO'
);

CREATE INDEX IF NOT EXISTS idx_products_name_trgm ON products USING GIN (name gin_trgm_ops);

-- Customers: phone & email encrypted with AES-256-GCM + HMAC-SHA256 lookup index; name plaintext for pg_trgm (G4-5)
CREATE TABLE IF NOT EXISTS customers (
  customer_code   VARCHAR(40) PRIMARY KEY,
  full_name       VARCHAR(140) NOT NULL,
  phone_encrypted TEXT NOT NULL,
  phone_hmac      CHAR(64) NOT NULL UNIQUE,
  phone_masked    VARCHAR(24) NOT NULL,
  email_encrypted TEXT,
  home_centre_code VARCHAR(32) NOT NULL REFERENCES centres(code),
  created_date    DATE NOT NULL,
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO'
);

CREATE INDEX IF NOT EXISTS idx_customers_name_trgm ON customers USING GIN (full_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_customers_phone_hmac ON customers(phone_hmac);

CREATE TABLE IF NOT EXISTS shifts (
  shift_code      VARCHAR(48) PRIMARY KEY,
  centre_code     VARCHAR(32) NOT NULL REFERENCES centres(code),
  business_date   DATE NOT NULL,
  till_code       VARCHAR(32) NOT NULL,
  outlet_code     VARCHAR(40),
  staff_code      VARCHAR(40) NOT NULL,
  opening_float   NUMERIC(12,2) NOT NULL DEFAULT 0,
  expected_cash   NUMERIC(12,2) NOT NULL DEFAULT 0,
  counted_cash    NUMERIC(12,2),
  variance_cash   NUMERIC(12,2),
  opened_at       TIMESTAMPTZ NOT NULL,
  closed_at       TIMESTAMPTZ,
  status          VARCHAR(16) NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO'
);

CREATE INDEX IF NOT EXISTS idx_shifts_centre_date ON shifts(centre_code, business_date);
CREATE INDEX IF NOT EXISTS idx_shifts_staff_date ON shifts(staff_code, business_date);

CREATE TABLE IF NOT EXISTS orders (
  order_code      VARCHAR(48) PRIMARY KEY,
  centre_code     VARCHAR(32) NOT NULL REFERENCES centres(code),
  business_date   DATE NOT NULL,
  occurred_at     TIMESTAMPTZ NOT NULL,
  channel_code    VARCHAR(32) NOT NULL, -- COUNTER, KIOSK, PORTAL, CAFE, PARTY
  outlet_code     VARCHAR(40),
  shift_code      VARCHAR(48) REFERENCES shifts(shift_code),
  staff_code      VARCHAR(40),
  customer_code   VARCHAR(40) REFERENCES customers(customer_code),
  payment_mode    VARCHAR(32) NOT NULL, -- CASH, UPI, CARD_REF, WALLET (never card numbers!)
  status          VARCHAR(20) NOT NULL CHECK (status IN ('COMPLETED', 'VOID', 'REFUNDED')),
  gross_amount    NUMERIC(12,2) NOT NULL,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
  net_amount      NUMERIC(12,2) NOT NULL,
  void_reason     TEXT,
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO'
);

CREATE INDEX IF NOT EXISTS idx_orders_centre_date_status ON orders(centre_code, business_date, status);
CREATE INDEX IF NOT EXISTS idx_orders_shift ON orders(shift_code);
CREATE INDEX IF NOT EXISTS idx_orders_outlet_date ON orders(outlet_code, business_date);

CREATE TABLE IF NOT EXISTS order_lines (
  id              BIGSERIAL PRIMARY KEY,
  order_code      VARCHAR(48) NOT NULL REFERENCES orders(order_code) ON DELETE CASCADE,
  sku             VARCHAR(40) NOT NULL REFERENCES products(sku),
  quantity        INT NOT NULL CHECK (quantity > 0),
  unit_price      NUMERIC(12,2) NOT NULL,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
  net_line_amount NUMERIC(12,2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_lines_order ON order_lines(order_code);
CREATE INDEX IF NOT EXISTS idx_order_lines_sku ON order_lines(sku);

CREATE TABLE IF NOT EXISTS bookings (
  booking_code      VARCHAR(48) PRIMARY KEY,
  centre_code       VARCHAR(32) NOT NULL REFERENCES centres(code),
  booking_type      VARCHAR(24) NOT NULL CHECK (booking_type IN ('PARTY', 'GROUP_EVENT', 'SLOT_BOOKING')),
  event_date        DATE NOT NULL,
  slot_start        VARCHAR(16) NOT NULL,
  hall_name         VARCHAR(64),
  package_sku       VARCHAR(40) REFERENCES products(sku),
  package_name      VARCHAR(120) NOT NULL,
  guest_count       INT NOT NULL CHECK (guest_count > 0),
  status            VARCHAR(24) NOT NULL CHECK (status IN ('CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED')),
  total_amount      NUMERIC(12,2) NOT NULL,
  manual_discount   NUMERIC(12,2) NOT NULL DEFAULT 0,
  deposit_paid      NUMERIC(12,2) NOT NULL DEFAULT 0,
  customer_code     VARCHAR(40) REFERENCES customers(customer_code),
  coordinator_staff_code VARCHAR(40),
  dataset_tag       VARCHAR(16) NOT NULL DEFAULT 'DEMO'
);

CREATE INDEX IF NOT EXISTS idx_bookings_centre_date_type ON bookings(centre_code, event_date, booking_type);
CREATE INDEX IF NOT EXISTS idx_bookings_coordinator_date ON bookings(coordinator_staff_code, event_date);

CREATE TABLE IF NOT EXISTS memberships (
  membership_code VARCHAR(48) PRIMARY KEY,
  customer_code   VARCHAR(40) NOT NULL REFERENCES customers(customer_code),
  centre_code     VARCHAR(32) NOT NULL REFERENCES centres(code),
  plan_name       VARCHAR(80) NOT NULL,
  tier_name       VARCHAR(40) NOT NULL,
  start_date      DATE NOT NULL,
  end_date        DATE NOT NULL,
  status          VARCHAR(20) NOT NULL CHECK (status IN ('ACTIVE', 'EXPIRED', 'CANCELLED')),
  price_paid      NUMERIC(12,2) NOT NULL,
  balance_visits  INT NOT NULL DEFAULT 0,
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO'
);

CREATE INDEX IF NOT EXISTS idx_memberships_centre_status ON memberships(centre_code, status);
CREATE INDEX IF NOT EXISTS idx_memberships_end_date ON memberships(end_date);
CREATE INDEX IF NOT EXISTS idx_memberships_customer ON memberships(customer_code);

CREATE TABLE IF NOT EXISTS inventory (
  centre_code     VARCHAR(32) NOT NULL REFERENCES centres(code),
  sku             VARCHAR(40) NOT NULL REFERENCES products(sku),
  qty_on_hand     INT NOT NULL,
  reorder_level   INT NOT NULL,
  as_of_date      DATE NOT NULL,
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO',
  PRIMARY KEY (centre_code, sku)
);

CREATE TABLE IF NOT EXISTS activity_admissions (
  admission_code  VARCHAR(48) PRIMARY KEY,
  centre_code     VARCHAR(32) NOT NULL REFERENCES centres(code),
  business_date   DATE NOT NULL,
  scanned_at      TIMESTAMPTZ NOT NULL,
  activity_name   VARCHAR(80) NOT NULL,
  session_slot    VARCHAR(32) NOT NULL,
  staff_code      VARCHAR(40) NOT NULL,
  guest_count     INT NOT NULL DEFAULT 1,
  waiver_verified BOOLEAN NOT NULL DEFAULT TRUE,
  dataset_tag     VARCHAR(16) NOT NULL DEFAULT 'DEMO'
);

CREATE INDEX IF NOT EXISTS idx_admissions_centre_date ON activity_admissions(centre_code, business_date);
CREATE INDEX IF NOT EXISTS idx_admissions_staff_date ON activity_admissions(staff_code, business_date);

-- ----------------------------------------------------------------------------
-- 8. Seed the 9 Approved Roles & Exact Permissions (G2-5, G2-7, G2-9, G2-12)
-- ----------------------------------------------------------------------------
INSERT INTO roles (code, label, description) VALUES
  ('FRONT_OFFICE_CASHIER', 'Front Office / Cashier', 'Own till and shift totals; authorised centre order views; membership lookup.'),
  ('CRM_PARTY_COORDINATOR', 'CRM / Party Coordinator', 'Assigned Event, host and component reports; membership lookup.'),
  ('ACTIVITY_STAFF', 'Activity Staff', 'Own activity, session and admission reports.'),
  ('CAFE_STAFF', 'Café Staff', 'Own outlet, order and shift views.'),
  ('ARCADE_STAFF', 'Arcade Staff', 'Own game, prize and device reports.'),
  ('CENTRE_MANAGER', 'Centre Manager', 'Centre operational, financial and exception reports for assigned centres.'),
  ('NATIONAL_SYSTEM_ADMIN', 'National / System Admin', 'National and audit reports by scope; ADM19 user/role maker-checker administration.'),
  ('FINANCE', 'Finance', 'Revenue, liability, receivable, statutory and exception reports by National or assigned scope.'),
  ('HEAD_OFFICE', 'Head Office', 'All-centre operational & commercial reporting by default (G2-12); excludes Finance statutory exports.')
ON CONFLICT (code) DO NOTHING;

-- Clear and seed exact role_permissions deterministically
DELETE FROM role_permissions;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  -- 1. Front Office / Cashier
  ('FRONT_OFFICE_CASHIER', 'REPORT_SHIFT_OWN'),
  ('FRONT_OFFICE_CASHIER', 'REPORT_CENTRE_ORDERS'),
  ('FRONT_OFFICE_CASHIER', 'REPORT_MEMBERSHIP_LOOKUP'),
  ('FRONT_OFFICE_CASHIER', 'PORTAL_NAVIGATE'),

  -- 2. CRM / Party Coordinator
  ('CRM_PARTY_COORDINATOR', 'REPORT_PARTY_EVENTS_ASSIGNED'),
  ('CRM_PARTY_COORDINATOR', 'REPORT_MEMBERSHIP_LOOKUP'),
  ('CRM_PARTY_COORDINATOR', 'PORTAL_NAVIGATE'),

  -- 3. Activity Staff
  ('ACTIVITY_STAFF', 'REPORT_ACTIVITY_ADMISSIONS'),
  ('ACTIVITY_STAFF', 'PORTAL_NAVIGATE'),

  -- 4. Café Staff
  ('CAFE_STAFF', 'REPORT_SHIFT_OWN'),
  ('CAFE_STAFF', 'REPORT_CENTRE_ORDERS'),
  ('CAFE_STAFF', 'PORTAL_NAVIGATE'),

  -- 5. Arcade Staff
  ('ARCADE_STAFF', 'REPORT_ARCADE_GAMES'),
  ('ARCADE_STAFF', 'PORTAL_NAVIGATE'),

  -- 6. Centre Manager
  ('CENTRE_MANAGER', 'REPORT_REVENUE_CENTRE'),
  ('CENTRE_MANAGER', 'REPORT_SHIFT_OWN'),
  ('CENTRE_MANAGER', 'REPORT_CENTRE_ORDERS'),
  ('CENTRE_MANAGER', 'REPORT_PARTY_EVENTS_CENTRE'),
  ('CENTRE_MANAGER', 'REPORT_MEMBERSHIPS_SUMMARY'),
  ('CENTRE_MANAGER', 'REPORT_MEMBERSHIP_LOOKUP'),
  ('CENTRE_MANAGER', 'REPORT_INVENTORY_CENTRE'),
  ('CENTRE_MANAGER', 'REPORT_ACTIVITY_ADMISSIONS'),
  ('CENTRE_MANAGER', 'REPORT_ARCADE_GAMES'),
  ('CENTRE_MANAGER', 'PORTAL_NAVIGATE'),

  -- 7. National / System Admin (national revenue only when user.national_scope = TRUE per spec; ADM19 maker-checker)
  ('NATIONAL_SYSTEM_ADMIN', 'REPORT_REVENUE_CENTRE'),
  ('NATIONAL_SYSTEM_ADMIN', 'REPORT_REVENUE_NATIONAL'),
  ('NATIONAL_SYSTEM_ADMIN', 'REPORT_INVENTORY_CENTRE'),
  ('NATIONAL_SYSTEM_ADMIN', 'PORTAL_NAVIGATE'),
  ('NATIONAL_SYSTEM_ADMIN', 'ADM19_USER_ADMIN_INITIATE'),
  ('NATIONAL_SYSTEM_ADMIN', 'ADM19_USER_ADMIN_APPROVE'),

  -- 8. Finance
  ('FINANCE', 'REPORT_REVENUE_CENTRE'),
  ('FINANCE', 'REPORT_REVENUE_NATIONAL'),
  ('FINANCE', 'REPORT_SHIFT_OWN'),
  ('FINANCE', 'REPORT_CENTRE_ORDERS'),
  ('FINANCE', 'REPORT_PARTY_EVENTS_CENTRE'),
  ('FINANCE', 'REPORT_MEMBERSHIPS_SUMMARY'),
  ('FINANCE', 'REPORT_STATUTORY_FINANCE'),
  ('FINANCE', 'PORTAL_NAVIGATE'),

  -- 9. Head Office (all-centre by default per G2-12, statutory Finance excluded)
  ('HEAD_OFFICE', 'REPORT_REVENUE_CENTRE'),
  ('HEAD_OFFICE', 'REPORT_REVENUE_NATIONAL'),
  ('HEAD_OFFICE', 'REPORT_SHIFT_OWN'),
  ('HEAD_OFFICE', 'REPORT_CENTRE_ORDERS'),
  ('HEAD_OFFICE', 'REPORT_PARTY_EVENTS_CENTRE'),
  ('HEAD_OFFICE', 'REPORT_MEMBERSHIPS_SUMMARY'),
  ('HEAD_OFFICE', 'REPORT_MEMBERSHIP_LOOKUP'),
  ('HEAD_OFFICE', 'REPORT_INVENTORY_CENTRE'),
  ('HEAD_OFFICE', 'REPORT_ACTIVITY_ADMISSIONS'),
  ('HEAD_OFFICE', 'REPORT_ARCADE_GAMES'),
  ('HEAD_OFFICE', 'PORTAL_NAVIGATE');
