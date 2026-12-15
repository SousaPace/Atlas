-- BR-50 (2026-12-15): a shipment is scheduled at a dock with an attention window (the truck is
-- attended from window_start to window_end; window_start is the shipment's time). All optional:
-- shipments created before stay unscheduled.
ALTER TABLE "shipment" ADD COLUMN "dock" INTEGER;
ALTER TABLE "shipment" ADD COLUMN "window_start" TIMESTAMPTZ(6);
ALTER TABLE "shipment" ADD COLUMN "window_end" TIMESTAMPTZ(6);
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_dock_check" CHECK ("dock" IS NULL OR "dock" >= 1);
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_window_check"
  CHECK (("window_start" IS NULL) = ("window_end" IS NULL) AND ("window_end" IS NULL OR "window_end" > "window_start"));
CREATE INDEX "shipment_window_start_idx" ON "shipment" ("window_start");
