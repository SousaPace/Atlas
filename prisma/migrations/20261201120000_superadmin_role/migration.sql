-- Superadmin (2026-12-01): every action in Argos, which reads this table's users.
-- No Atlas permission is assigned to it yet (src/domain/permissions.ts: BUSINESS RULE REQUIRED).
ALTER TYPE "Role" ADD VALUE 'SUPERADMIN';
