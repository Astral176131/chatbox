import { ROLES, RoleCode, SessionUser } from '@chatbox/shared';
import { getAppPool } from '../db/pool.js';
import { hashPassword, writeAuditLog } from './auth-service.js';

/**
 * ADM19 In-App User & Role Administration with Maker-Checker (G2-10, D05, IR-09):
 * - National / System Admin ONLY (`ADM19_USER_ADMIN_INITIATE` / `ADM19_USER_ADMIN_APPROVE`).
 * - Maker CANNOT approve or reject their own request (`maker_user_id !== checker_user_id` enforced in app AND DB CHECK constraint).
 * - Self-granting a `FINANCE` role is strictly blocked (`IR-09`).
 * - Revocation immediately deletes active sessions and revokes access.
 * - Every request creation, approval, rejection, and revocation is recorded in append-only `audit_logs`.
 */

export interface CreateUserRequestPayload {
  username: string;
  displayName: string;
  initialPasswordPlain: string;
  roleCode: RoleCode;
  nationalScope: boolean;
  centreCodes: string[];
  outletCode?: string | null;
  staffCode?: string | null;
}

export interface UpdateRoleScopePayload {
  roleCode: RoleCode;
  nationalScope: boolean;
  centreCodes: string[];
  outletCode?: string | null;
  staffCode?: string | null;
}

function assertHasAdminInitiate(actor: SessionUser): void {
  if (!actor.permissions.includes('ADM19_USER_ADMIN_INITIATE')) {
    throw new Error('FORBIDDEN: Requires National / System Admin (ADM19_USER_ADMIN_INITIATE).');
  }
}

function assertHasAdminApprove(actor: SessionUser): void {
  if (!actor.permissions.includes('ADM19_USER_ADMIN_APPROVE')) {
    throw new Error('FORBIDDEN: Requires National / System Admin (ADM19_USER_ADMIN_APPROVE).');
  }
}

export async function initiateCreateUserRequest(
  maker: SessionUser,
  input: CreateUserRequestPayload,
  reason: string
): Promise<{ requestId: string }> {
  assertHasAdminInitiate(maker);
  if (!ROLES.includes(input.roleCode)) throw new Error('Invalid role code');
  if (!reason || reason.trim().length < 4) throw new Error('A clear business reason is mandatory.');
  if (!input.username || input.username.trim().length < 3) throw new Error('Username must be at least 3 characters.');
  if (!input.initialPasswordPlain || input.initialPasswordPlain.length < 8) {
    throw new Error('Initial password must be at least 8 characters.');
  }

  // IR-09: Block self-granting Finance role (e.g. matching username)
  if (input.roleCode === 'FINANCE' && input.username.trim().toLowerCase() === maker.username.toLowerCase()) {
    throw new Error('IR-09 violation: Self-granting a Finance role is strictly blocked.');
  }

  const pool = getAppPool();
  const exists = await pool.query('SELECT 1 FROM users WHERE LOWER(username) = LOWER($1)', [input.username.trim()]);
  if (exists.rowCount) {
    throw new Error(`Username "${input.username}" already exists.`);
  }

  // Hash password immediately so plaintext password is NEVER stored in admin_change_requests payload!
  const passwordHash = await hashPassword(input.initialPasswordPlain);
  const storedPayload = {
    username: input.username.trim(),
    displayName: input.displayName.trim(),
    passwordHash,
    roleCode: input.roleCode,
    nationalScope: input.roleCode === 'HEAD_OFFICE' ? true : Boolean(input.nationalScope),
    centreCodes: input.centreCodes,
    outletCode: input.outletCode ?? null,
    staffCode: input.staffCode ?? null,
  };

  const res = await pool.query<{ id: string }>(
    `INSERT INTO admin_change_requests (request_type, payload, reason, maker_user_id)
     VALUES ('CREATE_USER', $1::jsonb, $2, $3)
     RETURNING id`,
    [JSON.stringify(storedPayload), reason.trim(), maker.id]
  );

  const safeAuditPayload = { ...storedPayload, passwordHash: '[ARGON2ID_HASH]' };
  await writeAuditLog({
    actorUserId: maker.id,
    actionArea: 'ADM19_ROLES_PERMISSIONS',
    actionType: 'MAKER_REQUEST_CREATE_USER',
    targetRecord: storedPayload.username,
    newValue: safeAuditPayload,
    reason: reason.trim(),
    metadata: { requestId: res.rows[0].id },
  });

  return { requestId: res.rows[0].id };
}

