-- FG / WIP warehouse, taken over from Argos (2026-12-11, docs/WAREHOUSE.md).
-- Atlas is the only source of truth; Argos reads GET /api/integracion/almacen/v1.

-- CreateEnum
CREATE TYPE "WarehouseBoxKind" AS ENUM ('WIP', 'FG');

-- CreateEnum
CREATE TYPE "WarehouseMovementType" AS ENUM ('IMPORT', 'CREATE', 'EDIT', 'MOVE', 'REMOVE');

-- CreateTable
CREATE TABLE "warehouse_box" (
    "id" UUID NOT NULL,
    "legacy_argos_id" BIGINT,
    "kind" "WarehouseBoxKind" NOT NULL,
    "part_number" TEXT,
    "wip_step_code" TEXT,
    "wip_step_seq" INTEGER,
    "rack" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "position" INTEGER,
    "pieces" INTEGER,
    "added_on" DATE,
    "shop_order" TEXT,
    "shop_order_date" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID,
    "updated_at" TIMESTAMPTZ(6),
    "updated_by_id" UUID,
    "removed_at" TIMESTAMPTZ(6),
    "removed_reason" TEXT,
    "removed_by_id" UUID,

    CONSTRAINT "warehouse_box_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_box_movement" (
    "id" BIGSERIAL NOT NULL,
    "box_id" UUID NOT NULL,
    "type" "WarehouseMovementType" NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "actor_role" "Role",
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,

    CONSTRAINT "warehouse_box_movement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_box_legacy_argos_id_key" ON "warehouse_box"("legacy_argos_id");

-- CreateIndex
CREATE INDEX "warehouse_box_rack_side_position_idx" ON "warehouse_box"("rack", "side", "position");

-- CreateIndex
CREATE INDEX "warehouse_box_part_number_idx" ON "warehouse_box"("part_number");

-- CreateIndex
CREATE INDEX "warehouse_box_movement_box_id_id_idx" ON "warehouse_box_movement"("box_id", "id");

-- CreateIndex
CREATE INDEX "warehouse_box_movement_occurred_at_idx" ON "warehouse_box_movement"("occurred_at");

-- AddForeignKey
ALTER TABLE "warehouse_box_movement" ADD CONSTRAINT "warehouse_box_movement_box_id_fkey" FOREIGN KEY ("box_id") REFERENCES "warehouse_box"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules the capture also checks (src/domain/warehouse/validate.ts); the database is the last line.
ALTER TABLE "warehouse_box"
  ADD CONSTRAINT "warehouse_box_wip_step_only_wip"
    CHECK ("kind" = 'WIP' OR ("wip_step_code" IS NULL AND "wip_step_seq" IS NULL)),
  ADD CONSTRAINT "warehouse_box_position_range"
    CHECK ("position" IS NULL OR "position" BETWEEN 1 AND 30),
  ADD CONSTRAINT "warehouse_box_pieces_range"
    CHECK ("pieces" IS NULL OR "pieces" BETWEEN 1 AND 100000),
  ADD CONSTRAINT "warehouse_box_removed_has_reason"
    CHECK ("removed_at" IS NULL OR length(btrim(coalesce("removed_reason", ''))) > 0);

-- Boxes are never deleted (logical removal); the history is append-only.
CREATE TRIGGER warehouse_box_no_delete BEFORE DELETE ON "warehouse_box"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER warehouse_box_movement_immutable BEFORE UPDATE OR DELETE ON "warehouse_box_movement"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
