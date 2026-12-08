-- Phase 9 (docs/DESIGN.md §13): TRUNCATE bypasses the row-level append-only triggers
-- (forbid_mutation and the *_guard functions), so one statement could wipe the history.
-- It is refused on every table, except in the disposable test databases (name ending in
-- _test or _e2e), whose suites reset themselves with TRUNCATE.
-- Tables added by later migrations must add the same trigger (see §13).

CREATE OR REPLACE FUNCTION forbid_truncate() RETURNS trigger AS $$
BEGIN
  IF current_database() ~ '_(test|e2e)$' THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'TRUNCATE_FORBIDDEN: TRUNCATE on % is not allowed outside test databases', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate()',
      t || '_no_truncate', t);
  END LOOP;
END $$;

-- Login brake (BR-01 hardening): failed attempts are read back from audit_log by user and time,
-- so the lock survives restarts and is shared by every app process.
CREATE INDEX "audit_log_login_attempts_idx" ON "audit_log" ("entity_id", "created_at")
  WHERE "action" IN ('LOGIN_FAILED', 'LOGIN_SUCCESS');
