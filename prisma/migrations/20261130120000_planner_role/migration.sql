-- Machine planner (2026-11-30): edits the planner in Argos, which reads this table's users.
-- No Atlas permission is assigned to it yet (src/domain/permissions.ts: BUSINESS RULE REQUIRED).
ALTER TYPE "Role" ADD VALUE 'PLANNER';
