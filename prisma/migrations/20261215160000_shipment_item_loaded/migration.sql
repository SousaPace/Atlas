-- BR-52 (2026-12-15): at the dock each planned load is scanned as it goes onto the truck; the
-- dock TV ticks it off. Null = not loaded yet.
ALTER TABLE "shipment_item" ADD COLUMN "loaded_at" TIMESTAMPTZ(6);
ALTER TABLE "shipment_item" ADD COLUMN "loaded_by_id" UUID;
ALTER TABLE "shipment_item" ADD CONSTRAINT "shipment_item_loaded_check"
  CHECK (("loaded_at" IS NULL) = ("loaded_by_id" IS NULL));
