-- CreateTable
CREATE TABLE "investments" (
    "id" UUID NOT NULL,
    "pluggy_investment_id" VARCHAR(64) NOT NULL,
    "connection_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "subtype" VARCHAR(60),
    "issuer" VARCHAR(255),
    "balance" DECIMAL(15,2) NOT NULL,
    "amount_original" DECIMAL(15,2),
    "amount_profit" DECIMAL(15,2),
    "rate" DECIMAL(12,4),
    "rate_type" VARCHAR(40),
    "due_date" DATE,
    "position_date" DATE,
    "status" VARCHAR(30),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "include_in_net_worth" BOOLEAN NOT NULL DEFAULT true,
    "provider_data" JSONB,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "investments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "investment_snapshots" (
    "id" UUID NOT NULL,
    "investment_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "balance" DECIMAL(15,2) NOT NULL,

    CONSTRAINT "investment_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "investments_pluggy_investment_id_key" ON "investments"("pluggy_investment_id");

-- CreateIndex
CREATE UNIQUE INDEX "investment_snapshots_investment_id_date_key" ON "investment_snapshots"("investment_id", "date");

-- AddForeignKey
ALTER TABLE "investments" ADD CONSTRAINT "investments_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "investment_snapshots" ADD CONSTRAINT "investment_snapshots_investment_id_fkey" FOREIGN KEY ("investment_id") REFERENCES "investments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

