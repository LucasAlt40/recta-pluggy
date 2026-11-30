-- CreateEnum
CREATE TYPE "PendingKind" AS ENUM ('EXPENSE', 'INCOME', 'TRANSFER', 'BILL_PAYMENT');

-- CreateEnum
CREATE TYPE "PendingLegStatus" AS ENUM ('OPEN', 'MATCHED', 'SETTLED', 'REMOVED', 'EXPIRED');

-- CreateTable
CREATE TABLE "pending_entries" (
    "id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "kind" "PendingKind" NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "installments" INTEGER NOT NULL DEFAULT 1,
    "description" VARCHAR(255),
    "notes" TEXT,
    "category_id" UUID,
    "is_family" BOOLEAN NOT NULL DEFAULT false,
    "bill_month" VARCHAR(7),
    "replaces_ref" VARCHAR(60),
    "replaces_date" DATE,
    "replaces_label" VARCHAR(255),
    "review_month" VARCHAR(7) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pending_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pending_legs" (
    "id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "status" "PendingLegStatus" NOT NULL DEFAULT 'OPEN',
    "transaction_id" UUID,
    "matched_by" "MatchOrigin",
    "closed_at" TIMESTAMP(3),
    "undo_data" JSONB,
    "expiry_seen_at" TIMESTAMP(3),

    CONSTRAINT "pending_legs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pending_match_rejections" (
    "leg_id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_match_rejections_pkey" PRIMARY KEY ("leg_id","transaction_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pending_entries_request_key_key" ON "pending_entries"("request_key");

-- CreateIndex
CREATE UNIQUE INDEX "pending_legs_transaction_id_key" ON "pending_legs"("transaction_id");

-- CreateIndex
CREATE INDEX "pending_legs_entry_id_idx" ON "pending_legs"("entry_id");

-- CreateIndex
CREATE INDEX "pending_legs_status_account_id_idx" ON "pending_legs"("status", "account_id");

-- AddForeignKey
ALTER TABLE "pending_entries" ADD CONSTRAINT "pending_entries_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_legs" ADD CONSTRAINT "pending_legs_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "pending_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_legs" ADD CONSTRAINT "pending_legs_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_legs" ADD CONSTRAINT "pending_legs_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_match_rejections" ADD CONSTRAINT "pending_match_rejections_leg_id_fkey" FOREIGN KEY ("leg_id") REFERENCES "pending_legs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_match_rejections" ADD CONSTRAINT "pending_match_rejections_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

