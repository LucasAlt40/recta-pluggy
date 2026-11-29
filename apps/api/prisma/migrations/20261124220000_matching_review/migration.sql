-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "refund_of_id" UUID,
ADD COLUMN     "review_dismissed_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "transactions_refund_of_id_idx" ON "transactions"("refund_of_id");

