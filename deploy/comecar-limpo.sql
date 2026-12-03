-- Clean start: deletes everything except what is listed below. Run through comecar-limpo.sh, which
-- stops Recta, makes a backup and runs this file in ONE transaction (any error = nothing changes).
--
-- Kept: the vehicle, its financing, their valuations and the rule that files its payments; active bank connections (only the item id
-- matters, the rest is read again); system categories; access password, owner names/document
-- hashes (they tell own transfers apart) and preferences.
-- Nothing else is kept: no transactions, pending entries, Família tags, other rules, accounts, bills, recurring series,
-- budgets, goals, investments, notifications, dismissed insights or history.
DO $$
BEGIN
  IF (SELECT count(*) FROM manual_assets WHERE kind = 'VEHICLE') <> 1 THEN
    RAISE EXCEPTION 'Esperava exatamente 1 carro cadastrado. Nada foi apagado.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM manual_assets d JOIN manual_assets v ON v.id = d.secured_by_asset_id
    WHERE v.kind = 'VEHICLE' AND d.kind = 'DEBT'
  ) THEN
    RAISE EXCEPTION 'O financiamento do carro não foi encontrado. Nada foi apagado.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM connections WHERE is_active) THEN
    RAISE EXCEPTION 'Nenhuma conexão de banco ativa. Nada foi apagado.';
  END IF;
END $$;

-- No CASCADE on purpose: if a future table points to one of these, this fails instead of deleting it.
TRUNCATE transactions, transfer_links, card_bills, bill_payments, installment_plans,
  recurring_rules, recurring_series, budgets, savings_goals, sync_runs, balance_snapshots,
  investments, investment_snapshots, accounts, notifications, audit_logs,
  pending_entries, pending_legs, pending_match_rejections, wallet_cards, wallet_taps, sessions;

DELETE FROM manual_assets a
WHERE a.kind <> 'VEHICLE'
  AND NOT EXISTS (SELECT 1 FROM manual_assets v WHERE v.id = a.secured_by_asset_id AND v.kind = 'VEHICLE');

DELETE FROM categorization_rules r
WHERE r.account_id IS NOT NULL
   OR NOT EXISTS (SELECT 1 FROM manual_assets a WHERE upper(a.payment_pattern) = upper(r.pattern));
UPDATE categorization_rules SET hits = 0, last_hit_at = NULL;

DELETE FROM categories WHERE NOT is_system;
DELETE FROM connections WHERE NOT is_active;

-- Never imported: the next sync reads the whole history again.
UPDATE connections SET
  last_ingest_at = NULL, last_success_at = NULL, last_check_at = NULL,
  provider_updated_at = NULL, next_auto_sync_at = NULL,
  health = 'UNKNOWN', error_code = NULL, error_message = NULL;
