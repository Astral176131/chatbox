/**
 * Shared types across Backend and Frontend.
 * Terminology: "centre" everywhere per G2-6 (never "park" or "location").
 */

/**
 * 9 Approved Staff Roles (POS-BR-001 Section 17 + Head Office per G2-7).
 */
export const ROLES = [
  'FRONT_OFFICE_CASHIER',
  'CRM_PARTY_COORDINATOR',
  'ACTIVITY_STAFF',
  'CAFE_STAFF',
  'ARCADE_STAFF',
  'CENTRE_MANAGER',
  'NATIONAL_SYSTEM_ADMIN',
  'FINANCE',
  'HEAD_OFFICE',
] as const;

export type RoleCode = (typeof ROLES)[number];

export const ROLE_LABELS: Record<RoleCode, string> = {
  FRONT_OFFICE_CASHIER: 'Front Office / Cashier',
  CRM_PARTY_COORDINATOR: 'CRM / Party Coordinator',
  ACTIVITY_STAFF: 'Activity Staff',
  CAFE_STAFF: 'Café Staff',
  ARCADE_STAFF: 'Arcade Staff',
  CENTRE_MANAGER: 'Centre Manager',
  NATIONAL_SYSTEM_ADMIN: 'National / System Admin',
  FINANCE: 'Finance',
  HEAD_OFFICE: 'Head Office',
};

/**
 * Explicit Assistant Read & Admin Permissions derived STRICTLY from POS-BR-001 Section 17 Reporting lines + ADM19 + G2-9 + G2-12.
 * No extra permissions invented.
 */
export const PERMISSIONS = [
  // Reporting / Assistant read permissions
  'REPORT_REVENUE_CENTRE',          // Centre Manager, Finance, Head Office, National Admin (with national/reporting grant)
  'REPORT_REVENUE_NATIONAL',        // Head Office (default per G2-12), Finance (with national scope), National Admin (only with national grant)
  'REPORT_SHIFT_OWN',               // Front Office / Cashier (own till/shift), Café Staff (own outlet/shift), Centre Manager, Finance, Head Office
  'REPORT_CENTRE_ORDERS',           // Cashier (authorised centre order views), Café Staff (own outlet orders), Centre Manager, Finance, Head Office
  'REPORT_PARTY_EVENTS_ASSIGNED',   // CRM / Party Coordinator (assigned Events)
  'REPORT_PARTY_EVENTS_CENTRE',     // Centre Manager, Finance, Head Office
  'REPORT_MEMBERSHIPS_SUMMARY',     // Centre Manager, Finance, Head Office
  'REPORT_MEMBERSHIP_LOOKUP',       // Cashier, CRM, Centre Manager, Head Office
  'REPORT_INVENTORY_CENTRE',        // Centre Manager, Head Office, National Admin (by scope)
  'REPORT_ACTIVITY_ADMISSIONS',     // Activity Staff (own activity/session), Centre Manager, Head Office
  'REPORT_ARCADE_GAMES',            // Arcade Staff (own game/prize/device), Centre Manager, Head Office
  'REPORT_STATUTORY_FINANCE',       // Finance ONLY (excluded for Head Office & National Admin without separate Finance grant)
  'PORTAL_NAVIGATE',                // Deep-link navigation (still filtered by page permission)
  // ADM19 User & Role Administration (Maker-Checker, G2-10)
  'ADM19_USER_ADMIN_INITIATE',      // National / System Admin
  'ADM19_USER_ADMIN_APPROVE',       // National / System Admin (maker != checker; Finance role grant strictly maker-checker & no self-grant)
] as const;

export type PermissionCode = (typeof PERMISSIONS)[number];

export type UILanguage = 'en' | 'hi';

export interface UserScope {
  nationalScope: boolean;           // True by default ONLY for HEAD_OFFICE (G2-12) or when explicitly granted via maker-checker
  centreCodes: string[];            // Assigned centres (e.g. ['NOIDA', 'GURUGRAM'])
  channels: string[];               // Optional channel restrictions (e.g. ['COUNTER', 'CAFE'])
  outletCode?: string | null;       // For CAFE_STAFF own-outlet restriction
  staffCode?: string | null;        // Links to shifts / party coordinator / admissions
}

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  role: RoleCode;
  roleLabel: string;
  permissions: PermissionCode[];
  scope: UserScope;
}

export interface PortalContextPayload {
  currentPage: string;
  selectedRecordId?: string | null;
  activeCentreCode?: string | null;
  language: UILanguage;
}

export interface FollowUpOption {
  label: string;
  value: string;
  queryText: string;
}

export interface DeepLinkPayload {
  label: string;
  route: string;
  filters: Record<string, string>;
}

export interface ChartSeriesItem {
  name: string;
  color: string;
}

export interface ChartPayload {
  type: 'bar' | 'line';
  title: string;
  xKey: string;
  series: ChartSeriesItem[];
  data: Array<Record<string, string | number>>;
}

export interface TablePayload {
  title: string;
  columns: Array<{ key: string; label: string; align?: 'left' | 'right' }>;
  rows: Array<Record<string, string | number | null>>;
}

export interface AssistantStructuredMessage {
  messageId: string;
  conversationId: string;
  text: string;
  language: UILanguage;
  intent?: string;
  confidence?: number;
  margin?: number;
  toolUsed?: string | null;
  status: 'answered' | 'clarify_ambiguous' | 'ask_missing_detail' | 'unsure' | 'out_of_scope' | 'permission_denied' | 'card_redacted_warning';
  table?: TablePayload;
  chart?: ChartPayload;
  deepLinks?: DeepLinkPayload[];
  options?: FollowUpOption[];
  datasetTag?: 'DEMO' | 'REAL';
  latencyMs?: number;
}
