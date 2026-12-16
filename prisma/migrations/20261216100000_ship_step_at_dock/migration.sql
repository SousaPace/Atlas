-- BR-54 (2026-12-16, owner's decision): 42SH000 SHIP (FINISH) is not a production step. It is
-- fulfilled when the load's box is scanned onto the truck at the dock (no CC / Quality seal), and
-- it reopens if that box comes off the truck before the shipment leaves. Every other step keeps
-- the original rules.
CREATE OR REPLACE FUNCTION step_completion_rules() RETURNS trigger AS $$
DECLARE
  is_ship boolean := NEW.process_code_snapshot = '42SH000';
BEGIN
  IF NEW.status = 'COMPLETED' AND OLD.status <> 'COMPLETED' AND NOT is_ship THEN
    IF NOT EXISTS (SELECT 1 FROM seal WHERE route_step_id = NEW.id AND type = 'CYCLE') THEN
      RAISE EXCEPTION 'STEP_RULE: cannot complete step without CYCLE seal' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.requires_quality_seal
       AND NOT EXISTS (SELECT 1 FROM seal WHERE route_step_id = NEW.id AND type = 'QUALITY') THEN
      RAISE EXCEPTION 'STEP_RULE: cannot complete step without QUALITY seal' USING ERRCODE = 'check_violation';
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
