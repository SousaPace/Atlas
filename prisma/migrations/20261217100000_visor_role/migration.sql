-- Read-only viewer (2026-12-17): sees maps, production, machines, history, statistics and
-- planning in Argos, which reads this table's users. No Atlas permission (src/domain/permissions.ts).
ALTER TYPE "Role" ADD VALUE 'VISOR';
