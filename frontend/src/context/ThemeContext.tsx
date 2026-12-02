'use client';

import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import { themeApi } from '@/lib/api';
import {
  applyThemeToDocument,
  DEFAULT_THEME,
  OrganizationTheme,
  THEME_PRESETS,
  ThemePreset,
} from '@/lib/theme';

interface ThemeContextValue {
  theme: OrganizationTheme;
  presets: ThemePreset[];
  isLoading: boolean;
  refreshTheme: () => Promise<void>;
  saveTheme: (payload: { preset: string; primary?: string; accent?: string }) => Promise<OrganizationTheme>;
  resetTheme: () => Promise<OrganizationTheme>;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

const THEME_CACHE_KEY = 'openchat_org_theme_cache_v1';

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<OrganizationTheme>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem(THEME_CACHE_KEY);
        if (cached) {
          const parsed = JSON.parse(cached) as OrganizationTheme;
          if (parsed?.colors?.primary) {
            return parsed;
          }
        }
      } catch {
        // Ignore storage errors
      }
    }
    return DEFAULT_THEME;
  });
  const [presets, setPresets] = useState<ThemePreset[]>(THEME_PRESETS);
  const [isLoading, setIsLoading] = useState(true);

  const applyAndCache = useCallback((nextTheme: OrganizationTheme) => {
    setTheme(nextTheme);
    if (nextTheme.presets && nextTheme.presets.length > 0) {
      setPresets(nextTheme.presets);
    }
    applyThemeToDocument(nextTheme);
    try {
      localStorage.setItem(
        THEME_CACHE_KEY,
        JSON.stringify({
          preset: nextTheme.preset,
          name: nextTheme.name,
          colors: nextTheme.colors,
        })
      );
    } catch {
      // Ignore storage errors
    }
  }, []);

  const refreshTheme = useCallback(async () => {
    try {
      const data = await themeApi.get();
      if (data?.colors) {
        applyAndCache(data);
      }
    } catch {
      // Fallback to current/default theme
      applyThemeToDocument(theme);
    } finally {
      setIsLoading(false);
    }
  }, [applyAndCache, theme]);

  useEffect(() => {
    applyThemeToDocument(theme);
    refreshTheme();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveTheme = useCallback(
    async (payload: { preset: string; primary?: string; accent?: string }) => {
      const updated = await themeApi.update(payload);
      applyAndCache(updated);
      return updated;
    },
    [applyAndCache]
  );

  const resetTheme = useCallback(async () => {
    const reset = await themeApi.reset();
    applyAndCache(reset);
    return reset;
  }, [applyAndCache]);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        presets,
        isLoading,
        refreshTheme,
        saveTheme,
        resetTheme,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
