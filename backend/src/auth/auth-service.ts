import crypto from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { PermissionCode, ROLE_LABELS, RoleCode, SessionUser } from '@chatbox/shared';
import { getAppPool } from '../db/pool.js';

/**
 * Auth, Password Hashing & Server-Side Sessions (Step B2, G2-4, G2-5, G2-8, G2-9, G2-12):
 * - Argon2id password hashing (`@node-rs/argon2`, prebuilt Windows x64).
 * - Opaque 256-bit random session ID stored in PostgreSQL `sessions`.
 * - 30 min idle timeout + 12 h absolute maximum session lifetime.
 * - Temporary account lockout after 5 consecutive failed password attempts (15 minutes).
 * - Logout immediately deletes the PostgreSQL session row.
 */

const IDLE_MINUTES = Number(process.env.SESSION_IDLE_MINUTES || 30);
const MAX_HOURS = Number(process.env.SESSION_MAX_HOURS || 12);
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

export async function hashPassword(plain: string): Promise<string> {
  return argon2Hash(plain, {
    algorithm: 2, // Argon2id
    memoryCost: 19456, // 19 MiB (OWASP recommended minimum for Argon2id)
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2Verify(hash, plain);
  } catch {
    return false;
  }
}

export async function loadSessionUserById(userId: string): Promise<SessionUser | null> {
  const pool = getAppPool();
  const uRes = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    role_code: RoleCode;
    national_scope: boolean;
    finance_statutory_grant: boolean;
    outlet_code: string | null;
    staff_code: string | null;
    is_active: boolean;
  }>(
    `SELECT id, username, display_name, role_code, national_scope, finance_statutory_grant, outlet_code, staff_code, is_active
     FROM users WHERE id = $1`,
    [userId]
  );

  if (!uRes.rowCount || !uRes.rows[0].is_active) return null;
  const u = uRes.rows[0];

  const [permRes, centreRes, chanRes] = await Promise.all([
    pool.query<{ permission_code: PermissionCode }>(
      'SELECT permission_code FROM role_permissions WHERE role_code = $1',
      [u.role_code]
    ),
    pool.query<{ centre_code: string }>(
      'SELECT centre_code FROM user_centre_access WHERE user_id = $1 ORDER BY centre_code',
      [u.id]
    ),
    pool.query<{ channel_code: string }>(
      'SELECT channel_code FROM user_channel_access WHERE user_id = $1 ORDER BY channel_code',
      [u.id]
    ),
  ]);

  let perms = permRes.rows.map((r) => r.permission_code);

  // Spec rule + G2-12:
  // - HEAD_OFFICE gets nationalScope = true by default (G2-12).
  // - All other roles (including NATIONAL_SYSTEM_ADMIN and FINANCE) get nationalScope ONLY when u.national_scope = true!
  const effectiveNational = u.role_code === 'HEAD_OFFICE' ? true : Boolean(u.national_scope);
  if (!effectiveNational) {
    perms = perms.filter((p) => p !== 'REPORT_REVENUE_NATIONAL');
  }

  // National Admin only gets REPORT_STATUTORY_FINANCE if separately granted finance_statutory_grant
  if (u.finance_statutory_grant && !perms.includes('REPORT_STATUTORY_FINANCE')) {
    perms.push('REPORT_STATUTORY_FINANCE');
  }

  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    role: u.role_code,
    roleLabel: ROLE_LABELS[u.role_code] ?? u.role_code,
    permissions: perms,
    scope: {
      nationalScope: effectiveNational,
      centreCodes: centreRes.rows.map((r) => r.centre_code),
      channels: chanRes.rows.map((r) => r.channel_code),
      outletCode: u.outlet_code,
      staffCode: u.staff_code,
    },
  };
}

