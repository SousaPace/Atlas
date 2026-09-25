-- AlterTable
ALTER TABLE "customer_return" ADD COLUMN     "hold_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "customer_return_hold_id_key" ON "customer_return"("hold_id");

-- AddForeignKey
ALTER TABLE "customer_return" ADD CONSTRAINT "customer_return_hold_id_fkey" FOREIGN KEY ("hold_id") REFERENCES "hold"("id") ON DELETE SET NULL ON UPDATE CASCADE;

