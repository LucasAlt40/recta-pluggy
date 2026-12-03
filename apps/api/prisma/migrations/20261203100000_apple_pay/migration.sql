-- Apple Pay (iPhone Shortcuts): taps become pending entries. Only additions.
CREATE TYPE "PendingOrigin" AS ENUM ('MANUAL', 'APPLE_PAY');
ALTER TABLE "pending_entries" ADD COLUMN "origin" "PendingOrigin" NOT NULL DEFAULT 'MANUAL',
    ADD COLUMN "expired_by" VARCHAR(20);

CREATE TYPE "WalletTapStatus" AS ENUM ('CREATED', 'DUPLICATE', 'UNMAPPED_CARD', 'NO_AMOUNT', 'FOREIGN', 'IGNORED');

CREATE TABLE "wallet_cards" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "key" VARCHAR(120) NOT NULL,
    "account_id" UUID,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_cards_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "wallet_cards_key_key" ON "wallet_cards"("key");
ALTER TABLE "wallet_cards" ADD CONSTRAINT "wallet_cards_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "wallet_taps" (
    "id" UUID NOT NULL,
    "status" "WalletTapStatus" NOT NULL,
    "card_id" UUID,
    "amount" DECIMAL(15,2),
    "currency" VARCHAR(8),
    "merchant" VARCHAR(120),
    "merchant_key" VARCHAR(120),
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" JSONB NOT NULL,
    "pending_entry_id" UUID,
    "duplicate_of_id" UUID,
    CONSTRAINT "wallet_taps_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "wallet_taps_pending_entry_id_key" ON "wallet_taps"("pending_entry_id");
CREATE INDEX "wallet_taps_card_id_received_at_idx" ON "wallet_taps"("card_id", "received_at");
CREATE INDEX "wallet_taps_status_idx" ON "wallet_taps"("status");
ALTER TABLE "wallet_taps" ADD CONSTRAINT "wallet_taps_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "wallet_cards"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "wallet_taps" ADD CONSTRAINT "wallet_taps_pending_entry_id_fkey" FOREIGN KEY ("pending_entry_id") REFERENCES "pending_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;