export async function initiateUpdateUserRoleScopeRequest(
  maker: SessionUser,
  targetUserId: string,
  input: UpdateRoleScopePayload,
  reason: string
): Promise<{ requestId: string }> {
  assertHasAdminInitiate(maker);
  if (!ROLES.includes(input.roleCode)) throw new Error('Invalid role code');
  if (!reason || reason.trim().length < 4) throw new Error('A clear business reason is mandatory.');

  // IR-09: Self-granting a Finance role is blocked even at initiation!
  if (targetUserId === maker.id && input.roleCode === 'FINANCE') {
    throw new Error('IR-09 violation: Self-granting a Finance role is strictly blocked.');
  }

  const pool = getAppPool();
  const targetRes = await pool.query('SELECT id, username, role_code, national_scope FROM users WHERE id = $1', [targetUserId]);
  if (!targetRes.rowCount) throw new Error('Target user not found.');

  const storedPayload = {
    roleCode: input.roleCode,
    nationalScope: input.roleCode === 'HEAD_OFFICE' ? true : Boolean(input.nationalScope),
    centreCodes: input.centreCodes,
    outletCode: input.outletCode ?? null,
    staffCode: input.staffCode ?? null,
  };

  const res = await pool.query<{ id: string }>(
    `INSERT INTO admin_change_requests (request_type, target_user_id, payload, reason, maker_user_id)
     VALUES ('UPDATE_ROLE_SCOPE', $1, $2::jsonb, $3, $4)
     RETURNING id`,
    [targetUserId, JSON.stringify(storedPayload), reason.trim(), maker.id]
  );

  await writeAuditLog({
    actorUserId: maker.id,
    actionArea: 'ADM19_ROLES_PERMISSIONS',
    actionType: 'MAKER_REQUEST_UPDATE_ROLE_SCOPE',
    targetRecord: targetRes.rows[0].username,
    oldValue: targetRes.rows[0],
    newValue: storedPayload,
    reason: reason.trim(),
    metadata: { requestId: res.rows[0].id },
  });

  return { requestId: res.rows[0].id };
}

export async function initiateRevokeOrActivateUserRequest(
  maker: SessionUser,
  targetUserId: string,
  action: 'REVOKE_USER' | 'ACTIVATE_USER',
  reason: string
): Promise<{ requestId: string }> {
  assertHasAdminInitiate(maker);
  if (!reason || reason.trim().length < 4) throw new Error('A clear business reason is mandatory.');

  const pool = getAppPool();
  const targetRes = await pool.query('SELECT id, username, is_active FROM users WHERE id = $1', [targetUserId]);
  if (!targetRes.rowCount) throw new Error('Target user not found.');

  const res = await pool.query<{ id: string }>(
    `INSERT INTO admin_change_requests (request_type, target_user_id, payload, reason, maker_user_id)
     VALUES ($1, $2, $3::jsonb, $4, $5)
     RETURNING id`,
    [action, targetUserId, JSON.stringify({ action }), reason.trim(), maker.id]
  );

  await writeAuditLog({
    actorUserId: maker.id,
    actionArea: 'ADM19_ROLES_PERMISSIONS',
    actionType: `MAKER_REQUEST_${action}`,
    targetRecord: targetRes.rows[0].username,
    oldValue: { is_active: targetRes.rows[0].is_active },
    newValue: { is_active: action === 'ACTIVATE_USER' },
    reason: reason.trim(),
    metadata: { requestId: res.rows[0].id },
  });

  return { requestId: res.rows[0].id };
}

