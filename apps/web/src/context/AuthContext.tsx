import { createContext, useCallback, useContext, useEffect, useMemo, useState, ReactNode } from 'react';
import { apiClient, SESSION_EXPIRED_EVENT } from '../utils/api';
import { AuthContextType, LocalUser, SessionStatus } from '../types';
import { queryClient } from '../lib/queryClient';
import { clearUserFromLocalStorage } from '../hooks/api/useUsers';

const OWNER: LocalUser = { uid: 'local-owner', email: 'owner@recta.local', displayName: null };

interface SessionPayload {
  expiresAt: string;
  serverTime: string;
}

/** Error thrown by login/unlock. `retryAfter` (seconds) is set when attempts are throttled. */
export class LoginError extends Error {
  constructor(message: string, public readonly code?: string, public readonly retryAfter?: number) {
    super(message);
    this.name = 'LoginError';
  }
}

/** Converts the server expiry to this browser's clock, so a skewed clock does not matter. */
const toLocalExpiry = ({ expiresAt, serverTime }: SessionPayload) =>
  Date.now() + (Date.parse(expiresAt) - Date.parse(serverTime));

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export const useAuth = (): AuthContextType => useContext(AuthContext);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [expiresAt, setExpiresAt] = useState<number | null>(null);

  const startSession = useCallback((payload: SessionPayload) => {
    setExpiresAt(toLocalExpiry(payload));
    setStatus('authenticated');
  }, []);

  const requestSession = useCallback(async (password: string) => {
    try {
      const response = await apiClient.post<SessionPayload>('/auth/login', { password });
      return response.data!;
    } catch (error) {
      const e = error as Error & { status?: number; code?: string; data?: { error?: { retryAfter?: number } } };
      throw new LoginError(e.message, e.code, e.data?.error?.retryAfter);
    }
  }, []);

  const login = useCallback(async (password: string) => {
    const payload = await requestSession(password);
    startSession(payload);
  }, [requestSession, startSession]);

  const unlock = useCallback(async (password: string) => {
    const payload = await requestSession(password);
    startSession(payload);
    // Data may have changed while locked; refetch what is on screen.
    await queryClient.invalidateQueries();
  }, [requestSession, startSession]);

  const logout = useCallback(async () => {
    try {
      await apiClient.post('/auth/logout', {});
    } catch {
      // The session is dropped locally either way.
    }
    queryClient.clear();
    clearUserFromLocalStorage();
    // Leftovers of the multi-household app.
    localStorage.removeItem('household_id');
    localStorage.removeItem('household_id_timestamp');
    sessionStorage.clear();
    setExpiresAt(null);
    setStatus('unauthenticated');
  }, []);

  // Startup: is there a valid session cookie?
  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<SessionPayload>('/auth/session')
      .then(async (response) => {
        if (cancelled) return;
        startSession(response.data!);
      })
      .catch(() => {
        if (!cancelled) setStatus('unauthenticated');
      });
    return () => {
      cancelled = true;
    };
  }, [startSession]);

  // Lock exactly at expiry.
  useEffect(() => {
    if (status !== 'authenticated' || expiresAt === null) return;
    const timeout = window.setTimeout(() => setStatus('locked'), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [status, expiresAt]);

  // Any 401 from the API (revoked session, server restart with a new password, clock drift).
  useEffect(() => {
    const onExpired = () => setStatus((current) => (current === 'authenticated' ? 'locked' : current));
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  const value: AuthContextType = useMemo(
    () => ({
      currentUser: status === 'authenticated' || status === 'locked' ? OWNER : null,
      status,
      expiresAt,
      login,
      unlock,
      logout,
    }),
    [status, expiresAt, login, unlock, logout],
  );

  return <AuthContext.Provider value={value}>{status !== 'loading' && children}</AuthContext.Provider>;
};
