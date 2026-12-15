-- BR-53 (2026-12-15): a late shipment (window passed, nothing loaded) is moved by Atlas to the
-- first gap of its dock as long as its window, or to the end of the dock's queue. The window it
-- was agreed with is kept here (null = never moved by Atlas; a manual re-schedule clears it).
ALTER TABLE "shipment" ADD COLUMN "original_window_start" TIMESTAMPTZ(6);
ALTER TABLE "shipment" ADD COLUMN "original_window_end" TIMESTAMPTZ(6);
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_original_window_check"
  CHECK (("original_window_start" IS NULL) = ("original_window_end" IS NULL));
