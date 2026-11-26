import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { LoginResponse, MeResponse, Permission } from '@mcd/shared';
import { api, ApiRequestError, setCsrfToken } from './api';

interface AuthState {
  loading: boolean;
  me: MeResponse | null;
  refresh: () => Promise<void>;
  login: (username: string, password: string, remember: boolean) => Promise<LoginResponse>;
  logout: () => Promise<void>;
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setMe(await api<MeResponse>('/api/auth/me'));
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        setMe(null);
        setCsrfToken(undefined);
      } else {
        throw err;
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh().catch(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(
    async (username: string, password: string, remember: boolean) => {
      const res = await api<LoginResponse>('/api/auth/login', { method: 'POST', body: { username, password, remember } });
      await refresh();
      return res;
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } finally {
      setCsrfToken(undefined);
      setMe(null);
    }
  }, []);

  const can = useCallback(
    (permission: Permission) => me?.stage === 'done' && me.user.permissions.includes(permission),
    [me],
  );

  return <AuthContext.Provider value={{ loading, me, refresh, login, logout, can }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth hors de AuthProvider');
  return ctx;
}
