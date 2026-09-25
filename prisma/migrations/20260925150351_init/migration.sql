-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'CYCLE_COUNTER', 'QUALITY', 'FORKLIFT', 'WAREHOUSE', 'RCV');

-- CreateEnum
CREATE TYPE "WorkflowState" AS ENUM ('IN_PROCESS', 'WAITING', 'ROUTE_COMPLETED', 'CLOSED');

-- CreateEnum
CREATE TYPE "QualityState" AS ENUM ('OK', 'HOLD', 'REWORK', 'SCRAP');

-- CreateEnum
CREATE TYPE "InventoryState" AS ENUM ('PRODUCTION', 'PRE_WAREHOUSE', 'WAREHOUSE', 'OUT');

-- CreateEnum
CREATE TYPE "ShipmentState" AS ENUM ('NOT_SHIPPED', 'PARTIALLY_SHIPPED', 'SHIPPED');

-- CreateEnum
CREATE TYPE "StepKind" AS ENUM ('NORMAL', 'REWORK');

-- CreateEnum
CREATE TYPE "StepStatus" AS ENUM ('PENDING', 'IN_PROCESS', 'COMPLETED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "SealType" AS ENUM ('CYCLE', 'QUALITY');

-- CreateEnum
CREATE TYPE "DiscrepancyStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "LineageKind" AS ENUM ('MERGE', 'SPLIT', 'RETURN');

-- CreateEnum
CREATE TYPE "ShopOrderSource" AS ENUM ('MANUAL', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('DRAFT', 'SHIPPED');

-- CreateEnum
CREATE TYPE "ReturnReason" AS ENUM ('RMA', 'PHYSICAL_EXCHANGE', 'OTHER');

-- CreateEnum
CREATE TYPE "ReturnResolution" AS ENUM ('PENDING', 'SCRAP', 'RESTOCK');

-- CreateEnum
CREATE TYPE "ReworkStatus" AS ENUM ('REQUESTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BlindCountStatus" AS ENUM ('OPEN', 'CLOSED', 'RECONCILED');

-- CreateEnum
CREATE TYPE "TargetPeriod" AS ENUM ('DAY', 'WEEK', 'MONTH');

-- CreateTable
CREATE TABLE "app_user" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "app_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "user_agent" TEXT,
    "ip" TEXT,

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "process" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "target_minutes" INTEGER,
    "requires_quality_seal" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "process_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product" (
    "id" UUID NOT NULL,
    "part_number" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "unit_price" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_route_version" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "is_current" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_route_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_route_step" (
    "id" UUID NOT NULL,
    "route_version_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "process_id" UUID NOT NULL,

    CONSTRAINT "product_route_step_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_order" (
    "id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "product_id" UUID NOT NULL,
    "planned_qty" INTEGER,
    "source" "ShopOrderSource" NOT NULL DEFAULT 'MANUAL',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_section" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reference_image" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_section_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "production_target" (
    "id" UUID NOT NULL,
    "period" "TargetPeriod" NOT NULL,
    "product_id" UUID,
    "quantity" INTEGER NOT NULL,
    "effective_from" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "production_target_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_config" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "system_config_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "load" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "shop_order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "route_version_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "current_step_id" UUID,
    "workflow_state" "WorkflowState" NOT NULL DEFAULT 'IN_PROCESS',
    "quality_state" "QualityState" NOT NULL DEFAULT 'OK',
    "inventory_state" "InventoryState" NOT NULL DEFAULT 'PRODUCTION',
    "shipment_state" "ShipmentState" NOT NULL DEFAULT 'NOT_SHIPPED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "load_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "load_route_step" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "process_id" UUID NOT NULL,
    "process_code_snapshot" TEXT NOT NULL,
    "process_name_snapshot" TEXT NOT NULL,
    "requires_quality_seal" BOOLEAN NOT NULL,
    "target_minutes_snapshot" INTEGER,
    "kind" "StepKind" NOT NULL DEFAULT 'NORMAL',
    "rework_id" UUID,
    "status" "StepStatus" NOT NULL DEFAULT 'PENDING',
    "arrived_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "load_route_step_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seal" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "route_step_id" UUID NOT NULL,
    "type" "SealType" NOT NULL,
    "user_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "event_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quantity_discrepancy" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "route_step_id" UUID,
    "previous_qty" INTEGER NOT NULL,
    "proposed_qty" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "DiscrepancyStatus" NOT NULL DEFAULT 'PENDING',
    "requested_by_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_by_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "resolution_note" TEXT,

    CONSTRAINT "quantity_discrepancy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hold" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "route_step_id" UUID,
    "location_snapshot" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "comment" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_by_id" UUID,
    "released_at" TIMESTAMPTZ(6),
    "release_comment" TEXT,

    CONSTRAINT "hold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rcv_approval" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "comment" TEXT,
    "event_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rcv_approval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rework" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "return_to_process_id" UUID NOT NULL,
    "status" "ReworkStatus" NOT NULL DEFAULT 'REQUESTED',
    "requested_by_id" UUID NOT NULL,
    "authorized_by_id" UUID,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "rework_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scrap_record" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "route_step_id" UUID,
    "quantity" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scrap_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "load_lineage" (
    "id" UUID NOT NULL,
    "parent_load_id" UUID NOT NULL,
    "child_load_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "kind" "LineageKind" NOT NULL,
    "child_revision" INTEGER NOT NULL,
    "event_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "load_lineage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment" (
    "id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "customer" TEXT,
    "status" "ShipmentStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "shipped_at" TIMESTAMPTZ(6),

    CONSTRAINT "shipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_item" (
    "id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "load_code_snapshot" TEXT NOT NULL,
    "part_number_snapshot" TEXT NOT NULL,
    "shop_order_snapshot" TEXT NOT NULL,
    "unit_price_snapshot" DECIMAL(14,4) NOT NULL,
    "value_snapshot" DECIMAL(16,4) NOT NULL,

    CONSTRAINT "shipment_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_return" (
    "id" UUID NOT NULL,
    "shipment_item_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" "ReturnReason" NOT NULL,
    "resolution" "ReturnResolution" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "resulting_load_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "customer_return_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blind_count_session" (
    "id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "status" "BlindCountStatus" NOT NULL DEFAULT 'OPEN',
    "opened_by_id" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_by_id" UUID,
    "closed_at" TIMESTAMPTZ(6),

    CONSTRAINT "blind_count_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blind_count_entry" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "load_id" UUID,
    "scanned_code" TEXT NOT NULL,
    "counted_qty" INTEGER NOT NULL,
    "system_qty_snapshot" INTEGER,
    "counted_by_id" UUID NOT NULL,
    "counted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blind_count_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "load_event" (
    "id" BIGSERIAL NOT NULL,
    "load_id" UUID NOT NULL,
    "load_version" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID NOT NULL,
    "route_step_id" UUID,
    "payload" JSONB NOT NULL,
    "client_action_id" UUID,

    CONSTRAINT "load_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB,
    "client_action_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_action" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "action_type" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "result" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_action_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_user_username_key" ON "app_user"("username");

-- CreateIndex
CREATE UNIQUE INDEX "session_token_hash_key" ON "session"("token_hash");

-- CreateIndex
CREATE INDEX "session_user_id_idx" ON "session"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "process_code_key" ON "process"("code");

-- CreateIndex
CREATE UNIQUE INDEX "product_part_number_key" ON "product"("part_number");

-- CreateIndex
CREATE UNIQUE INDEX "product_route_version_product_id_version_key" ON "product_route_version"("product_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "product_route_step_route_version_id_sequence_key" ON "product_route_step"("route_version_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "shop_order_number_key" ON "shop_order"("number");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_section_code_key" ON "inventory_section"("code");

-- CreateIndex
CREATE UNIQUE INDEX "load_code_key" ON "load"("code");

-- CreateIndex
CREATE UNIQUE INDEX "load_current_step_id_key" ON "load"("current_step_id");

-- CreateIndex
CREATE INDEX "load_product_id_idx" ON "load"("product_id");

-- CreateIndex
CREATE INDEX "load_shop_order_id_idx" ON "load"("shop_order_id");

-- CreateIndex
CREATE INDEX "load_workflow_state_inventory_state_idx" ON "load"("workflow_state", "inventory_state");

-- CreateIndex
CREATE UNIQUE INDEX "load_route_step_load_id_position_key" ON "load_route_step"("load_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "seal_event_id_key" ON "seal"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "seal_route_step_id_type_key" ON "seal"("route_step_id", "type");

-- CreateIndex
CREATE INDEX "quantity_discrepancy_load_id_idx" ON "quantity_discrepancy"("load_id");

-- CreateIndex
CREATE INDEX "hold_load_id_idx" ON "hold"("load_id");

-- CreateIndex
CREATE UNIQUE INDEX "rcv_approval_event_id_key" ON "rcv_approval"("event_id");

-- CreateIndex
CREATE INDEX "rcv_approval_load_id_idx" ON "rcv_approval"("load_id");

-- CreateIndex
CREATE INDEX "rework_load_id_idx" ON "rework"("load_id");

-- CreateIndex
CREATE INDEX "scrap_record_load_id_idx" ON "scrap_record"("load_id");

-- CreateIndex
CREATE INDEX "load_lineage_parent_load_id_idx" ON "load_lineage"("parent_load_id");

-- CreateIndex
CREATE INDEX "load_lineage_child_load_id_idx" ON "load_lineage"("child_load_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_number_key" ON "shipment"("number");

-- CreateIndex
CREATE INDEX "shipment_item_load_id_idx" ON "shipment_item"("load_id");

-- CreateIndex
CREATE INDEX "customer_return_shipment_item_id_idx" ON "customer_return"("shipment_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "blind_count_entry_session_id_scanned_code_key" ON "blind_count_entry"("session_id", "scanned_code");

-- CreateIndex
CREATE INDEX "load_event_load_id_id_idx" ON "load_event"("load_id", "id");

-- CreateIndex
CREATE INDEX "load_event_type_occurred_at_idx" ON "load_event"("type", "occurred_at");

-- CreateIndex
CREATE INDEX "load_event_occurred_at_idx" ON "load_event"("occurred_at");

-- CreateIndex
CREATE INDEX "audit_log_entity_type_entity_id_idx" ON "audit_log"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_log_created_at_idx" ON "audit_log"("created_at");

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_route_version" ADD CONSTRAINT "product_route_version_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_route_step" ADD CONSTRAINT "product_route_step_route_version_id_fkey" FOREIGN KEY ("route_version_id") REFERENCES "product_route_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_route_step" ADD CONSTRAINT "product_route_step_process_id_fkey" FOREIGN KEY ("process_id") REFERENCES "process"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_order" ADD CONSTRAINT "shop_order_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "production_target" ADD CONSTRAINT "production_target_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load" ADD CONSTRAINT "load_shop_order_id_fkey" FOREIGN KEY ("shop_order_id") REFERENCES "shop_order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load" ADD CONSTRAINT "load_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load" ADD CONSTRAINT "load_route_version_id_fkey" FOREIGN KEY ("route_version_id") REFERENCES "product_route_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load" ADD CONSTRAINT "load_current_step_id_fkey" FOREIGN KEY ("current_step_id") REFERENCES "load_route_step"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load_route_step" ADD CONSTRAINT "load_route_step_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load_route_step" ADD CONSTRAINT "load_route_step_process_id_fkey" FOREIGN KEY ("process_id") REFERENCES "process"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load_route_step" ADD CONSTRAINT "load_route_step_rework_id_fkey" FOREIGN KEY ("rework_id") REFERENCES "rework"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seal" ADD CONSTRAINT "seal_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seal" ADD CONSTRAINT "seal_route_step_id_fkey" FOREIGN KEY ("route_step_id") REFERENCES "load_route_step"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seal" ADD CONSTRAINT "seal_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "load_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quantity_discrepancy" ADD CONSTRAINT "quantity_discrepancy_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quantity_discrepancy" ADD CONSTRAINT "quantity_discrepancy_route_step_id_fkey" FOREIGN KEY ("route_step_id") REFERENCES "load_route_step"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_route_step_id_fkey" FOREIGN KEY ("route_step_id") REFERENCES "load_route_step"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rcv_approval" ADD CONSTRAINT "rcv_approval_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rcv_approval" ADD CONSTRAINT "rcv_approval_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "load_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rework" ADD CONSTRAINT "rework_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrap_record" ADD CONSTRAINT "scrap_record_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrap_record" ADD CONSTRAINT "scrap_record_route_step_id_fkey" FOREIGN KEY ("route_step_id") REFERENCES "load_route_step"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load_lineage" ADD CONSTRAINT "load_lineage_parent_load_id_fkey" FOREIGN KEY ("parent_load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load_lineage" ADD CONSTRAINT "load_lineage_child_load_id_fkey" FOREIGN KEY ("child_load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_item" ADD CONSTRAINT "shipment_item_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_item" ADD CONSTRAINT "shipment_item_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_return" ADD CONSTRAINT "customer_return_shipment_item_id_fkey" FOREIGN KEY ("shipment_item_id") REFERENCES "shipment_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_return" ADD CONSTRAINT "customer_return_resulting_load_id_fkey" FOREIGN KEY ("resulting_load_id") REFERENCES "load"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blind_count_session" ADD CONSTRAINT "blind_count_session_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "inventory_section"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blind_count_entry" ADD CONSTRAINT "blind_count_entry_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "blind_count_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blind_count_entry" ADD CONSTRAINT "blind_count_entry_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load_event" ADD CONSTRAINT "load_event_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ════════════════════════════════════════════════════════════════════
-- Manual integrity rules (not expressible in Prisma schema)
-- ════════════════════════════════════════════════════════════════════

-- Load code sequence: LOAD-000001, LOAD-000002, ...
CREATE SEQUENCE "load_code_seq" START 1;

-- ── CHECK constraints ──
ALTER TABLE "load" ADD CONSTRAINT "load_quantity_nonneg" CHECK ("quantity" >= 0);
ALTER TABLE "load" ADD CONSTRAINT "load_version_positive" CHECK ("version" >= 1);
ALTER TABLE "load" ADD CONSTRAINT "load_code_format" CHECK ("code" ~ '^LOAD-[0-9]{6,}$');
ALTER TABLE "seal" ADD CONSTRAINT "seal_quantity_nonneg" CHECK ("quantity" >= 0);
ALTER TABLE "scrap_record" ADD CONSTRAINT "scrap_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "load_lineage" ADD CONSTRAINT "lineage_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "load_lineage" ADD CONSTRAINT "lineage_not_self" CHECK ("parent_load_id" <> "child_load_id");
ALTER TABLE "rework" ADD CONSTRAINT "rework_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "shipment_item" ADD CONSTRAINT "shipment_item_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "customer_return" ADD CONSTRAINT "return_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "blind_count_entry" ADD CONSTRAINT "count_qty_nonneg" CHECK ("counted_qty" >= 0);
ALTER TABLE "production_target" ADD CONSTRAINT "target_quantity_nonneg" CHECK ("quantity" >= 0);
ALTER TABLE "product" ADD CONSTRAINT "product_price_nonneg" CHECK ("unit_price" >= 0);
ALTER TABLE "quantity_discrepancy" ADD CONSTRAINT "discrepancy_is_increase" CHECK ("proposed_qty" > "previous_qty");
ALTER TABLE "quantity_discrepancy" ADD CONSTRAINT "discrepancy_resolution_consistent"
  CHECK (("status" = 'PENDING') = ("resolved_at" IS NULL));
ALTER TABLE "hold" ADD CONSTRAINT "hold_reason_not_blank" CHECK (length(btrim("reason")) > 0);
ALTER TABLE "hold" ADD CONSTRAINT "hold_release_consistent"
  CHECK (("released_at" IS NULL) = ("released_by_id" IS NULL));

-- ── Partial unique indexes ──
-- At most one route version marked current per product.
CREATE UNIQUE INDEX "product_route_version_one_current"
  ON "product_route_version" ("product_id") WHERE "is_current";
-- At most one pending quantity discrepancy per load.
CREATE UNIQUE INDEX "quantity_discrepancy_one_pending"
  ON "quantity_discrepancy" ("load_id") WHERE "status" = 'PENDING';
-- Events: one event row per (load, version, seq). Several events of one command share a version,
-- so uniqueness is enforced on (load_id, load_version, type).
CREATE UNIQUE INDEX "load_event_version_type" ON "load_event" ("load_id", "load_version", "type");
-- Fast lookup of open holds.
CREATE INDEX "hold_open" ON "hold" ("load_id") WHERE "released_at" IS NULL;

-- ── Append-only tables ──
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_ROW: % on % is not allowed (append-only table)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER load_event_immutable BEFORE UPDATE OR DELETE ON "load_event"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER seal_immutable BEFORE UPDATE OR DELETE ON "seal"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER rcv_approval_immutable BEFORE UPDATE OR DELETE ON "rcv_approval"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER load_lineage_immutable BEFORE UPDATE OR DELETE ON "load_lineage"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER scrap_record_immutable BEFORE UPDATE OR DELETE ON "scrap_record"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER product_route_step_immutable BEFORE UPDATE OR DELETE ON "product_route_step"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Holds are never deleted; the only allowed update is the one-time release.
CREATE OR REPLACE FUNCTION hold_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: holds cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: hold % already released', OLD.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.load_id <> OLD.load_id OR NEW.reason <> OLD.reason
     OR NEW.comment IS DISTINCT FROM OLD.comment
     OR NEW.created_by_id <> OLD.created_by_id OR NEW.created_at <> OLD.created_at
     OR NEW.route_step_id IS DISTINCT FROM OLD.route_step_id
     OR NEW.location_snapshot <> OLD.location_snapshot THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: only release fields of a hold may change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER hold_guard BEFORE UPDATE OR DELETE ON "hold"
  FOR EACH ROW EXECUTE FUNCTION hold_guard();

-- Discrepancies: never deleted; resolved exactly once.
CREATE OR REPLACE FUNCTION discrepancy_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: discrepancies cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: discrepancy % already resolved', OLD.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.previous_qty <> OLD.previous_qty OR NEW.proposed_qty <> OLD.proposed_qty
     OR NEW.requested_by_id <> OLD.requested_by_id OR NEW.reason <> OLD.reason THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: only resolution fields of a discrepancy may change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER discrepancy_guard BEFORE UPDATE OR DELETE ON "quantity_discrepancy"
  FOR EACH ROW EXECUTE FUNCTION discrepancy_guard();

-- ── Seal rules (defense in depth; the domain enforces the same) ──
-- QUALITY seal only on steps that require it, and only after the CYCLE seal of the same step.
CREATE OR REPLACE FUNCTION seal_rules() RETURNS trigger AS $$
DECLARE
  step_requires_quality boolean;
  step_load uuid;
BEGIN
  SELECT requires_quality_seal, load_id INTO step_requires_quality, step_load
    FROM load_route_step WHERE id = NEW.route_step_id;
  IF step_load IS DISTINCT FROM NEW.load_id THEN
    RAISE EXCEPTION 'SEAL_RULE: step does not belong to load' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.type = 'QUALITY' THEN
    IF NOT step_requires_quality THEN
      RAISE EXCEPTION 'SEAL_RULE: step does not require a QUALITY seal' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM seal WHERE route_step_id = NEW.route_step_id AND type = 'CYCLE') THEN
      RAISE EXCEPTION 'SEAL_RULE: QUALITY seal requires CYCLE seal first' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER seal_rules BEFORE INSERT ON "seal"
  FOR EACH ROW EXECUTE FUNCTION seal_rules();

-- A route step can only become COMPLETED when its required seals exist.
CREATE OR REPLACE FUNCTION step_completion_rules() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'COMPLETED' AND OLD.status <> 'COMPLETED' THEN
    IF NOT EXISTS (SELECT 1 FROM seal WHERE route_step_id = NEW.id AND type = 'CYCLE') THEN
      RAISE EXCEPTION 'STEP_RULE: cannot complete step without CYCLE seal' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.requires_quality_seal
       AND NOT EXISTS (SELECT 1 FROM seal WHERE route_step_id = NEW.id AND type = 'QUALITY') THEN
      RAISE EXCEPTION 'STEP_RULE: cannot complete step without QUALITY seal' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status IN ('COMPLETED', 'SKIPPED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'STEP_RULE: finished step cannot change status' USING ERRCODE = 'check_violation';
  END IF;
  -- Frozen route: identity of a step never changes.
  IF NEW.load_id <> OLD.load_id OR NEW.position <> OLD.position OR NEW.process_id <> OLD.process_id
     OR NEW.requires_quality_seal <> OLD.requires_quality_seal OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'STEP_RULE: frozen route step cannot be modified' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER step_completion_rules BEFORE UPDATE ON "load_route_step"
  FOR EACH ROW EXECUTE FUNCTION step_completion_rules();
CREATE TRIGGER load_route_step_no_delete BEFORE DELETE ON "load_route_step"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Loads are never deleted.
CREATE TRIGGER load_no_delete BEFORE DELETE ON "load"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
