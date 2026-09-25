-- CreateEnum
CREATE TYPE "HoldResolution" AS ENUM ('RELEASED', 'SCRAP', 'RETURN_RESTOCK');

-- AlterEnum
ALTER TYPE "ShipmentStatus" ADD VALUE 'CANCELLED';

-- DropForeignKey
ALTER TABLE "customer_return" DROP CONSTRAINT "customer_return_resulting_load_id_fkey";

-- AlterTable
ALTER TABLE "customer_return" ADD COLUMN     "original_load_id" UUID NOT NULL,
ADD COLUMN     "resolution_note" TEXT,
ADD COLUMN     "resolved_by_id" UUID,
ALTER COLUMN "resulting_load_id" SET NOT NULL;

-- AlterTable
ALTER TABLE "hold" ADD COLUMN     "release_resolution" "HoldResolution";

-- AlterTable
ALTER TABLE "rework" ADD COLUMN     "administrative" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "parent_load_id" UUID,
ADD COLUMN     "return_to_position" INTEGER NOT NULL;

-- AlterTable
ALTER TABLE "scrap_record" ADD COLUMN     "event_id" BIGINT NOT NULL,
ADD COLUMN     "hold_id" UUID,
ADD COLUMN     "location" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "shipment" ADD COLUMN     "cancelled_at" TIMESTAMPTZ(6),
ADD COLUMN     "cancelled_by_id" UUID,
ADD COLUMN     "shipped_by_id" UUID;

-- AlterTable
ALTER TABLE "shipment_item" ADD COLUMN     "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "added_by_id" UUID NOT NULL,
ALTER COLUMN "unit_price_snapshot" DROP NOT NULL,
ALTER COLUMN "value_snapshot" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "customer_return_resulting_load_id_key" ON "customer_return"("resulting_load_id");

-- CreateIndex
CREATE INDEX "customer_return_original_load_id_idx" ON "customer_return"("original_load_id");

-- CreateIndex
CREATE INDEX "rework_parent_load_id_idx" ON "rework"("parent_load_id");

-- CreateIndex
CREATE UNIQUE INDEX "scrap_record_event_id_key" ON "scrap_record"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_item_shipment_id_load_id_key" ON "shipment_item"("shipment_id", "load_id");

-- AddForeignKey
ALTER TABLE "rework" ADD CONSTRAINT "rework_parent_load_id_fkey" FOREIGN KEY ("parent_load_id") REFERENCES "load"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrap_record" ADD CONSTRAINT "scrap_record_hold_id_fkey" FOREIGN KEY ("hold_id") REFERENCES "hold"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrap_record" ADD CONSTRAINT "scrap_record_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "load_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_return" ADD CONSTRAINT "customer_return_original_load_id_fkey" FOREIGN KEY ("original_load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_return" ADD CONSTRAINT "customer_return_resulting_load_id_fkey" FOREIGN KEY ("resulting_load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ════════════════════════════════════════════════════════════════════
-- Manual integrity rules for phase 5
-- ════════════════════════════════════════════════════════════════════

-- Load codes: LOAD-000001, rework children LOAD-000001-R1 (-R1-R2 …), returns RETURN-LOAD-000001-R1.
ALTER TABLE "load" DROP CONSTRAINT "load_code_format";
ALTER TABLE "load" ADD CONSTRAINT "load_code_format"
  CHECK ("code" ~ '^(RETURN-)?LOAD-[0-9]{6,}(-R[0-9]+)*$');

CREATE SEQUENCE "shipment_number_seq" START 1;

ALTER TABLE "shipment" ADD CONSTRAINT "shipment_number_format" CHECK ("number" ~ '^SHP-[0-9]{6,}$');
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_shipped_consistent"
  CHECK (("status" = 'SHIPPED') = ("shipped_at" IS NOT NULL));