export async function authenticateAndCreateSession(
  username: string,
  passwordPlain: string,
  ipAddress: string,
  userAgent: string
): Promise<{
  ok: true;
  sessionId: string;
  csrfToken: string;
  user: SessionUser;
} | {
  ok: false;
  reason: 'INVALID_CREDENTIALS' | 'ACCOUNT_LOCKED' | 'ACCOUNT_INACTIVE';
}> {
  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    password_hash: string;
    is_active: boolean;
    failed_login_attempts: number;
    locked_until: Date | null;
  }>(
    `SELECT id, password_hash, is_active, failed_login_attempts, locked_until
     FROM users WHERE LOWER(username) = LOWER($1)`,
    [username.trim()]
  );

  if (!res.rowCount) {
    return { ok: false, reason: 'INVALID_CREDENTIALS' };
  }

  const row = res.rows[0];
  if (!row.is_active) {
    return { ok: false, reason: 'ACCOUNT_INACTIVE' };
  }

  if (row.locked_until && row.locked_until.getTime() > Date.now()) {
    return { ok: false, reason: 'ACCOUNT_LOCKED' };
  }

  const valid = await verifyPassword(row.password_hash, passwordPlain);
  if (!valid) {
    const nextAttempts = row.failed_login_attempts + 1;
    const lockUntil =
      nextAttempts >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000) : null;

    await pool.query(
      `UPDATE users SET failed_login_attempts = $1, locked_until = $2, updated_at = NOW() WHERE id = $3`,
      [nextAttempts, lockUntil, row.id]
    );
    await writeAuditLog({
      actorUserId: row.id,
      actionArea: 'AUTH',
      actionType: lockUntil ? 'LOGIN_LOCKED_OUT' : 'LOGIN_FAILED',
      targetRecord: username,
      metadata: { ipAddress, attempts: nextAttempts },
    });
    return { ok: false, reason: lockUntil ? 'ACCOUNT_LOCKED' : 'INVALID_CREDENTIALS' };
  }

  // Reset failed attempts
  await pool.query(
    `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = $1`,
    [row.id]
  );

  const sessionId = crypto.randomBytes(32).toString('hex');
  const csrfSecret = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + MAX_HOURS * 3600_000);

  await pool.query(
    `INSERT INTO sessions (id, user_id, csrf_secret, ip_address, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [sessionId, row.id, csrfSecret, ipAddress.slice(0, 64), userAgent.slice(0, 250), expiresAt]
  );

  const user = await loadSessionUserById(row.id);
  if (!user) {
    return { ok: false, reason: 'ACCOUNT_INACTIVE' };
  }

  await writeAuditLog({
    actorUserId: user.id,
    actionArea: 'AUTH',
    actionType: 'LOGIN_SUCCESS',
    targetRecord: user.username,
    metadata: { role: user.role, ipAddress },
  });

  return { ok: true, sessionId, csrfToken: csrfSecret, user };
}

export async function validateSession(
  sessionId: string | undefined
): Promise<{ user: SessionUser; csrfToken: string } | null> {
  if (!sessionId || sessionId.length < 32) return null;
  const pool = getAppPool();

  const res = await pool.query<{
    user_id: string;
    csrf_secret: string;
    last_active_at: Date;
    expires_at: Date;
  }>('SELECT user_id, csrf_secret, last_active_at, expires_at FROM sessions WHERE id = $1', [sessionId]);

  if (!res.rowCount) return null;
  const s = res.rows[0];
  const now = Date.now();

  const idleMs = now - s.last_active_at.getTime();
  if (now >= s.expires_at.getTime() || idleMs > IDLE_MINUTES * 60_000) {
    await pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
    return null;
  }

  const user = await loadSessionUserById(s.user_id);
  if (!user) {
    await pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
    return null;
  }

  await pool.query('UPDATE sessions SET last_active_at = NOW() WHERE id = $1', [sessionId]);
  return { user, csrfToken: s.csrf_secret };
}

export async function destroySession(sessionId: string | undefined, actorUserId?: string): Promise<void> {
  if (!sessionId) return;
  const pool = getAppPool();
  await pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
  if (actorUserId) {
    await writeAuditLog({
      actorUserId,
      actionArea: 'AUTH',
      actionType: 'LOGOUT',
      targetRecord: actorUserId,
    });
  }
}

export async function writeAuditLog(entry: {
  actorUserId?: string | null;
  approverUserId?: string | null;
  actionArea: string;
  actionType: string;
  targetRecord?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const pool = getAppPool();
  await pool.query(
    `INSERT INTO audit_logs (actor_user_id, approver_user_id, action_area, action_type, target_record, old_value, new_value, reason, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9::jsonb)`,
    [
      entry.actorUserId ?? null,
      entry.approverUserId ?? null,
      entry.actionArea,
      entry.actionType,
      entry.targetRecord ?? null,
      entry.oldValue !== undefined ? JSON.stringify(entry.oldValue) : null,
      entry.newValue !== undefined ? JSON.stringify(entry.newValue) : null,
      entry.reason ?? null,
      JSON.stringify(entry.metadata ?? {}),
    ]
  );
}
