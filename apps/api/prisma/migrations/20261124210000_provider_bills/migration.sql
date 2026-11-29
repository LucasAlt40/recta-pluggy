-- AlterTable
ALTER TABLE "card_bills" ADD COLUMN     "allows_installments" BOOLEAN,
ADD COLUMN     "finance_charges" JSONB,
ADD COLUMN     "minimum_payment" DECIMAL(15,2),
ADD COLUMN     "pluggy_bill_id" VARCHAR(64),
ADD COLUMN     "provider_payments" JSONB;

-- AlterTable
ALTER TABLE "installment_plans" ADD COLUMN     "group_key" CHAR(64);

-- CreateIndex
CREATE UNIQUE INDEX "card_bills_pluggy_bill_id_key" ON "card_bills"("pluggy_bill_id");

-- CreateIndex
CREATE UNIQUE INDEX "installment_plans_group_key_key" ON "installment_plans"("group_key");

