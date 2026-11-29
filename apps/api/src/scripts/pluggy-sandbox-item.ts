#!/usr/bin/env tsx
/**
 * Creates a test item on Pluggy's sandbox connector ("Pluggy Bank") and prints its id, so the
 * whole flow can be tried without a real bank. Uses PLUGGY_CLIENT_ID/SECRET from apps/api/.env.
 *
 *   npm run pluggy:sandbox-item -w apps/api            # user-ok / password-ok (success)
 *   SANDBOX_USER=user-locked npm run pluggy:sandbox-item -w apps/api   # simulate errors
 *
 * Sandbox credentials are Pluggy's public test values (docs.pluggy.ai, "Sandbox").
 * Note: whether the Meu Pluggy demo app may create sandbox items was not verified; if Pluggy
 * refuses, the error is printed and nothing else happens.
 */
import 'dotenv/config';
import { PluggyClient } from '../pluggy/client.js';

async function main() {
  const clientId = process.env.PLUGGY_CLIENT_ID;
  const clientSecret = process.env.PLUGGY_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('Defina PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET em apps/api/.env');
  const client = new PluggyClient({ clientId, clientSecret, baseUrl: process.env.PLUGGY_BASE_URL });

  const connectors = await client.listConnectors({ sandbox: true });
  const bank = connectors.find((c) => /pluggy bank/i.test(c.name) && !c.isOpenFinance) ?? connectors.find((c) => /pluggy bank/i.test(c.name));
  if (!bank) throw new Error(`Conector sandbox "Pluggy Bank" não encontrado (${connectors.length} conectores sandbox listados)`);

  const fields = bank.credentials ?? [];
  const parameters: Record<string, string> = {};
  for (const f of fields) {
    if (f.optional) continue;
    parameters[f.name] = f.type === 'password' ? process.env.SANDBOX_PASSWORD ?? 'password-ok' : process.env.SANDBOX_USER ?? 'user-ok';
  }
  console.log(`Conector: ${bank.name} (#${bank.id}); campos: ${fields.map((f) => f.name).join(', ') || 'nenhum'}`);

  let item = await client.createItem(bank.id, parameters);
  console.log(`Item criado: ${item.id}. Aguardando a coleta…`);
  for (let i = 0; i < 40 && item.status === 'UPDATING'; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    item = await client.getItem(item.id);
  }
  console.log(`Status: ${item.status} / ${item.executionStatus ?? '-'}`);
  console.log(`\nCole este ID na tela Conexões do Recta:\n${item.id}`);
}

main().catch((error) => {
  console.error('Falhou:', error instanceof Error ? error.message : error);
  process.exit(1);
});
