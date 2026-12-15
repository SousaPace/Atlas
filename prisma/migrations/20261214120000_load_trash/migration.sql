-- BR-45 (2026-12-14): load trash. ADMIN/SUPERADMIN send a load WITHOUT activity (only created,
-- ticket printed) to the trash with their password; it can be restored during 7 days, then it is
-- purged (deleted for good). Only one audit_log line survives the purge.
--
-- Loads, their frozen steps and their events are still undeletable, EXCEPT inside a purge
-- transaction (SET LOCAL atlas.purge_load_id = '<load id>') of a load that is in the trash and
-- whose events are only creation / ticket / trash / restore. Any other activity row (seal, hold,
-- scrap, lineage, shipment, inventory count…) keeps its FK and blocks the delete.

ALTER TABLE "load" ADD COLUMN "trashed_at" TIMESTAMPTZ(6);
ALTER TABLE "load" ADD COLUMN "trashed_by_id" UUID;
ALTER TABLE "load" ADD COLUMN "trash_reason" TEXT;
ALTER TABLE "load" ADD CONSTRAINT "load_trash_complete"
  CHECK (("trashed_at" IS NULL) = ("trashed_by_id" IS NULL)
     AND ("trashed_at" IS NULL) = ("trash_reason" IS NULL));
CREATE INDEX "load_trashed_at_idx" ON "load" ("trashed_at") WHERE "trashed_at" IS NOT NULL;

CREATE OR REPLACE FUNCTION load_purge_guard() RETURNS trigger AS $$
DECLARE
  target text := current_setting('atlas.purge_load_id', true);
  lid uuid;
BEGIN
  -- IF, not CASE: a CASE expression would resolve OLD.load_id on the load table too.
  IF TG_TABLE_NAME = 'load' THEN
    lid := OLD.id;
  ELSE
    lid := OLD.load_id;
  END IF;
  IF target IS NULL OR target = '' OR target <> lid::text THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: DELETE on % is not allowed (append-only table)', TG_TABLE_NAME
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "load" WHERE id = lid AND trashed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'TRASH_RULE: load % is not in the trash', lid
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- Nested IF: OLD.type only exists on load_event.
  IF TG_TABLE_NAME = 'load_event' THEN
    IF OLD.type NOT IN
       ('LOAD_CREATED', 'SHOP_ORDER_PN_DIFFERS', 'TICKET_PRINTED', 'LOAD_TRASHED', 'LOAD_RESTORED') THEN
      RAISE EXCEPTION 'TRASH_RULE: load % has activity (%); it cannot be purged', lid, OLD.type
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- load_event: UPDATE stays forbidden; DELETE only through the purge guard.
DROP TRIGGER load_event_immutable ON "load_event";
CREATE TRIGGER load_event_immutable BEFORE UPDATE ON "load_event"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER load_event_purge_only BEFORE DELETE ON "load_event"
  FOR EACH ROW EXECUTE FUNCTION load_purge_guard();

DROP TRIGGER load_route_step_no_delete ON "load_route_step";
CREATE TRIGGER load_route_step_purge_only BEFORE DELETE ON "load_route_step"
  FOR EACH ROW EXECUTE FUNCTION load_purge_guard();

DROP TRIGGER load_no_delete ON "load";
CREATE TRIGGER load_purge_only BEFORE DELETE ON "load"
  FOR EACH ROW EXECUTE FUNCTION load_purge_guard();

-- A load in the trash accepts no new event except its restore.
CREATE OR REPLACE FUNCTION load_event_trash_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.type <> 'LOAD_RESTORED'
     AND EXISTS (SELECT 1 FROM "load" WHERE id = NEW.load_id AND trashed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'TRASH_RULE: load % is in the trash', NEW.load_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER load_event_trash_guard BEFORE INSERT ON "load_event"
  FOR EACH ROW EXECUTE FUNCTION load_event_trash_guard();
