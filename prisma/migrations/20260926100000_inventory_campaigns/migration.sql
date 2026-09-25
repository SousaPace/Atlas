-- CreateEnum
CREATE TYPE "InventoryCampaignStatus" AS ENUM ('DRAFT', 'COUNTING', 'RECONCILING', 'CLOSED');

-- CreateEnum
CREATE TYPE "InventoryFunction" AS ENUM ('COUNTER', 'AUDITOR', 'VALIDATOR', 'RUNNER', 'TAG_COLLECTOR', 'COORDINATOR');

-- DropForeignKey
ALTER TABLE "blind_count_entry" DROP CONSTRAINT "blind_count_entry_load_id_fkey";

-- DropForeignKey
ALTER TABLE "blind_count_entry" DROP CONSTRAINT "blind_count_entry_session_id_fkey";

-- DropForeignKey
ALTER TABLE "blind_count_session" DROP CONSTRAINT "blind_count_session_section_id_fkey";

-- DropTable
DROP TABLE "blind_count_entry";

-- DropTable
DROP TABLE "blind_count_session";


-- DropEnum
DROP TYPE "BlindCountStatus";

-- CreateTable
CREATE TABLE "inventory_location" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reference_image" TEXT,
    "process_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "inventory_states" "InventoryState"[] DEFAULT ARRAY[]::"InventoryState"[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_location_pkey" PRIMARY KEY ("id")
);

-- Keep existing location rows (dev/mock data) before dropping the old table.
INSERT INTO "inventory_location" ("id", "code", "name", "reference_image", "active", "created_at")
SELECT "id", "code", "name", "reference_image", "active", "created_at" FROM "inventory_section";
DROP TABLE "inventory_section";

-- CreateTable
CREATE TABLE "inventory_campaign" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "notes" TEXT,
    "status" "InventoryCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "counting_started_by_id" UUID,
    "counting_started_at" TIMESTAMPTZ(6),
    "counting_closed_by_id" UUID,
    "counting_closed_at" TIMESTAMPTZ(6),
    "closed_by_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "summary" JSONB,

    CONSTRAINT "inventory_campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_campaign_location" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "validated_by_id" UUID,
    "validated_at" TIMESTAMPTZ(6),
    "validation_note" TEXT,

    CONSTRAINT "inventory_campaign_location_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_assignment" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "campaign_location_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "function" "InventoryFunction" NOT NULL,
    "assigned_by_id" UUID NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_snapshot_line" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "load_code" TEXT NOT NULL,
    "part_number" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "load_version" INTEGER NOT NULL,
    "process_code" TEXT,
    "inventory_state" "InventoryState" NOT NULL,
    "unit_price" DECIMAL(14,4) NOT NULL,
    "taken_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_snapshot_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_count" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "campaign_location_id" UUID NOT NULL,
    "load_id" UUID,
    "scanned_code" TEXT NOT NULL,
    "part_number_note" TEXT,
    "notes" TEXT,
    "counted_qty" INTEGER NOT NULL,
    "system_qty_at_count" INTEGER,
    "load_version_at_count" INTEGER,
    "counted_by_id" UUID NOT NULL,
    "counted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_by_id" UUID,
    "voided_at" TIMESTAMPTZ(6),
    "void_reason" TEXT,

    CONSTRAINT "inventory_count_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_resolution" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "campaign_location_id" UUID NOT NULL,
    "line_key" TEXT NOT NULL,
    "valid_count_id" UUID,
    "physical_qty" INTEGER NOT NULL,
    "note" TEXT NOT NULL,
    "resolved_by_id" UUID NOT NULL,
    "resolved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_resolution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "inventory_location_code_key" ON "inventory_location"("code");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_campaign_location_campaign_id_location_id_key" ON "inventory_campaign_location"("campaign_id", "location_id");

-- CreateIndex
CREATE INDEX "inventory_assignment_user_id_idx" ON "inventory_assignment"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_assignment_campaign_location_id_user_id_function_key" ON "inventory_assignment"("campaign_location_id", "user_id", "function");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_snapshot_line_campaign_id_load_id_key" ON "inventory_snapshot_line"("campaign_id", "load_id");

-- CreateIndex
CREATE INDEX "inventory_count_campaign_id_load_id_idx" ON "inventory_count"("campaign_id", "load_id");

-- CreateIndex
CREATE INDEX "inventory_count_campaign_location_id_idx" ON "inventory_count"("campaign_location_id");

-- CreateIndex
CREATE INDEX "inventory_resolution_campaign_id_line_key_idx" ON "inventory_resolution"("campaign_id", "line_key");

