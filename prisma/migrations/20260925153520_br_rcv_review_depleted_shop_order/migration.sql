/*
  Warnings:

  - You are about to drop the column `product_id` on the `shop_order` table. All the data in the column will be lost.
  - You are about to drop the `rcv_approval` table. If the table is not empty, all the data it contains will be lost.

*/
-- CreateEnum
CREATE TYPE "RcvDecision" AS ENUM ('APPROVED', 'REJECTED');

-- AlterEnum
ALTER TYPE "WorkflowState" ADD VALUE 'DEPLETED';

-- DropForeignKey
ALTER TABLE "rcv_approval" DROP CONSTRAINT "rcv_approval_event_id_fkey";

-- DropForeignKey
ALTER TABLE "rcv_approval" DROP CONSTRAINT "rcv_approval_load_id_fkey";

-- DropForeignKey
ALTER TABLE "shop_order" DROP CONSTRAINT "shop_order_product_id_fkey";

-- AlterTable
ALTER TABLE "shop_order" DROP COLUMN "product_id";

-- DropTable
DROP TABLE "rcv_approval";

-- CreateTable
CREATE TABLE "rcv_review" (
    "id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "decision" "RcvDecision" NOT NULL,
    "reason" TEXT,
    "comment" TEXT,
    "event_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rcv_review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rcv_review_event_id_key" ON "rcv_review"("event_id");

-- CreateIndex
CREATE INDEX "rcv_review_load_id_idx" ON "rcv_review"("load_id");

-- AddForeignKey
ALTER TABLE "rcv_review" ADD CONSTRAINT "rcv_review_load_id_fkey" FOREIGN KEY ("load_id") REFERENCES "load"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rcv_review" ADD CONSTRAINT "rcv_review_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "load_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RCV reviews are append-only; a rejection must carry a reason (BR-12).
CREATE TRIGGER rcv_review_immutable BEFORE UPDATE OR DELETE ON "rcv_review"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
ALTER TABLE "rcv_review" ADD CONSTRAINT "rcv_review_reject_reason"
  CHECK ("decision" = 'APPROVED' OR length(btrim(coalesce("reason", ''))) > 0);
