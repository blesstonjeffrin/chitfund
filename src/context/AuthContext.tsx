import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, setApiPreviewMode } from '@/lib/api';
import type { AuthUser, PermissionKey } from '@shared/types';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  needsInitialSetup: boolean;
  isDevPreview: boolean;
  refreshSession: () => Promise<void>;
  enterDevPreview: () => void;
  login: (identifier: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  hasPermission: (permission: PermissionKey) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsInitialSetup, setNeedsInitialSetup] = useState(false);
  const [isDevPreview, setIsDevPreview] = useState(false);

  const enterDevPreview = useCallback(() => {
    if (!import.meta.env.DEV) return;
    void import('@/lib/devPreviewUser').then(({ DEV_PREVIEW_ADMIN_USER }) => {
      setApiPreviewMode(true);
      setIsDevPreview(true);
      setUser(DEV_PREVIEW_ADMIN_USER);
      setNeedsInitialSetup(false);
      setLoading(false);
    });
  }, []);

  const refreshSession = useCallback(async () => {
    setLoading(true);
    setApiPreviewMode(false);
    setIsDevPreview(false);
    try {
      const status = await api.get<{ needsInitialSetup: boolean }>('/api/auth/status');
      setNeedsInitialSetup(status.needsInitialSetup);
      if (status.needsInitialSetup) {
        setUser(null);
        return;
      }
      const me = await api.get<{ user: AuthUser }>('/api/auth/me');
      setUser(me.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = async (identifier: string, password: string) => {
    setApiPreviewMode(false);
    const res = await api.post<{ user: AuthUser }>('/api/auth/login', { identifier, password });
    setIsDevPreview(false);
    setUser(res.user);
    setNeedsInitialSetup(false);
  };

  const logout = async () => {
    try {
      if (!isDevPreview) {
        await api.post('/api/auth/logout');
      }
    } finally {
      setApiPreviewMode(false);
      setIsDevPreview(false);
      setUser(null);
    }
  };

  const hasPermission = (permission: PermissionKey) => {
    return Boolean(user?.permissions.includes(permission));
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        needsInitialSetup,
        isDevPreview,
        refreshSession,
        enterDevPreview,
        login,
        logout,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
