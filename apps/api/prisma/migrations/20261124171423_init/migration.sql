-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('CHECKING', 'SAVINGS', 'CREDIT', 'CASH', 'INVESTMENT');

-- CreateEnum
CREATE TYPE "DataSource" AS ENUM ('MANUAL', 'PLUGGY', 'SYSTEM');

-- CreateEnum
CREATE TYPE "CategoryKind" AS ENUM ('INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "TransactionNature" AS ENUM ('INCOME', 'EXPENSE', 'REFUND', 'INTERNAL_TRANSFER', 'CARD_BILL_PAYMENT', 'ADJUSTMENT', 'IGNORED');

-- CreateEnum
CREATE TYPE "TransactionStatus" AS ENUM ('POSTED', 'PENDING', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "MatchOrigin" AS ENUM ('MANUAL', 'AUTO', 'RULE');

-- CreateEnum
CREATE TYPE "BillOrigin" AS ENUM ('INFERRED', 'PROVIDER');

-- CreateEnum
CREATE TYPE "RecurrenceFrequency" AS ENUM ('DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('BUDGET_ALERT', 'TRANSACTION_REMINDER', 'GOAL_UPDATE', 'SYNC_ATTENTION');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('UNREAD', 'READ', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AuditActor" AS ENUM ('USER', 'SYNC', 'RULE', 'SYSTEM');

-- CreateTable
CREATE TABLE "app_settings" (
    "key" VARCHAR(100) NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "ip" VARCHAR(64),
    "user_agent" VARCHAR(300),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "login_attempts" (
    "id" UUID NOT NULL,
    "success" BOOLEAN NOT NULL,
    "ip" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "preferences" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "display_name" VARCHAR(100),
    "theme" VARCHAR(10) NOT NULL DEFAULT 'light',
    "base_currency" VARCHAR(3) NOT NULL DEFAULT 'BRL',
    "locale" VARCHAR(10) NOT NULL DEFAULT 'pt-BR',
    "country" VARCHAR(2) DEFAULT 'BR',
    "dashboard_preferences" JSONB,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "type" "AccountType" NOT NULL,
    "source" "DataSource" NOT NULL DEFAULT 'MANUAL',
    "currency" VARCHAR(3) NOT NULL DEFAULT 'BRL',
    "color" VARCHAR(7),
    "icon" VARCHAR(50),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "include_in_net_worth" BOOLEAN NOT NULL DEFAULT true,
    "opening_balance" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "credit_limit" DECIMAL(15,2),
    "closing_day" INTEGER,
    "due_day" INTEGER,
    "best_day_offset" INTEGER,
    "linked_account_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL,
    "key" VARCHAR(50),
    "name" VARCHAR(100) NOT NULL,
    "kind" "CategoryKind" NOT NULL,
    "icon" VARCHAR(50),
    "color" VARCHAR(7),
    "parent_id" UUID,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "nature" "TransactionNature" NOT NULL,
    "status" "TransactionStatus" NOT NULL DEFAULT 'POSTED',
    "source" "DataSource" NOT NULL DEFAULT 'MANUAL',
    "category_id" UUID,
    "description" VARCHAR(255),
    "notes" TEXT,
    "card_bill_id" UUID,
    "installment_plan_id" UUID,
    "installment_number" INTEGER,
    "total_installments" INTEGER,
    "recurring_rule_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer_links" (
    "id" UUID NOT NULL,
    "out_transaction_id" UUID NOT NULL,
    "in_transaction_id" UUID NOT NULL,
    "matched_by" "MatchOrigin" NOT NULL DEFAULT 'MANUAL',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfer_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_bills" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "closing_date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "origin" "BillOrigin" NOT NULL DEFAULT 'INFERRED',
    "provider_total" DECIMAL(15,2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "card_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_payments" (
    "id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bill_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "installment_plans" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "description" VARCHAR(255),
    "purchase_date" DATE NOT NULL,
    "total_amount" DECIMAL(15,2) NOT NULL,
    "total_installments" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "installment_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_rules" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "category_id" UUID,
    "nature" "TransactionNature" NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "description" VARCHAR(255),
    "frequency" "RecurrenceFrequency" NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "next_date" DATE NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recurring_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budgets" (
    "id" UUID NOT NULL,
    "category_id" UUID,
    "kind" "CategoryKind" NOT NULL,
    "month" DATE NOT NULL,
    "limit" DECIMAL(15,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "savings_goals" (
    "id" UUID NOT NULL,
    "account_id" UUID,
    "name" VARCHAR(100) NOT NULL,
    "target_amount" DECIMAL(15,2) NOT NULL,
    "current_amount" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "target_date" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "savings_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'UNREAD',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "deep_link" TEXT,
    "read_at" TIMESTAMP(3),
    "archived_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "entity" VARCHAR(50) NOT NULL,
    "entity_id" UUID NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "actor" "AuditActor" NOT NULL,
    "diff" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "login_attempts_created_at_idx" ON "login_attempts"("created_at");

-- CreateIndex
CREATE INDEX "accounts_type_idx" ON "accounts"("type");

-- CreateIndex
CREATE UNIQUE INDEX "categories_key_key" ON "categories"("key");

-- CreateIndex
CREATE UNIQUE INDEX "categories_name_kind_key" ON "categories"("name", "kind");

-- CreateIndex
CREATE INDEX "transactions_account_id_date_idx" ON "transactions"("account_id", "date");

-- CreateIndex
CREATE INDEX "transactions_date_idx" ON "transactions"("date");

-- CreateIndex
CREATE INDEX "transactions_nature_idx" ON "transactions"("nature");

-- CreateIndex
CREATE INDEX "transactions_category_id_idx" ON "transactions"("category_id");

-- CreateIndex
CREATE INDEX "transactions_card_bill_id_idx" ON "transactions"("card_bill_id");

-- CreateIndex
CREATE INDEX "transactions_installment_plan_id_idx" ON "transactions"("installment_plan_id");

-- CreateIndex
CREATE UNIQUE INDEX "transfer_links_out_transaction_id_key" ON "transfer_links"("out_transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "transfer_links_in_transaction_id_key" ON "transfer_links"("in_transaction_id");

-- CreateIndex
CREATE INDEX "card_bills_account_id_due_date_idx" ON "card_bills"("account_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "card_bills_account_id_closing_date_key" ON "card_bills"("account_id", "closing_date");

-- CreateIndex
CREATE UNIQUE INDEX "bill_payments_bill_id_transaction_id_key" ON "bill_payments"("bill_id", "transaction_id");

-- CreateIndex
CREATE INDEX "recurring_rules_is_active_next_date_idx" ON "recurring_rules"("is_active", "next_date");

-- CreateIndex
CREATE INDEX "budgets_month_idx" ON "budgets"("month");

-- CreateIndex
CREATE UNIQUE INDEX "budgets_category_id_kind_month_key" ON "budgets"("category_id", "kind", "month");

-- CreateIndex
CREATE INDEX "notifications_status_idx" ON "notifications"("status");

-- CreateIndex
CREATE INDEX "notifications_type_idx" ON "notifications"("type");

-- CreateIndex
CREATE INDEX "notifications_created_at_idx" ON "notifications"("created_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_entity_id_idx" ON "audit_logs"("entity", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_linked_account_id_fkey" FOREIGN KEY ("linked_account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_card_bill_id_fkey" FOREIGN KEY ("card_bill_id") REFERENCES "card_bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_installment_plan_id_fkey" FOREIGN KEY ("installment_plan_id") REFERENCES "installment_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_recurring_rule_id_fkey" FOREIGN KEY ("recurring_rule_id") REFERENCES "recurring_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_links" ADD CONSTRAINT "transfer_links_out_transaction_id_fkey" FOREIGN KEY ("out_transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_links" ADD CONSTRAINT "transfer_links_in_transaction_id_fkey" FOREIGN KEY ("in_transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_bills" ADD CONSTRAINT "card_bills_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "card_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "installment_plans" ADD CONSTRAINT "installment_plans_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "savings_goals" ADD CONSTRAINT "savings_goals_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ============================================================================
-- Seed: system categories (keys match the web app's CategoryName enum) and preferences
-- ============================================================================
INSERT INTO "categories" ("id", "key", "name", "kind", "is_system", "updated_at") VALUES
  (gen_random_uuid(), 'SALARY',          'Salário',         'INCOME',  true, now()),
  (gen_random_uuid(), 'FREELANCE',       'Freelance',       'INCOME',  true, now()),
  (gen_random_uuid(), 'INVESTMENTS',     'Investimentos',   'INCOME',  true, now()),
  (gen_random_uuid(), 'SALES',           'Vendas',          'INCOME',  true, now()),
  (gen_random_uuid(), 'RENTAL_INCOME',   'Aluguel',         'INCOME',  true, now()),
  (gen_random_uuid(), 'OTHER_INCOME',    'Outras Receitas', 'INCOME',  true, now()),
  (gen_random_uuid(), 'FOOD',            'Alimentação',     'EXPENSE', true, now()),
  (gen_random_uuid(), 'TRANSPORTATION',  'Transporte',      'EXPENSE', true, now()),
  (gen_random_uuid(), 'HOUSING',         'Moradia',         'EXPENSE', true, now()),
  (gen_random_uuid(), 'HEALTHCARE',      'Saúde',           'EXPENSE', true, now()),
  (gen_random_uuid(), 'EDUCATION',       'Educação',        'EXPENSE', true, now()),
  (gen_random_uuid(), 'ENTERTAINMENT',   'Lazer',           'EXPENSE', true, now()),
  (gen_random_uuid(), 'CLOTHING',        'Roupas',          'EXPENSE', true, now()),
  (gen_random_uuid(), 'UTILITIES',       'Contas',          'EXPENSE', true, now()),
  (gen_random_uuid(), 'SUBSCRIPTIONS',   'Assinaturas',     'EXPENSE', true, now()),
  (gen_random_uuid(), 'ONLINE_SHOPPING', 'Compras Online',  'EXPENSE', true, now()),
  (gen_random_uuid(), 'GROCERIES',       'Supermercado',    'EXPENSE', true, now()),
  (gen_random_uuid(), 'RESTAURANT',      'Restaurante',     'EXPENSE', true, now()),
  (gen_random_uuid(), 'FUEL',            'Combustível',     'EXPENSE', true, now()),
  (gen_random_uuid(), 'PHARMACY',        'Farmácia',        'EXPENSE', true, now()),
  (gen_random_uuid(), 'OTHER_EXPENSES',  'Outras Despesas', 'EXPENSE', true, now());

INSERT INTO "preferences" ("id", "updated_at") VALUES (1, now());
