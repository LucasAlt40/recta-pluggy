-- AlterTable
ALTER TABLE "manual_assets" ADD COLUMN     "daily_interest" DECIMAL(15,2),
ADD COLUMN     "first_due_date" DATE,
ADD COLUMN     "installment_amount" DECIMAL(15,2),
ADD COLUMN     "late_fee" DECIMAL(15,2),
ADD COLUMN     "paid_counted_at" DATE,
ADD COLUMN     "paid_installments" INTEGER,
ADD COLUMN     "payment_pattern" VARCHAR(120),
ADD COLUMN     "secured_by_asset_id" UUID,
ADD COLUMN     "total_installments" INTEGER;

-- AddForeignKey
ALTER TABLE "manual_assets" ADD CONSTRAINT "manual_assets_secured_by_asset_id_fkey" FOREIGN KEY ("secured_by_asset_id") REFERENCES "manual_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

