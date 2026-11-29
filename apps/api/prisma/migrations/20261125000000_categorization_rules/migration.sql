-- CreateEnum
CREATE TYPE "RuleOrigin" AS ENUM ('USER', 'LEARNED');

-- CreateEnum
CREATE TYPE "RuleDirection" AS ENUM ('ANY', 'OUT', 'IN');

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "category_source" VARCHAR(20),
ADD COLUMN     "rule_id" UUID;

-- CreateTable
CREATE TABLE "categorization_rules" (
    "id" UUID NOT NULL,
    "pattern" VARCHAR(120) NOT NULL,
    "direction" "RuleDirection" NOT NULL DEFAULT 'ANY',
    "account_id" UUID,
    "set_category_id" UUID,
    "set_nature" "TransactionNature",
    "set_is_family" BOOLEAN,
    "origin" "RuleOrigin" NOT NULL DEFAULT 'USER',
    "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "last_hit_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "categorization_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "categorization_rules_enabled_priority_idx" ON "categorization_rules"("enabled", "priority");

