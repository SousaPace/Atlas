-- BR-23: a load with 0 pieces is terminal (DEPLETED or CLOSED), never deleted.
-- Separate migration: a new enum value cannot be used in the transaction that adds it.
ALTER TABLE "load" ADD CONSTRAINT "load_zero_is_terminal"
  CHECK ("quantity" > 0 OR "workflow_state" IN ('DEPLETED', 'CLOSED'));
ALTER TABLE "load" ADD CONSTRAINT "load_depleted_is_zero"
  CHECK ("workflow_state" <> 'DEPLETED' OR "quantity" = 0);
