import type { PluggyAccount, PluggyItem } from '../pluggy/types.js';

/**
 * Meu Pluggy proxy items all report the connector "MeuPluggy" (#200), so the institution is
 * recognized from the bank code (COMPE) in the account's transfer number ("<compe>/<agência>/<conta>").
 */
export const MEUPLUGGY_CONNECTOR_ID = 200;

interface Institution {
  name: string;
  color: string;
}

const BY_COMPE: Record<string, Institution> = {
  '001': { name: 'Banco do Brasil', color: '#F8D117' },
  '033': { name: 'Santander', color: '#EC0000' },
  '077': { name: 'Inter', color: '#FF7A00' },
  '102': { name: 'XP', color: '#1D1D1B' },
  '104': { name: 'Caixa', color: '#005CA9' },
  '208': { name: 'BTG Pactual', color: '#0D2240' },
  '212': { name: 'Banco Original', color: '#00A651' },
  '237': { name: 'Bradesco', color: '#CC092F' },
  '260': { name: 'Nubank', color: '#820AD1' },
  '290': { name: 'PagBank', color: '#1BB99A' },
  '323': { name: 'Mercado Pago', color: '#00B1EA' },
  '336': { name: 'C6 Bank', color: '#242424' },
  '341': { name: 'Itaú', color: '#EC7000' },
  '380': { name: 'PicPay', color: '#21C25E' },
  '422': { name: 'Safra', color: '#0F2A4A' },
  '655': { name: 'Neon', color: '#00A5E3' },
  '748': { name: 'Sicredi', color: '#3FA110' },
  '756': { name: 'Sicoob', color: '#003641' },
};

export function compeOf(account: Pick<PluggyAccount, 'bankData'>): string | null {
  const transfer = account.bankData?.transferNumber;
  const code = transfer?.split('/')[0]?.trim();
  return code && /^\d{3}$/.test(code) ? code : null;
}

/** Institution of a connection: the real connector, or (Meu Pluggy) the bank code of its accounts. */
export function institutionOf(item: PluggyItem, accounts: PluggyAccount[]): { name: string | null; color: string | null } {
  if (item.connector && item.connector.id !== MEUPLUGGY_CONNECTOR_ID) {
    return { name: item.connector.name, color: item.connector.primaryColor ? `#${item.connector.primaryColor.replace('#', '').slice(0, 6)}` : null };
  }
  for (const a of accounts) {
    const compe = compeOf(a);
    if (compe && BY_COMPE[compe]) return BY_COMPE[compe];
    if (compe) return { name: `Banco ${compe}`, color: null };
  }
  return { name: null, color: null };
}

const SUBTYPE_LABEL: Record<string, string> = {
  CHECKING_ACCOUNT: 'Conta corrente',
  SAVINGS_ACCOUNT: 'Poupança',
};

const titleCase = (s: string) =>
  s
    .toLocaleLowerCase('pt-BR')
    .replace(/(^|\s)(\p{L})/gu, (_m, space: string, letter: string) => space + letter.toLocaleUpperCase('pt-BR'));

/** Raw name as the provider sends it (what was stored before an owner edit). */
export const providerName = (a: Pick<PluggyAccount, 'name' | 'marketingName'>) => (a.marketingName || a.name).slice(0, 100);

/**
 * Readable name for an imported account. Bank accounts: "<Banco> · Conta corrente". Cards keep
 * the product name, prefixed with the bank when it is not part of it ("basic" → "Nubank · Basic").
 */
export function displayNameOf(a: Pick<PluggyAccount, 'type' | 'subtype' | 'name' | 'marketingName'>, institution: string | null): string {
  if (a.type !== 'CREDIT') {
    const label = SUBTYPE_LABEL[a.subtype ?? ''] ?? 'Conta';
    return (institution ? `${institution} · ${label}` : titleCase(providerName(a))).slice(0, 100);
  }
  const product = providerName(a);
  const pretty = product === product.toLocaleLowerCase('pt-BR') || product === product.toLocaleUpperCase('pt-BR') ? titleCase(product) : product;
  if (!institution) return pretty.slice(0, 100);
  const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s/g, '');
  const firstWord = normalize(institution).slice(0, 4);
  return (normalize(pretty).includes(firstWord) ? pretty : `${institution} · ${pretty}`).slice(0, 100);
}
