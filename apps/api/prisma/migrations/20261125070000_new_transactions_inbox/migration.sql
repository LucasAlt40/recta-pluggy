-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "acknowledged_at" TIMESTAMP(3);


-- Everything imported before the inbox existed counts as already seen.
UPDATE "transactions" SET "acknowledged_at" = NOW() WHERE "acknowledged_at" IS NULL;
CREATE INDEX "transactions_inbox_idx" ON "transactions" ("acknowledged_at") WHERE "acknowledged_at" IS NULL AND "deleted_at" IS NULL;
