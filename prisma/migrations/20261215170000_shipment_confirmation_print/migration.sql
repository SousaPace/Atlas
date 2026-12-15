-- BR-52 (2026-12-15): a shipment leaves (SHIPPED) only after every planned load was scanned onto
-- the truck at the dock AND the confirmation sheet was printed. Last print kept here; every print
-- is in audit_log (SHIPMENT_CONFIRMATION_PRINTED).
ALTER TABLE "shipment" ADD COLUMN "confirmation_printed_at" TIMESTAMPTZ(6);
ALTER TABLE "shipment" ADD COLUMN "confirmation_printed_by_id" UUID;
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_confirmation_printed_check"
  CHECK (("confirmation_printed_at" IS NULL) = ("confirmation_printed_by_id" IS NULL));
