-- Real catalog import (docs/DESIGN.md BR-05 revised, BR-44..BR-47).

CREATE TYPE "DataReviewStatus" AS ENUM ('OK', 'REVIEW');
CREATE TYPE "StepClass" AS ENUM ('OPERATIONAL', 'SYSTEM', 'REVIEW_REQUIRED');
CREATE TYPE "CatalogImportMode" AS ENUM ('DRY_RUN', 'APPLY');
CREATE TYPE "CatalogImportResult" AS ENUM ('OK', 'WARNINGS', 'ERRORS');

-- ───────────── Route steps: order vs routing_seq, Quality per STEP ─────────────
ALTER TABLE "product_route_step"
  ADD COLUMN "routing_seq" INTEGER,
  ADD COLUMN "requires_quality_seal" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "step_class" "StepClass" NOT NULL DEFAULT 'OPERATIONAL';

-- Keep the behavior of existing master routes: the flag that lived on the operation moves to
-- each step that uses it. One-off data move; the immutability trigger is suspended only here.
ALTER TABLE "product_route_step" DISABLE TRIGGER product_route_step_immutable;
UPDATE "product_route_step" s SET "requires_quality_seal" = p."requires_quality_seal"
  FROM "process" p WHERE p."id" = s."process_id" AND p."requires_quality_seal";
ALTER TABLE "product_route_step" ENABLE TRIGGER product_route_step_immutable;

ALTER TABLE "load_route_step"
  ADD COLUMN "routing_seq_snapshot" INTEGER,
  ADD COLUMN "step_class_snapshot" "StepClass" NOT NULL DEFAULT 'OPERATIONAL';

-- ───────────── Operations and products: unknown source data stays NULL ─────────────
ALTER TABLE "process" DROP COLUMN "requires_quality_seal",
  ADD COLUMN "department" INTEGER,
  ADD COLUMN "data_review_status" "DataReviewStatus" NOT NULL DEFAULT 'OK',
  ADD COLUMN "data_review_notes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "source_metadata" JSONB,
  ALTER COLUMN "name" DROP NOT NULL;

ALTER TABLE "product"
  ADD COLUMN "data_review_status" "DataReviewStatus" NOT NULL DEFAULT 'OK',
  ADD COLUMN "data_review_notes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ALTER COLUMN "description" DROP NOT NULL;

-- Unknown price is NULL, never 0 (D9).
ALTER TABLE "inventory_snapshot_line" ALTER COLUMN "unit_price" DROP NOT NULL;

-- ───────────── Import runs ─────────────
CREATE TABLE "catalog_import" (
    "id" UUID NOT NULL,
    "source_file" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mode" "CatalogImportMode" NOT NULL,
    "result" "CatalogImportResult" NOT NULL,
    "run_by" TEXT NOT NULL,
    "data_mode" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "finished_at" TIMESTAMPTZ(6) NOT NULL,
    "counts" JSONB NOT NULL,
    "warnings" JSONB NOT NULL,
    "errors" JSONB NOT NULL,
    "report" JSONB NOT NULL,
    CONSTRAINT "catalog_import_pkey" PRIMARY KEY ("id")
);
CREATE TRIGGER catalog_import_immutable BEFORE UPDATE OR DELETE ON "catalog_import"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
