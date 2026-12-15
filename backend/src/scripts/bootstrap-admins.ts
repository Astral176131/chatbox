import path from 'node:path';
import { closePools, getOwnerPool } from '../db/pool.js';
import { hashPassword, loadSessionUserById } from '../auth/auth-service.js';
import { decideChangeRequest, initiateCreateUserRequest } from '../auth/maker-checker.js';

/**
 * One-Time Two-Admin Bootstrap + Maker-Checker Provisioning of DEMO Role Accounts (G2-13 & G2-10):
 * - Runs ONLY while `users` table is empty AND `system_bootstrap_lock` has no `INITIAL_ADMINS` lock!
 * - Creates TWO National / System Admins (`admin.maker` and `admin.checker`), logs to append-only `audit_logs`,
 *   and inserts the immutable `INITIAL_ADMINS` lock row.
 * - If `--with-demo-roles` is passed, `admin.maker` initiates and `admin.checker` approves DEMO staff logins
 *   through the real ADM19 Maker-Checker workflow (`initiateCreateUserRequest` -> `decideChangeRequest`) so
 *   every single role in the Stage 1 checklist & evaluation suite can be tested immediately!
 */

export const DEMO_DEFAULT_PASSWORD = 'DemoLogin@2026';

export async function runBootstrap(options: { withDemoRoles?: boolean } = {}): Promise<void> {
  const ownerPool = getOwnerPool();
  const lockCheck = await ownerPool.query("SELECT locked_at FROM system_bootstrap_lock WHERE lock_key = 'INITIAL_ADMINS'");
  const userCountRes = await ownerPool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM users');
  const existingUsers = Number(userCountRes.rows[0].cnt);

  if (lockCheck.rowCount || existingUsers > 0) {
    console.log('[bootstrap:admins] Bootstrap lock already active (two admins already exist; bootstrap is permanently locked per G2-13).');
    return;
  }

  const pwdHash = await hashPassword(DEMO_DEFAULT_PASSWORD);
  const client = await ownerPool.connect();
  let makerId = '';
  let checkerId = '';

  try {
    await client.query('BEGIN');

    const mRes = await client.query<{ id: string }>(
      `INSERT INTO users (username, display_name, password_hash, role_code, national_scope, is_active)
       VALUES ('admin.maker', 'Vikram Rao (National System Admin 1)', $1, 'NATIONAL_SYSTEM_ADMIN', TRUE, TRUE)
       RETURNING id`,
      [pwdHash]
    );
    makerId = mRes.rows[0].id;

    const cRes = await client.query<{ id: string }>(
      `INSERT INTO users (username, display_name, password_hash, role_code, national_scope, is_active)
       VALUES ('admin.checker', 'Meera Nair (National System Admin 2)', $1, 'NATIONAL_SYSTEM_ADMIN', TRUE, TRUE)
       RETURNING id`,
      [pwdHash]
    );
    checkerId = cRes.rows[0].id;

    await client.query(
      `INSERT INTO system_bootstrap_lock (lock_key, details)
       VALUES ('INITIAL_ADMINS', $1::jsonb)`,
      [JSON.stringify({ makerUsername: 'admin.maker', checkerUsername: 'admin.checker' })]
    );

    await client.query(
      `INSERT INTO audit_logs (actor_user_id, approver_user_id, action_area, action_type, target_record, new_value, reason)
       VALUES ($1, $2, 'BOOTSTRAP_G2_13', 'ONE_TIME_TWO_ADMIN_BOOTSTRAP', 'INITIAL_ADMINS', $3::jsonb, 'G2-13 initial two-admin CLI bootstrap and permanent lock')`,
      [
        makerId,
        checkerId,
        JSON.stringify({ adminsCreated: ['admin.maker', 'admin.checker'], locked: true }),
      ]
    );

    await client.query('COMMIT');
    console.log('[bootstrap:admins] Created admin.maker & admin.checker and locked bootstrap permanently.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (options.withDemoRoles) {
    const maker = await loadSessionUserById(makerId);
    const checker = await loadSessionUserById(checkerId);
    if (!maker || !checker) throw new Error('Failed to load bootstrapped admins');

    const demoAccounts = [
      {
        username: 'ho.admin',
        displayName: 'Rajesh Khanna (Head Office)',
        roleCode: 'HEAD_OFFICE' as const,
        nationalScope: true,
        centreCodes: ['NOIDA', 'GURUGRAM', 'DELHI', 'LUCKNOW'],
      },
      {
        username: 'finance.national',
        displayName: 'Sunita Iyer (National Finance)',
        roleCode: 'FINANCE' as const,
        nationalScope: true,
        centreCodes: ['NOIDA', 'GURUGRAM', 'DELHI', 'LUCKNOW'],
      },
      {
        username: 'manager.noida',
        displayName: 'Amit Chauhan (Noida Centre Manager)',
        roleCode: 'CENTRE_MANAGER' as const,
        nationalScope: false,
        centreCodes: ['NOIDA'],
      },
      {
        username: 'cashier.noida',
        displayName: 'Pooja Yadav (Noida Cashier Till-1)',
        roleCode: 'FRONT_OFFICE_CASHIER' as const,
        nationalScope: false,
        centreCodes: ['NOIDA'],
        outletCode: 'FRONT_DESK',
        staffCode: 'STF-NOIDA-CASH1',
      },
      {
        username: 'crm.noida',
        displayName: 'Neha Malhotra (Noida Party Coordinator)',
        roleCode: 'CRM_PARTY_COORDINATOR' as const,
        nationalScope: false,
        centreCodes: ['NOIDA'],
        outletCode: 'PARTY_DESK',
        staffCode: 'STF-NOIDA-CRM1',
      },
      {
        username: 'cafe.noida',
        displayName: 'Karan Verma (Noida Café Staff)',
        roleCode: 'CAFE_STAFF' as const,
        nationalScope: false,
        centreCodes: ['NOIDA'],
        outletCode: 'CAFE_MAIN',
        staffCode: 'STF-NOIDA-CAFE1',
      },
      {
        username: 'activity.noida',
        displayName: 'Rहुल Dev (Noida Activity Staff)',
        roleCode: 'ACTIVITY_STAFF' as const,
        nationalScope: false,
        centreCodes: ['NOIDA'],
        staffCode: 'STF-NOIDA-ACT1',
      },
    ];

    for (const acct of demoAccounts) {
      const { requestId } = await initiateCreateUserRequest(
        maker,
        {
          ...acct,
          initialPasswordPlain: DEMO_DEFAULT_PASSWORD,
        },
        'DEMO role account provisioned via ADM19 maker-checker for Stage 1 verification'
      );
      await decideChangeRequest(checker, requestId, 'APPROVE', 'Verified DEMO role & centre scope');
      console.log(`[bootstrap:admins] Provisioned via Maker-Checker: ${acct.username} (${acct.roleCode})`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('bootstrap-admins.ts')) {
  const withDemo = !process.argv.includes('--admins-only');
  runBootstrap({ withDemoRoles: withDemo })
    .then(() => closePools())
    .catch((err) => {
      console.error('[bootstrap:admins] Error:', err);
      process.exit(1);
    });
}
