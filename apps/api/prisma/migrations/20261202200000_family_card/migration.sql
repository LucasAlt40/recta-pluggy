-- Card used by the family: its purchases count as Família by default.
ALTER TABLE "accounts" ADD COLUMN "family_card" BOOLEAN NOT NULL DEFAULT false;
