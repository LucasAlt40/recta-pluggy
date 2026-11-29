-- CreateEnum
CREATE TYPE "RecurringKind" AS ENUM ('SUBSCRIPTION', 'BILL', 'INCOME');

-- CreateEnum
CREATE TYPE "RecurringStatus" AS ENUM ('SUGGESTED', 'CONFIRMED', 'IGNORED');

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "recurring_series_id" UUID;

-- CreateTable
CREATE TABLE "recurring_series" (
    "id" UUID NOT NULL,
    "fingerprint" VARCHAR(200) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "pattern" VARCHAR(120) NOT NULL,
    "direction" "RuleDirection" NOT NULL,
    "kind" "RecurringKind" NOT NULL,
    "status" "RecurringStatus" NOT NULL DEFAULT 'SUGGESTED',
    "account_id" UUID,
    "category_id" UUID,
    "cadence_days" INTEGER NOT NULL,
    "expected_amount" DECIMAL(15,2) NOT NULL,
    "min_amount" DECIMAL(15,2) NOT NULL,
    "max_amount" DECIMAL(15,2) NOT NULL,
    "last_amount" DECIMAL(15,2) NOT NULL,
    "previous_amount" DECIMAL(15,2),
    "price_changed_at" DATE,
    "occurrences" INTEGER NOT NULL,
    "first_seen_at" DATE NOT NULL,
    "last_seen_at" DATE NOT NULL,
    "next_expected_at" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recurring_series_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "recurring_series_fingerprint_key" ON "recurring_series"("fingerprint");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_recurring_series_id_fkey" FOREIGN KEY ("recurring_series_id") REFERENCES "recurring_series"("id") ON DELETE SET NULL ON UPDATE CASCADE;

