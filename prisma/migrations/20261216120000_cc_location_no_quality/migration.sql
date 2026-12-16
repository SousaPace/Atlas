-- BR-55 (2026-12-16, owner's decision):
-- 1. Quality is removed from the process: no step requires a QUALITY seal any more and users with
--    role QUALITY are deactivated (history is kept).
-- 2. The forklift no longer records moves in production. Before counting, the Cycle Counter
--    confirms the load is physically at the step (location_confirmed_at); if it is not, a
--    misplacement report blocks counting until ADMIN/SUPERADMIN relocate it or dismiss it.

ALTER TABLE "load_route_step" ADD COLUMN "location_confirmed_at" TIMESTAMPTZ(6);

CREATE TABLE "misplacement_report" (
  "id" UUID NOT NULL,
  "load_id" UUID NOT NULL,
  "expected_step_id" UUID,
  "expected_label" TEXT NOT NULL,
  "reported_step_id" UUID,
  "reported_label" TEXT NOT NULL,
  "note" TEXT,
  "reported_by_id" UUID NOT NULL,
  "reported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_by_id" UUID,
  "resolved_at" TIMESTAMPTZ(6),
  "resolution" TEXT,
  "resolution_note" TEXT,
  CONSTRAINT "misplacement_report_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "misplacement_report_resolution_check"
    CHECK ("resolution" IS NULL OR "resolution" IN ('RELOCATED', 'DISMISSED')),
  CONSTRAINT "misplacement_report_resolved_check"
    CHECK (("resolved_at" IS NULL) = ("resolution" IS NULL))
);
CREATE INDEX "misplacement_report_load_id_idx" ON "misplacement_report"("load_id");
CREATE INDEX "misplacement_report_resolved_at_idx" ON "misplacement_report"("resolved_at");
-- One open report per load.
CREATE UNIQUE INDEX "misplacement_report_one_open" ON "misplacement_report"("load_id")
  WHERE "resolved_at" IS NULL;
ALTER TABLE "misplacement_report" ADD CONSTRAINT "misplacement_report_load_id_fkey"
  FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Step completion: the CYCLE seal is still required (except 42SH000 SHIP, BR-54); QUALITY is not.
CREATE OR REPLACE FUNCTION step_completion_rules() RETURNS trigger AS $$
DECLARE
  is_ship boolean := NEW.process_code_snapshot = '42SH000';
BEGIN
  IF NEW.status = 'COMPLETED' AND OLD.status <> 'COMPLETED' AND NOT is_ship THEN
    IF NOT EXISTS (SELECT 1 FROM seal WHERE route_step_id = NEW.id AND type = 'CYCLE') THEN
      RAISE EXCEPTION 'STEP_RULE: cannot complete step without CYCLE seal' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status IN ('COMPLETED', 'SKIPPED') AND NEW.status <> OLD.status
     AND NOT (is_ship AND OLD.status = 'COMPLETED' AND NEW.status = 'PENDING') THEN
    RAISE EXCEPTION 'STEP_RULE: finished step cannot change status' USING ERRCODE = 'check_violation';
  END IF;
  -- Frozen route: identity of a step never changes.
  IF NEW.load_id <> OLD.load_id OR NEW.position <> OLD.position OR NEW.process_id <> OLD.process_id
     OR NEW.requires_quality_seal <> OLD.requires_quality_seal OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'STEP_RULE: frozen route step cannot be modified' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Loads already at a step have no confirmation yet: the Cycle Counter confirms at the next scan.

UPDATE "app_user" SET "active" = false WHERE "role" = 'QUALITY';
