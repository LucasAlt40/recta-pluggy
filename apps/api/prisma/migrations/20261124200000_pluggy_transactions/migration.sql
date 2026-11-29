-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "transactions_backfilled_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "card_last4" VARCHAR(8),
ADD COLUMN     "content_hash" CHAR(64),
ADD COLUMN     "counterparty_doc_hash" CHAR(64),
ADD COLUMN     "counterparty_name" VARCHAR(120),
ADD COLUMN     "external_id" VARCHAR(64),
ADD COLUMN     "first_seen_at" TIMESTAMP(3),
ADD COLUMN     "last_seen_at" TIMESTAMP(3),
ADD COLUMN     "mcc" VARCHAR(8),
ADD COLUMN     "merchant_name" VARCHAR(120),
ADD COLUMN     "missing_since" TIMESTAMP(3),
ADD COLUMN     "operation_type" VARCHAR(60),
ADD COLUMN     "payment_method" VARCHAR(20),
ADD COLUMN     "provider_bill_id" VARCHAR(64),
ADD COLUMN     "provider_category" VARCHAR(80),
ADD COLUMN     "provider_category_id" VARCHAR(20),
ADD COLUMN     "provider_data" JSONB,
ADD COLUMN     "provider_description" VARCHAR(255),
ADD COLUMN     "purchase_date" DATE,
ADD COLUMN     "user_locked_fields" JSONB;

-- CreateIndex
CREATE UNIQUE INDEX "transactions_external_id_key" ON "transactions"("external_id");

-- CreateIndex
CREATE INDEX "transactions_account_id_source_date_idx" ON "transactions"("account_id", "source", "date");


-- New system categories matching what bank data actually contains (see docs/PLANO.md, M4)
INSERT INTO "categories" ("id", "key", "name", "kind", "is_system", "updated_at") VALUES
  (gen_random_uuid(), 'SHOPPING',         'Compras',               'EXPENSE', true, now()),
  (gen_random_uuid(), 'FOOD_DELIVERY',    'Delivery',              'EXPENSE', true, now()),
  (gen_random_uuid(), 'DIGITAL_SERVICES', 'Serviços digitais',     'EXPENSE', true, now()),
  (gen_random_uuid(), 'BANK_FEES',        'Tarifas e juros',       'EXPENSE', true, now()),
  (gen_random_uuid(), 'TAXES',            'Impostos',              'EXPENSE', true, now()),
  (gen_random_uuid(), 'INSURANCE',        'Seguros',               'EXPENSE', true, now()),
  (gen_random_uuid(), 'LOANS',            'Empréstimos',           'EXPENSE', true, now()),
  (gen_random_uuid(), 'TRAVEL',           'Viagens',               'EXPENSE', true, now()),
  (gen_random_uuid(), 'PETS',             'Pets',                  'EXPENSE', true, now()),
  (gen_random_uuid(), 'TRANSFERS_OUT',    'Transferências',        'EXPENSE', true, now()),
  (gen_random_uuid(), 'TRANSFERS_IN',     'Transferências recebidas', 'INCOME', true, now())
ON CONFLICT ("key") DO NOTHING;
