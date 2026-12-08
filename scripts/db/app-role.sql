-- Runtime role for the ATLAS app (docs/DESIGN.md §13). Run as a PostgreSQL superuser, once per
-- database, and again after creating the database from scratch. Idempotent.
--
--   sudo -u postgres psql -v ON_ERROR_STOP=1 \
--     -v db=trazabilidad -v owner=trazabilidad -v app_role=trazabilidad_app \
--     -v app_password='<random password>' -f scripts/db/app-role.sql
--
-- `owner` keeps running migrations (MIGRATE_DATABASE_URL). The app connects as `app_role`
-- (DATABASE_URL), which can read and write rows but can NOT: TRUNCATE, create/alter/drop tables,
-- disable triggers, or update/delete the append-only history (audit_log, load_event,
-- catalog_import). Without app_password the role is not created/changed, only the grants.

\set ON_ERROR_STOP on

SELECT :'app_role' = :'owner' AS same_role \gset
\if :same_role
\echo 'app_role must differ from owner (the owner keeps its privileges to run migrations).'
\quit
\endif

\if :{?app_password}
SELECT format('CREATE ROLE %I LOGIN', :'app_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec
SELECT format(
  'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'app_role', :'app_password') \gexec
\endif

\connect :db

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db', :'app_role') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_role') \gexec
SELECT format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', :'app_role') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_role') \gexec
SELECT format('REVOKE ALL ON TABLE _prisma_migrations FROM %I', :'app_role') \gexec
SELECT format('REVOKE UPDATE, DELETE ON TABLE audit_log, load_event, catalog_import FROM %I', :'app_role') \gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_role') \gexec
-- Tables and sequences created by future migrations (run by the owner) get the same grants.
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'owner', :'app_role') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', :'owner', :'app_role') \gexec
