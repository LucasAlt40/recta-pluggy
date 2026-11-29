-- CreateEnum
CREATE TYPE "ConnectionMode" AS ENUM ('MEUPLUGGY', 'DIRECT');

-- CreateEnum
CREATE TYPE "ConnectionHealth" AS ENUM ('OK', 'SYNCING', 'PARTIAL', 'NEEDS_ACTION', 'ERROR', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "SyncTrigger" AS ENUM ('SCHEDULE', 'MANUAL', 'STARTUP', 'CONNECT');

-- CreateEnum
CREATE TYPE "SyncOutcome" AS ENUM ('RUNNING', 'SUCCESS', 'NO_CHANGES', 'PARTIAL', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "available_credit_limit" DECIMAL(15,2),
ADD COLUMN     "balance_close_date" DATE,
ADD COLUMN     "balance_due_date" DATE,
ADD COLUMN     "card_status" VARCHAR(20),
ADD COLUMN     "connection_id" UUID,
ADD COLUMN     "holder_type" VARCHAR(20),
ADD COLUMN     "minimum_payment" DECIMAL(15,2),
ADD COLUMN     "number_masked" VARCHAR(40),
ADD COLUMN     "pluggy_account_id" VARCHAR(64),
ADD COLUMN     "provider_balance" DECIMAL(15,2),
ADD COLUMN     "provider_balance_at" TIMESTAMP(3),
ADD COLUMN     "provider_details" JSONB,
ADD COLUMN     "subtype" VARCHAR(40);

-- CreateTable
CREATE TABLE "connections" (
    "id" UUID NOT NULL,
    "pluggy_item_id" VARCHAR(64) NOT NULL,
    "mode" "ConnectionMode" NOT NULL DEFAULT 'MEUPLUGGY',
    "connector_id" INTEGER,
    "institution_name" VARCHAR(120),
    "institution_logo" VARCHAR(500),
    "institution_color" VARCHAR(9),
    "is_open_finance" BOOLEAN,
    "health" "ConnectionHealth" NOT NULL DEFAULT 'UNKNOWN',
    "provider_status" VARCHAR(40),
    "execution_status" VARCHAR(60),
    "status_detail" JSONB,
    "error_code" VARCHAR(80),
    "error_message" TEXT,
    "provider_updated_at" TIMESTAMP(3),
    "next_auto_sync_at" TIMESTAMP(3),
    "consent_expires_at" TIMESTAMP(3),
    "last_check_at" TIMESTAMP(3),
    "last_ingest_at" TIMESTAMP(3),
    "last_success_at" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_runs" (
    "id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "trigger" "SyncTrigger" NOT NULL,
    "outcome" "SyncOutcome" NOT NULL DEFAULT 'RUNNING',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "counters" JSONB,
    "item_status" VARCHAR(40),
    "execution_status" VARCHAR(60),
    "error_code" VARCHAR(80),
    "error_message" TEXT,

    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "balance_snapshots" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "balance" DECIMAL(15,2) NOT NULL,
    "available_credit_limit" DECIMAL(15,2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "balance_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "connections_pluggy_item_id_key" ON "connections"("pluggy_item_id");

-- CreateIndex
CREATE INDEX "sync_runs_connection_id_started_at_idx" ON "sync_runs"("connection_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "balance_snapshots_account_id_date_key" ON "balance_snapshots"("account_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_pluggy_account_id_key" ON "accounts"("pluggy_account_id");

-- CreateIndex
CREATE INDEX "accounts_connection_id_idx" ON "accounts"("connection_id");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "balance_snapshots" ADD CONSTRAINT "balance_snapshots_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

