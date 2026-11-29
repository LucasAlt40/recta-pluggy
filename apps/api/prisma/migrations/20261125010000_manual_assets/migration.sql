-- CreateEnum
CREATE TYPE "ManualAssetKind" AS ENUM ('VEHICLE', 'REAL_ESTATE', 'INVESTMENT', 'OTHER', 'DEBT');

-- CreateTable
CREATE TABLE "manual_assets" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "kind" "ManualAssetKind" NOT NULL DEFAULT 'OTHER',
    "value" DECIMAL(15,2) NOT NULL,
    "valued_at" DATE NOT NULL,
    "notes" TEXT,
    "include_in_net_worth" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "manual_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manual_asset_valuations" (
    "id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "value" DECIMAL(15,2) NOT NULL,
    "valued_at" DATE NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manual_asset_valuations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "manual_asset_valuations_asset_id_valued_at_key" ON "manual_asset_valuations"("asset_id", "valued_at");

-- AddForeignKey
ALTER TABLE "manual_asset_valuations" ADD CONSTRAINT "manual_asset_valuations_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "manual_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

