-- Fase 8 — Configuración: price history (BR-36), actor role (BR-37), reason catalog (BR-39),
-- targets by shift/process (BR-40), shift schedule versions (BR-41).

-- CreateEnum
CREATE TYPE "PriceStatus" AS ENUM ('ACTIVE', 'SUPERSEDED', 'CANCELLED');
CREATE TYPE "ConfigVersionStatus" AS ENUM ('ACTIVE', 'CANCELLED');
CREATE TYPE "ReasonCategory" AS ENUM ('HOLD', 'REWORK', 'RCV_REJECT', 'LOSS', 'SCRAP');

-- ───────────── Price history (BR-36) ─────────────
CREATE TABLE "product_price" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "unit_price" DECIMAL(14,4) NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "status" "PriceStatus" NOT NULL DEFAULT 'ACTIVE',
    "reason" TEXT,
    "superseded_by_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status_changed_at" TIMESTAMPTZ(6),
    "status_changed_by_id" UUID,
    CONSTRAINT "product_price_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_price_non_negative" CHECK ("unit_price" >= 0)
);
CREATE INDEX "product_price_product_id_effective_from_idx" ON "product_price"("product_id", "effective_from");
-- Never two prices in force at the same instant for one PN.
CREATE UNIQUE INDEX "product_price_one_active_per_instant"
  ON "product_price"("product_id", "effective_from") WHERE "status" = 'ACTIVE';
ALTER TABLE "product_price" ADD CONSTRAINT "product_price_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The existing price becomes the initial record, in force for all existing history.
INSERT INTO "product_price" ("id", "product_id", "unit_price", "effective_from", "reason")
SELECT gen_random_uuid(), "id", "unit_price", '1970-01-01T00:00:00Z', 'Precio inicial (migración)'
  FROM "product";

ALTER TABLE "product" DROP COLUMN "unit_price";

-- Price of a PN at an instant (NULL when none applies).
CREATE OR REPLACE FUNCTION product_price_at(p_product_id UUID, p_at TIMESTAMPTZ) RETURNS NUMERIC AS $$
  SELECT "unit_price" FROM "product_price"
   WHERE "product_id" = p_product_id AND "status" = 'ACTIVE' AND "effective_from" <= p_at
   ORDER BY "effective_from" DESC LIMIT 1
$$ LANGUAGE sql STABLE;

-- History is never deleted; a row only leaves ACTIVE (correction / cancellation), once.
CREATE OR REPLACE FUNCTION product_price_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'product_price rows are never deleted (BR-36)';
  END IF;
  IF OLD.status <> 'ACTIVE' OR NEW.status = 'ACTIVE'
     OR NEW.product_id <> OLD.product_id OR NEW.unit_price <> OLD.unit_price
     OR NEW.effective_from <> OLD.effective_from OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'product_price: only ACTIVE → SUPERSEDED/CANCELLED is allowed (BR-36)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER product_price_guard BEFORE UPDATE OR DELETE ON "product_price"
  FOR EACH ROW EXECUTE FUNCTION product_price_guard();

-- ───────────── Actor role on events (BR-37) ─────────────
ALTER TABLE "load_event" ADD COLUMN "actor_role" "Role";

-- ───────────── Reason catalog (BR-39) ─────────────
CREATE TABLE "reason" (
    "id" UUID NOT NULL,
    "category" "ReasonCategory" NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "reason_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "reason_category_code_key" ON "reason"("category", "code");
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted (deactivate instead)', TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER reason_no_delete BEFORE DELETE ON "reason"
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

ALTER TABLE "hold" ADD COLUMN "reason_id" UUID REFERENCES "reason"("id");
ALTER TABLE "rcv_review" ADD COLUMN "reason_id" UUID REFERENCES "reason"("id");
ALTER TABLE "rework" ADD COLUMN "comment" TEXT, ADD COLUMN "reason_id" UUID REFERENCES "reason"("id");
ALTER TABLE "scrap_record" ADD COLUMN "comment" TEXT, ADD COLUMN "reason_id" UUID REFERENCES "reason"("id");

-- ───────────── Targets by PN / shift / process (BR-40) ─────────────
ALTER TABLE "production_target" ADD COLUMN "created_by_id" UUID,
  ADD COLUMN "process_id" UUID,
  ADD COLUMN "shift_name" TEXT,
  ALTER COLUMN "quantity" DROP NOT NULL;
ALTER TABLE "production_target" ADD CONSTRAINT "production_target_process_id_fkey"
  FOREIGN KEY ("process_id") REFERENCES "process"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_target" ADD CONSTRAINT "production_target_quantity_positive"
  CHECK ("quantity" IS NULL OR "quantity" > 0);
-- One row per series and date: a change is a new row with a later effective_from.
CREATE UNIQUE INDEX "production_target_series_date" ON "production_target" (
  "period",
  coalesce("product_id", '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce("shift_name", ''),
  coalesce("process_id", '00000000-0000-0000-0000-000000000000'::uuid),
  "effective_from");
CREATE TRIGGER production_target_immutable BEFORE UPDATE OR DELETE ON "production_target"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── Shift schedule versions (BR-41) ─────────────
CREATE TABLE "shift_schedule_version" (
    "id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "time_zone" TEXT NOT NULL,
    "shifts" JSONB NOT NULL,
    "note" TEXT,
    "status" "ConfigVersionStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shift_schedule_version_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "shift_schedule_version_one_active_per_day"
  ON "shift_schedule_version"("effective_from") WHERE "status" = 'ACTIVE';
CREATE OR REPLACE FUNCTION shift_schedule_version_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'shift_schedule_version rows are never deleted (BR-41)';
  END IF;
  IF OLD.status <> 'ACTIVE' OR NEW.status <> 'CANCELLED'
     OR NEW.shifts <> OLD.shifts OR NEW.effective_from <> OLD.effective_from
     OR NEW.time_zone <> OLD.time_zone THEN
    RAISE EXCEPTION 'shift_schedule_version: only ACTIVE → CANCELLED is allowed (BR-41)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER shift_schedule_version_guard BEFORE UPDATE OR DELETE ON "shift_schedule_version"
  FOR EACH ROW EXECUTE FUNCTION shift_schedule_version_guard();

-- The schedule configured until now is the first version, in force for all history.
INSERT INTO "shift_schedule_version" ("id", "effective_from", "time_zone", "shifts", "note", "created_by_id")
SELECT gen_random_uuid(), DATE '1970-01-01', "value"->>'timeZone', "value"->'shifts',
       'Horario inicial (migración)', "updated_by_id"
  FROM "system_config" WHERE "key" = 'shifts';
DELETE FROM "system_config" WHERE "key" = 'shifts';
