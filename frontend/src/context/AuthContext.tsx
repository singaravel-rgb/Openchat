'use client';

import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { agentApi, authApi } from '@/lib/api';
import type { User, Token } from '@/lib/types';

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  sessionExpired: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  clearSessionExpiry: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    const storedToken = localStorage.getItem('access_token');
    if (storedToken) {
      setToken(storedToken);
      authApi.me()
        .then(setUser)
        .catch((err) => {
          localStorage.removeItem('access_token');
          setToken(null);
          setUser(null);
          if (err instanceof Error && err.message.includes('Session expired')) {
            setSessionExpired(true);
          } else {
            setSessionExpired(true);
          }
        })
        .finally(() => setIsLoading(false));
    } else {
      setIsLoading(false);
    }
  }, []);

  const login = async (email: string, password: string) => {
    const { access_token } = await authApi.login(email, password);
    localStorage.setItem('access_token', access_token);
    setToken(access_token);
    setSessionExpired(false);
    const userData = await authApi.me();
    setUser(userData);
  };

  const logout = () => {
    const hasToken = typeof window !== 'undefined' && Boolean(localStorage.getItem('access_token'));
    if (hasToken) {
      authApi.logout().catch(() => {});
    }
    localStorage.removeItem('access_token');
    setToken(null);
    setUser(null);
    setSessionExpired(false);
  };

  const clearSessionExpiry = () => {
    setSessionExpired(false);
  };

  // Single deduplicated 30-second heartbeat for authenticated agents
  useEffect(() => {
    if (!token || !user || user.role !== 'agent') return;

    let cancelled = false;
    let inFlight = false;

    const sendHeartbeat = async () => {
      if (cancelled || inFlight) return;
      if (typeof window !== 'undefined' && !window.localStorage.getItem('access_token')) return;
      inFlight = true;
      try {
        const res = await agentApi.heartbeat();
        if (cancelled) return;
        setUser((prev) => {
          if (!prev || prev.id !== user.id) return prev;
          const prevProfile = prev.agent_profile;
          if (
            prevProfile &&
            prevProfile.is_available === res.is_available &&
            prevProfile.effective_status === res.effective_status &&
            prevProfile.admin_forced_offline === res.admin_forced_offline &&
            prevProfile.is_online === res.is_online
          ) {
            return prev;
          }
          return {
            ...prev,
            agent_profile: {
              ...(prevProfile || {
                is_approved: false,
                max_conversations: 5,
                active_conversations: 0,
              }),
              is_available: res.is_available,
              is_online: res.is_online,
              availability_status: res.availability_status as 'available' | 'busy' | 'offline',
              effective_status: res.effective_status,
              admin_forced_offline: res.admin_forced_offline,
              pause_auto_assignment: res.pause_auto_assignment,
              last_heartbeat_at: res.last_heartbeat_at,
            },
          };
        });
      } catch {
        // Temporary network interruption; backend expires heartbeat automatically after 90s
      } finally {
        inFlight = false;
      }
    };

    sendHeartbeat();
    const interval = setInterval(sendHeartbeat, 30000);

    const handleOnline = () => {
      sendHeartbeat();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [token, user?.id, user?.role]);

  return (
    <AuthContext.Provider value={{ user, token, isLoading, sessionExpired, login, logout, clearSessionExpiry }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}