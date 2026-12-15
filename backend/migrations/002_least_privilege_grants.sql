-- ============================================================================
-- Migration 002: Least-Privilege Privileges for Runtime App Role (G2-1 & ADM26)
-- Executed by migration owner role (`chatbox_owner`).
-- Runtime app role (`chatbox_app`) has:
--   * SELECT ONLY (read-only) on canonical business tables (centres, products,
--     customers, shifts, orders, order_lines, bookings, memberships, inventory,
--     activity_admissions, roles, role_permissions)
--   * INSERT ONLY (append-only, no UPDATE/DELETE) on audit_logs & request_logs
--   * Read/write ONLY on runtime session, user admin maker-checker, and
--     conversation tables
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatbox_app') THEN
    GRANT USAGE ON SCHEMA public TO chatbox_app;

    -- Read-only access to business & RBAC reference tables
    GRANT SELECT ON
      centres,
      products,
      customers,
      shifts,
      orders,
      order_lines,
      bookings,
      memberships,
      inventory,
      activity_admissions,
      roles,
      role_permissions,
      import_batches
    TO chatbox_app;

    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
      centres,
      products,
      customers,
      shifts,
      orders,
      order_lines,
      bookings,
      memberships,
      inventory,
      activity_admissions,
      roles,
      role_permissions
    FROM chatbox_app;

    -- Append-only access to audit_logs and request_logs (no UPDATE or DELETE!)
    GRANT SELECT, INSERT ON audit_logs, request_logs TO chatbox_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs, request_logs FROM chatbox_app;
    GRANT USAGE, SELECT ON SEQUENCE audit_logs_id_seq, request_logs_id_seq TO chatbox_app;

    -- Runtime operational state tables (auth, maker-checker, user-private conversations)
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      sessions,
      conversations,
      conversation_messages
    TO chatbox_app;

    GRANT SELECT, INSERT, UPDATE ON
      users,
      admin_change_requests
    TO chatbox_app;

    GRANT SELECT, INSERT, DELETE ON
      user_centre_access,
      user_channel_access
    TO chatbox_app;

    GRANT SELECT ON system_bootstrap_lock TO chatbox_app;
  END IF;
END
$$;
