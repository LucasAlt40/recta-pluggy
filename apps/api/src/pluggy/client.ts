import type { PluggyAccount, PluggyBill, PluggyConnector, PluggyInvestment, PluggyItem, PluggyPage, PluggyTransaction } from './types.js';

/**
 * Minimal Pluggy API client.
 * - The API key (POST /auth) lasts 2 h; it is cached in memory only and renewed 10 min early,
 *   or right away when a call answers 401.
 * - 429 waits for Retry-After (Pluggy always sends 60) once; 5xx and network errors retry with
 *   backoff. Everything else fails fast with a PluggyError the sync can classify.
 * - Credentials and the API key are never logged or put in error messages.
 */

export class PluggyError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'PluggyError';
  }
}

export interface PluggyClientOptions {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Waits between retries; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxRetries?: number;
}

const API_KEY_TTL_MS = 2 * 60 * 60_000;
const API_KEY_MARGIN_MS = 10 * 60_000;

export class PluggyClient {
  private apiKey: string | null = null;
  private apiKeyExpiresAt = 0;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: PluggyClientOptions) {
    this.baseUrl = (options.baseUrl ?? 'https://api.pluggy.ai').replace(/\/$/, '');
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async authenticate(): Promise<string> {
    const res = await this.raw('POST', '/auth', { clientId: this.options.clientId, clientSecret: this.options.clientSecret }, false);
    const body = (await res.json()) as { apiKey?: string };
    if (!body.apiKey) throw new PluggyError('Pluggy did not return an API key', res.status, 'AUTH_FAILED', false);
    this.apiKey = body.apiKey;
    this.apiKeyExpiresAt = Date.now() + API_KEY_TTL_MS - API_KEY_MARGIN_MS;
    return body.apiKey;
  }

  private async key(): Promise<string> {
    if (this.apiKey && Date.now() < this.apiKeyExpiresAt) return this.apiKey;
    return this.authenticate();
  }

  private async raw(method: string, path: string, body: unknown, withKey: boolean, key?: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 30_000);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(withKey && key ? { 'X-API-KEY': key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok && !(withKey && res.status === 401)) {
        let code = `HTTP_${res.status}`;
        let message = `Pluggy ${method} ${path.split('?')[0]} answered ${res.status}`;
        try {
          const err = (await res.clone().json()) as { code?: string | number; codeDescription?: string; message?: string };
          if (err.codeDescription) code = String(err.codeDescription);
          else if (typeof err.code === 'string') code = err.code;
          if (err.message) message = `${message}: ${err.message}`;
        } catch {
          // body was not JSON
        }
        const retryable = res.status === 429 || res.status >= 500;
        const error = new PluggyError(message, res.status, code, retryable);
        (error as PluggyError & { retryAfter?: number }).retryAfter = Number(res.headers.get('retry-after')) || undefined;
        throw error;
      }
      return res;
    } catch (error) {
      if (error instanceof PluggyError) throw error;
      const aborted = error instanceof Error && error.name === 'AbortError';
      throw new PluggyError(aborted ? 'Pluggy request timed out' : 'Could not reach Pluggy', null, aborted ? 'TIMEOUT' : 'NETWORK', true);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Authenticated request with key renewal and retries. */
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const maxRetries = this.options.maxRetries ?? 3;
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.raw(method, path, body, true, await this.key());
        if (res.status === 401) {
          if (renewed) throw new PluggyError('Pluggy rejected the API key', 401, 'UNAUTHORIZED', false);
          renewed = true;
          this.apiKey = null;
          continue;
        }
        return (await res.json()) as T;
      } catch (error) {
        if (!(error instanceof PluggyError) || !error.retryable || attempt >= maxRetries) throw error;
        const retryAfter = (error as PluggyError & { retryAfter?: number }).retryAfter;
        await this.sleep(error.status === 429 ? (retryAfter ?? 60) * 1000 : 1000 * 2 ** attempt);
      }
    }
  }

  getItem(itemId: string): Promise<PluggyItem> {
    return this.request('GET', `/items/${encodeURIComponent(itemId)}`);
  }

  /** All accounts of an item (pages of up to 500). */
  async listAccounts(itemId: string): Promise<PluggyAccount[]> {
    const all: PluggyAccount[] = [];
    for (let page = 1; ; page++) {
      const res = await this.request<PluggyPage<PluggyAccount>>('GET', `/accounts?itemId=${encodeURIComponent(itemId)}&pageSize=500&page=${page}`);
      all.push(...res.results);
      if (page >= (res.totalPages || 1)) return all;
    }
  }

  /** Connectors (institutions). `sandbox: true` lists the test ones (e.g. Pluggy Bank). */
  async listConnectors(query: { sandbox?: boolean; name?: string } = {}): Promise<PluggyConnector[]> {
    const params = new URLSearchParams();
    if (query.sandbox !== undefined) params.set('sandbox', String(query.sandbox));
    if (query.name) params.set('name', query.name);
    const res = await this.request<{ results: PluggyConnector[] }>('GET', `/connectors?${params}`);
    return res.results;
  }

  /** Creates an item with credentials. Used only by the sandbox helper script. */
  createItem(connectorId: number, parameters: Record<string, string>): Promise<PluggyItem> {
    return this.request('POST', '/items', { connectorId, parameters });
  }

  /**
   * Every transaction of an account in a date range (GET /v2/transactions, cursor pages of up
   * to 500). `next` may come as a cursor or as a URL carrying `after`; only the cursor is sent back.
   */
  async listTransactions(accountId: string, range: { dateFrom: string; dateTo?: string }): Promise<PluggyTransaction[]> {
    const all: PluggyTransaction[] = [];
    let after: string | null = null;
    for (let page = 0; page < 200; page++) {
      const q = new URLSearchParams({ accountId, dateFrom: range.dateFrom });
      if (range.dateTo) q.set('dateTo', range.dateTo);
      if (after) q.set('after', after);
      const res = await this.request<{ results: PluggyTransaction[]; next?: string | null }>('GET', `/v2/transactions?${q}`);
      all.push(...res.results);
      if (!res.next) return all;
      after = res.next.includes('after=') ? new URL(res.next, 'https://cursor.local').searchParams.get('after') : res.next;
      if (!after) return all;
    }
    throw new PluggyError('Too many transaction pages', null, 'PAGINATION_LIMIT', false);
  }

  /** Investment positions of an item (fixed income, funds, equities…). */
  async listInvestments(itemId: string): Promise<PluggyInvestment[]> {
    const all: PluggyInvestment[] = [];
    for (let page = 1; ; page++) {
      const res = await this.request<PluggyPage<PluggyInvestment>>('GET', `/investments?itemId=${encodeURIComponent(itemId)}&pageSize=500&page=${page}`);
      all.push(...res.results);
      if (page >= (res.totalPages || 1)) return all;
    }
  }

  /** Bills of a credit card account (closed bills; availability depends on the institution). */
  async listBills(accountId: string): Promise<PluggyBill[]> {
    const all: PluggyBill[] = [];
    for (let page = 1; ; page++) {
      const res = await this.request<PluggyPage<PluggyBill>>('GET', `/bills?accountId=${encodeURIComponent(accountId)}&pageSize=500&page=${page}`);
      all.push(...res.results);
      if (page >= (res.totalPages || 1)) return all;
    }
  }
}
