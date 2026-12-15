-- BR-47 (2026-12-15): an FG load entering the warehouse is placed in one or more boxes, each
-- linked to the load. Boxes captured before (inventory of 2026-11-27, imported from Argos) keep
-- load_id null: there is no verifiable link for them.
ALTER TABLE "warehouse_box" ADD COLUMN "load_id" UUID;
ALTER TABLE "warehouse_box" ADD CONSTRAINT "warehouse_box_load_id_fkey"
  FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "warehouse_box_load_id_idx" ON "warehouse_box" ("load_id");