export async function decideChangeRequest(
  checker: SessionUser,
  requestId: string,
  decision: 'APPROVE' | 'REJECT',
  checkerNote: string
): Promise<{ status: 'APPROVED' | 'REJECTED' }> {
  assertHasAdminApprove(checker);
  const pool = getAppPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const reqRes = await client.query<{
      id: string;
      request_type: 'CREATE_USER' | 'UPDATE_ROLE_SCOPE' | 'REVOKE_USER' | 'ACTIVATE_USER';
      target_user_id: string | null;
      payload: any;
      reason: string;
      status: string;
      maker_user_id: string;
    }>('SELECT * FROM admin_change_requests WHERE id = $1 FOR UPDATE', [requestId]);

    if (!reqRes.rowCount) throw new Error('Change request not found.');
    const req = reqRes.rows[0];
    if (req.status !== 'PENDING') throw new Error(`Request is already ${req.status}.`);

    // D05 Hard Rule: Maker CANNOT approve or decide their own request!
    if (req.maker_user_id === checker.id) {
      throw new Error('D05 Maker-Checker violation: The person who initiated a request CANNOT approve or decide their own request.');
    }

    if (decision === 'REJECT') {
      await client.query(
        `UPDATE admin_change_requests
         SET status = 'REJECTED', checker_user_id = $1, checker_note = $2, decided_at = NOW()
         WHERE id = $3`,
        [checker.id, checkerNote || null, requestId]
      );

      await client.query(
        `INSERT INTO audit_logs (actor_user_id, approver_user_id, action_area, action_type, target_record, reason, metadata)
         VALUES ($1, $2, 'ADM19_ROLES_PERMISSIONS', 'CHECKER_REJECTED_REQUEST', $3, $4, $5::jsonb)`,
        [req.maker_user_id, checker.id, requestId, checkerNote || req.reason, JSON.stringify({ requestType: req.request_type })]
      );

      await client.query('COMMIT');
      return { status: 'REJECTED' };
    }

    // APPROVE path
    const p = req.payload;
    if (req.request_type === 'CREATE_USER') {
      const uIns = await client.query<{ id: string }>(
        `INSERT INTO users (username, display_name, password_hash, role_code, national_scope, outlet_code, staff_code, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
         RETURNING id`,
        [p.username, p.displayName, p.passwordHash, p.roleCode, Boolean(p.nationalScope), p.outletCode, p.staffCode]
      );
      const newUserId = uIns.rows[0].id;
      for (const cCode of p.centreCodes ?? []) {
        await client.query(
          'INSERT INTO user_centre_access (user_id, centre_code) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [newUserId, cCode]
        );
      }
    } else if (req.request_type === 'UPDATE_ROLE_SCOPE' && req.target_user_id) {
      // IR-09 check on checker side too
      if (req.target_user_id === checker.id && p.roleCode === 'FINANCE') {
        throw new Error('IR-09 violation: Cannot grant Finance role to yourself.');
      }
      await client.query(
        `UPDATE users
         SET role_code = $1, national_scope = $2, outlet_code = $3, staff_code = $4, updated_at = NOW()
         WHERE id = $5`,
        [p.roleCode, Boolean(p.nationalScope), p.outletCode, p.staffCode, req.target_user_id]
      );
      await client.query('DELETE FROM user_centre_access WHERE user_id = $1', [req.target_user_id]);
      for (const cCode of p.centreCodes ?? []) {
        await client.query('INSERT INTO user_centre_access (user_id, centre_code) VALUES ($1, $2)', [
          req.target_user_id,
          cCode,
        ]);
      }
      // Revoke existing sessions so new permissions/scope take effect immediately!
      await client.query('DELETE FROM sessions WHERE user_id = $1', [req.target_user_id]);
    } else if (req.request_type === 'REVOKE_USER' && req.target_user_id) {
      await client.query('UPDATE users SET is_active = FALSE, national_scope = FALSE, updated_at = NOW() WHERE id = $1', [
        req.target_user_id,
      ]);
      await client.query('DELETE FROM user_centre_access WHERE user_id = $1', [req.target_user_id]);
      await client.query('DELETE FROM sessions WHERE user_id = $1', [req.target_user_id]);
    } else if (req.request_type === 'ACTIVATE_USER' && req.target_user_id) {
      await client.query('UPDATE users SET is_active = TRUE, updated_at = NOW() WHERE id = $1', [req.target_user_id]);
    }

    await client.query(
      `UPDATE admin_change_requests
       SET status = 'APPROVED', checker_user_id = $1, checker_note = $2, decided_at = NOW()
       WHERE id = $3`,
      [checker.id, checkerNote || null, requestId]
    );

    await client.query(
      `INSERT INTO audit_logs (actor_user_id, approver_user_id, action_area, action_type, target_record, new_value, reason)
       VALUES ($1, $2, 'ADM19_ROLES_PERMISSIONS', 'CHECKER_APPROVED_REQUEST', $3, $4::jsonb, $5)`,
      [
        req.maker_user_id,
        checker.id,
        requestId,
        JSON.stringify({ requestType: req.request_type, targetUserId: req.target_user_id }),
        checkerNote || req.reason,
      ]
    );

    await client.query('COMMIT');
    return { status: 'APPROVED' };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listUsersAndRequests(actor: SessionUser) {
  assertHasAdminInitiate(actor);
  const pool = getAppPool();

  const [usersRes, reqsRes] = await Promise.all([
    pool.query(
      `SELECT u.id, u.username, u.display_name, u.role_code, r.label AS role_label, u.national_scope,
              u.outlet_code, u.staff_code, u.is_active, u.created_at,
              COALESCE(ARRAY_AGG(uca.centre_code ORDER BY uca.centre_code) FILTER (WHERE uca.centre_code IS NOT NULL), '{}') AS centres
       FROM users u
       JOIN roles r ON r.code = u.role_code
       LEFT JOIN user_centre_access uca ON uca.user_id = u.id
       GROUP BY u.id, r.label
       ORDER BY u.created_at ASC`
    ),
    pool.query(
      `SELECT cr.id, cr.request_type, cr.target_user_id, cr.payload - 'passwordHash' AS safe_payload,
              cr.reason, cr.status, cr.maker_user_id, m.username AS maker_username,
              cr.checker_user_id, c.username AS checker_username, cr.checker_note,
              cr.created_at, cr.decided_at
       FROM admin_change_requests cr
       JOIN users m ON m.id = cr.maker_user_id
       LEFT JOIN users c ON c.id = cr.checker_user_id
       ORDER BY cr.created_at DESC
       LIMIT 100`
    ),
  ]);

  return {
    users: usersRes.rows,
    requests: reqsRes.rows,
  };
}