ALTER TABLE "rework" ADD CONSTRAINT "rework_reason_not_blank" CHECK (length(btrim("reason")) > 0);
ALTER TABLE "scrap_record" ADD CONSTRAINT "scrap_reason_not_blank" CHECK (length(btrim("reason")) > 0);

-- Scrap records are append-only (the old trigger already covers UPDATE/DELETE).

-- Shipments: never deleted; once SHIPPED (FOB, BR-24) or CANCELLED they are frozen.
CREATE OR REPLACE FUNCTION shipment_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: shipments cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: shipment % is % and cannot change', OLD.number, OLD.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER shipment_guard BEFORE UPDATE OR DELETE ON "shipment"
  FOR EACH ROW EXECUTE FUNCTION shipment_guard();

-- Shipment items can only change while their shipment is a DRAFT.
CREATE OR REPLACE FUNCTION shipment_item_guard() RETURNS trigger AS $$
DECLARE
  st text;
BEGIN
  SELECT status::text INTO st FROM shipment
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.shipment_id ELSE NEW.shipment_id END;
  IF st IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: items of a % shipment cannot change', st
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER shipment_item_guard BEFORE INSERT OR UPDATE OR DELETE ON "shipment_item"
  FOR EACH ROW EXECUTE FUNCTION shipment_item_guard();

-- Returns: only against SHIPPED items, and never more than was shipped (partial returns add up).
CREATE OR REPLACE FUNCTION customer_return_insert_rules() RETURNS trigger AS $$
DECLARE
  shipped int;
  st text;
  already int;
BEGIN
  SELECT si.quantity, s.status::text INTO shipped, st
    FROM shipment_item si JOIN shipment s ON s.id = si.shipment_id
   WHERE si.id = NEW.shipment_item_id
   FOR UPDATE OF si;
  IF st IS DISTINCT FROM 'SHIPPED' THEN
    RAISE EXCEPTION 'RETURN_RULE: only shipped items can be returned' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(quantity), 0) INTO already FROM customer_return WHERE shipment_item_id = NEW.shipment_item_id;
  IF already + NEW.quantity > shipped THEN
    RAISE EXCEPTION 'RETURN_RULE: returned % + % exceeds shipped %', already, NEW.quantity, shipped
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER customer_return_insert_rules BEFORE INSERT ON "customer_return"
  FOR EACH ROW EXECUTE FUNCTION customer_return_insert_rules();

-- Returns: never deleted; the disposition is decided exactly once.
CREATE OR REPLACE FUNCTION customer_return_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: returns cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.resolution <> 'PENDING' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: return already dispositioned' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.quantity <> OLD.quantity OR NEW.shipment_item_id <> OLD.shipment_item_id
     OR NEW.original_load_id <> OLD.original_load_id OR NEW.resulting_load_id <> OLD.resulting_load_id
     OR NEW.reason <> OLD.reason OR NEW.created_by_id <> OLD.created_by_id THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: only the disposition of a return may change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER customer_return_guard BEFORE UPDATE OR DELETE ON "customer_return"
  FOR EACH ROW EXECUTE FUNCTION customer_return_guard();

-- Reworks are never deleted; their identity never changes.
CREATE OR REPLACE FUNCTION rework_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: reworks cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.load_id <> OLD.load_id OR NEW.quantity <> OLD.quantity OR NEW.reason <> OLD.reason
     OR NEW.return_to_position <> OLD.return_to_position OR NEW.requested_by_id <> OLD.requested_by_id
     OR NEW.parent_load_id IS DISTINCT FROM OLD.parent_load_id THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: rework identity cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rework_guard BEFORE UPDATE OR DELETE ON "rework"
  FOR EACH ROW EXECUTE FUNCTION rework_guard();

-- Hold release fields are set once; the resolution travels with the release.
ALTER TABLE "hold" ADD CONSTRAINT "hold_resolution_consistent"
  CHECK (("released_at" IS NULL) = ("release_resolution" IS NULL) OR "released_at" IS NOT NULL);