-- AddForeignKey
ALTER TABLE "inventory_campaign_location" ADD CONSTRAINT "inventory_campaign_location_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "inventory_campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_campaign_location" ADD CONSTRAINT "inventory_campaign_location_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "inventory_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_assignment" ADD CONSTRAINT "inventory_assignment_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "inventory_campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_assignment" ADD CONSTRAINT "inventory_assignment_campaign_location_id_fkey" FOREIGN KEY ("campaign_location_id") REFERENCES "inventory_campaign_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_assignment" ADD CONSTRAINT "inventory_assignment_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_snapshot_line" ADD CONSTRAINT "inventory_snapshot_line_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "inventory_campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_snapshot_line" ADD CONSTRAINT "inventory_snapshot_line_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_count" ADD CONSTRAINT "inventory_count_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "inventory_campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_count" ADD CONSTRAINT "inventory_count_campaign_location_id_fkey" FOREIGN KEY ("campaign_location_id") REFERENCES "inventory_campaign_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_count" ADD CONSTRAINT "inventory_count_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_resolution" ADD CONSTRAINT "inventory_resolution_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "inventory_campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_resolution" ADD CONSTRAINT "inventory_resolution_campaign_location_id_fkey" FOREIGN KEY ("campaign_location_id") REFERENCES "inventory_campaign_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ════════════════════════════════════════════════════════════════════
-- Physical inventory integrity (Phase 6)
-- ════════════════════════════════════════════════════════════════════
ALTER TABLE "inventory_count" ADD CONSTRAINT "inventory_count_qty_nonneg" CHECK ("counted_qty" >= 0);
ALTER TABLE "inventory_count" ADD CONSTRAINT "inventory_count_void_consistent"
  CHECK (("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL OR length(btrim(coalesce("void_reason", ''))) > 0));
ALTER TABLE "inventory_resolution" ADD CONSTRAINT "inventory_resolution_qty_nonneg" CHECK ("physical_qty" >= 0);
ALTER TABLE "inventory_resolution" ADD CONSTRAINT "inventory_resolution_note" CHECK (length(btrim("note")) > 0);
ALTER TABLE "inventory_campaign" ADD CONSTRAINT "inventory_campaign_name" CHECK (length(btrim("name")) > 0);

CREATE TRIGGER inventory_snapshot_immutable BEFORE UPDATE OR DELETE ON "inventory_snapshot_line"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER inventory_resolution_immutable BEFORE UPDATE OR DELETE ON "inventory_resolution"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Captures: only while the campaign is COUNTING; never deleted; only a one-time VOID.
CREATE OR REPLACE FUNCTION inventory_count_guard() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: inventory counts cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT status::text INTO st FROM inventory_campaign WHERE id = NEW.campaign_id;
  IF st IS DISTINCT FROM 'COUNTING' THEN
    RAISE EXCEPTION 'INVENTORY_RULE: campaign is % (counting closed)', st USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.voided_at IS NOT NULL THEN
      RAISE EXCEPTION 'IMMUTABLE_ROW: capture already voided' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.counted_qty <> OLD.counted_qty OR NEW.load_id IS DISTINCT FROM OLD.load_id
       OR NEW.scanned_code <> OLD.scanned_code OR NEW.counted_by_id <> OLD.counted_by_id
       OR NEW.counted_at <> OLD.counted_at OR NEW.campaign_location_id <> OLD.campaign_location_id THEN
      RAISE EXCEPTION 'IMMUTABLE_ROW: a capture can only be voided, never edited' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER inventory_count_guard BEFORE INSERT OR UPDATE OR DELETE ON "inventory_count"
  FOR EACH ROW EXECUTE FUNCTION inventory_count_guard();

-- Campaign lifecycle is forward-only; CLOSED campaigns are frozen; campaigns are never deleted.
CREATE OR REPLACE FUNCTION inventory_campaign_guard() RETURNS trigger AS $$
DECLARE
  rank_old int; rank_new int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: campaigns cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: campaign is CLOSED' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  rank_old := array_position(ARRAY['DRAFT','COUNTING','RECONCILING','CLOSED'], OLD.status::text);
  rank_new := array_position(ARRAY['DRAFT','COUNTING','RECONCILING','CLOSED'], NEW.status::text);
  IF rank_new < rank_old OR rank_new > rank_old + 1 THEN
    RAISE EXCEPTION 'INVENTORY_RULE: invalid transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER inventory_campaign_guard BEFORE UPDATE OR DELETE ON "inventory_campaign"
  FOR EACH ROW EXECUTE FUNCTION inventory_campaign_guard();

-- A location is validated once; campaign locations and assignments change only before CLOSED.
CREATE OR REPLACE FUNCTION inventory_campaign_location_guard() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  SELECT status::text INTO st FROM inventory_campaign
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.campaign_id ELSE NEW.campaign_id END;
  IF TG_OP = 'DELETE' AND st <> 'DRAFT' THEN
    RAISE EXCEPTION 'INVENTORY_RULE: locations can only be removed while DRAFT' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.validated_at IS NOT NULL THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: location already validated' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER inventory_campaign_location_guard BEFORE UPDATE OR DELETE ON "inventory_campaign_location"
  FOR EACH ROW EXECUTE FUNCTION inventory_campaign_location_guard();

CREATE OR REPLACE FUNCTION inventory_assignment_guard() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  SELECT status::text INTO st FROM inventory_campaign
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.campaign_id ELSE NEW.campaign_id END;
  IF st = 'CLOSED' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: campaign is CLOSED' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER inventory_assignment_guard BEFORE INSERT OR UPDATE OR DELETE ON "inventory_assignment"
  FOR EACH ROW EXECUTE FUNCTION inventory_assignment_guard();
