import type { ConnectionHealth } from '../generated/prisma/client.js';
import type { PluggyItem } from '../pluggy/types.js';

/** Execution statuses that only the owner can fix (reconnect, authorize, unlock). */
const NEEDS_OWNER = new Set([
  'INVALID_CREDENTIALS',
  'INVALID_CREDENTIALS_MFA',
  'ACCOUNT_LOCKED',
  'ACCOUNT_NEEDS_ACTION',
  'ACCOUNT_CREDENTIALS_RESET',
  'USER_AUTHORIZATION_NOT_GRANTED',
  'USER_AUTHORIZATION_REVOKED',
  'USER_AUTHORIZATION_PENDING',
  'USER_INPUT_TIMEOUT',
  'WAITING_USER_INPUT',
  'USER_NOT_SUPPORTED',
]);

/** Maps a Pluggy item to how Recta presents the connection. */
export function healthOf(item: Pick<PluggyItem, 'status' | 'executionStatus' | 'consentExpiresAt'>, now = new Date()): ConnectionHealth {
  if (item.consentExpiresAt && new Date(item.consentExpiresAt).getTime() <= now.getTime()) return 'NEEDS_ACTION';
  const exec = item.executionStatus ?? '';
  switch (item.status) {
    case 'UPDATING':
      return 'SYNCING';
    case 'LOGIN_ERROR':
    case 'WAITING_USER_INPUT':
      return 'NEEDS_ACTION';
    case 'OUTDATED':
      return NEEDS_OWNER.has(exec) ? 'NEEDS_ACTION' : 'ERROR';
    case 'UPDATED':
      return exec === 'PARTIAL_SUCCESS' ? 'PARTIAL' : 'OK';
    default:
      return 'UNKNOWN';
  }
}

/** Short Portuguese explanation shown in the UI. */
export function healthMessage(health: ConnectionHealth, item?: Pick<PluggyItem, 'executionStatus' | 'error'>): string | null {
  switch (health) {
    case 'NEEDS_ACTION':
      return item?.executionStatus === 'USER_AUTHORIZATION_PENDING'
        ? 'Aprove o acesso no app do banco.'
        : 'Reconecte esta instituição no Meu Pluggy.';
    case 'ERROR':
      return item?.error?.message ?? 'A instituição não respondeu na última tentativa. A Pluggy tenta de novo sozinha.';
    case 'PARTIAL':
      return 'Alguns dados não puderam ser coletados nesta atualização.';
    case 'SYNCING':
      return 'A Pluggy está coletando os dados agora.';
    default:
      return null;
  }
}
