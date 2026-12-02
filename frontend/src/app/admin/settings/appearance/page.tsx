'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { Card, CardContent } from '@/components/Card';
import { Button } from '@/components/Button';
import { Badge } from '@/components/Badge';
import {
  DEFAULT_THEME_COLORS,
  deriveCustomColors,
  isValidHexColor,
  THEME_PRESETS,
  ThemeColors,
} from '@/lib/theme';

export default function AppearanceSettingsPage() {
  const { user, isLoading: authLoading } = useAuth();
  const router = useRouter();
  const { theme, presets, saveTheme, resetTheme } = useTheme();

  const [selectedPreset, setSelectedPreset] = useState<string>(theme.preset || 'deep_indigo');
  const [customPrimary, setCustomPrimary] = useState<string>(theme.colors?.primary || DEFAULT_THEME_COLORS.primary);
  const [customAccent, setCustomAccent] = useState<string>(theme.colors?.accent || DEFAULT_THEME_COLORS.accent);
  const [isSaving, setIsSaving] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!authLoading && user && user.role !== 'admin' && user.role !== 'super_admin') {
      router.replace('/agent');
    }
  }, [user, authLoading, router]);

  useEffect(() => {
    setSelectedPreset(theme.preset || 'deep_indigo');
    setCustomPrimary(theme.colors?.primary || DEFAULT_THEME_COLORS.primary);
    setCustomAccent(theme.colors?.accent || DEFAULT_THEME_COLORS.accent);
  }, [theme]);

  const availablePresets = presets.length > 0 ? presets : THEME_PRESETS;

  const previewColors: ThemeColors = useMemo(() => {
    if (selectedPreset === 'custom') {
      return deriveCustomColors(customPrimary, customAccent, DEFAULT_THEME_COLORS);
    }
    const found = availablePresets.find((p) => p.id === selectedPreset);
    return found ? found.colors : DEFAULT_THEME_COLORS;
  }, [selectedPreset, customPrimary, customAccent, availablePresets]);

  const primaryValid = isValidHexColor(customPrimary);
  const accentValid = isValidHexColor(customAccent);
  const canSave = selectedPreset !== 'custom' || (primaryValid && accentValid);

  const handleSelectPreset = (presetId: string) => {
    setSelectedPreset(presetId);
    setMessage(null);
    const found = availablePresets.find((p) => p.id === presetId);
    if (found) {
      setCustomPrimary(found.colors.primary);
      setCustomAccent(found.colors.accent);
    }
  };

  const handleSave = async () => {
    if (!canSave) {
      setMessage({ type: 'error', text: 'Please enter valid 6-digit hex colors (e.g. #243B8A).' });
      return;
    }
    setIsSaving(true);
    setMessage(null);
    try {
      const payload =
        selectedPreset === 'custom'
          ? { preset: 'custom', primary: customPrimary.trim().toUpperCase(), accent: customAccent.trim().toUpperCase() }
          : { preset: selectedPreset };
      const saved = await saveTheme(payload);
      setMessage({
        type: 'success',
        text: `Organization theme "${saved.name}" saved and applied across all users and the customer widget.`,
      });
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save organization theme',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setIsResetting(true);
    setMessage(null);
    try {
      const reset = await resetTheme();
      setSelectedPreset(reset.preset);
      setCustomPrimary(reset.colors.primary);
      setCustomAccent(reset.colors.accent);
      setMessage({
        type: 'success',
        text: 'Organization theme reset to Deep Indigo default.',
      });
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to reset theme',
      });
    } finally {
      setIsResetting(false);
    }
  };

  if (authLoading || !user || (user.role !== 'admin' && user.role !== 'super_admin')) {
    return null;
  }

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Settings → Appearance
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mt-0.5">
            Application Theme
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Customize the organization-wide color palette for Admin, Agent, and Customer Widget interfaces.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <Button
            variant="outline"
            onClick={handleReset}
            disabled={isResetting || isSaving}
            data-testid="theme-reset-btn"
          >
            {isResetting ? 'Resetting…' : 'Reset to Default'}
          </Button>
          <Button
            variant="primary"
            onClick={handleSave}
            disabled={!canSave || isSaving || isResetting}
            data-testid="theme-save-btn"
          >
            {isSaving ? 'Saving…' : 'Save Theme'}
          </Button>
        </div>
      </div>

      {message && (
        <div
          role="alert"
          className={`rounded-lg border px-4 py-3 text-sm font-medium ${
            message.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Presets + Custom Colors */}
        <div className="lg:col-span-6 space-y-6">
          <Card>
            <CardContent className="p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Preset Themes
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Coordinated palettes designed for accessible contrast and low eye strain.
                  </p>
                </div>
                <Badge variant="default" className="text-[11px]">
                  Active: {theme.name}
                </Badge>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {availablePresets.map((preset) => {
                  const isSelected = selectedPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset.id)}
                      data-testid={`theme-preset-${preset.id}`}
                      className={`text-left rounded-xl border p-3.5 transition-all ${
                        isSelected
                          ? 'border-[var(--color-primary)] bg-[var(--color-primary-soft)]/60 ring-1 ring-[var(--color-primary)]'
                          : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">
                          {preset.name}
                        </span>
                        {preset.is_default && (
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            Default
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 mb-2">
                        <span
                          className="h-5 w-5 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.colors.primary }}
                          title={`Primary: ${preset.colors.primary}`}
                        />
                        <span
                          className="h-5 w-5 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.colors.accent }}
                          title={`Accent: ${preset.colors.accent}`}
                        />
                        <span
                          className="h-5 w-5 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.colors.primary_soft }}
                          title={`Soft: ${preset.colors.primary_soft}`}
                        />
                        <span
                          className="h-5 w-5 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.colors.background }}
                          title={`Background: ${preset.colors.background}`}
                        />
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                        {preset.description}
                      </p>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setSelectedPreset('custom')}
                  data-testid="theme-preset-custom"
                  className={`text-left rounded-xl border p-3.5 transition-all ${
                    selectedPreset === 'custom'
                      ? 'border-[var(--color-primary)] bg-[var(--color-primary-soft)]/60 ring-1 ring-[var(--color-primary)]'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">
                      Custom Colors
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 mb-2">
                    <span
                      className="h-5 w-5 rounded-full border border-black/10"
                      style={{ backgroundColor: primaryValid ? customPrimary : '#243B8A' }}
                    />
                    <span
                      className="h-5 w-5 rounded-full border border-black/10"
                      style={{ backgroundColor: accentValid ? customAccent : '#3B82F6' }}
                    />
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Pick custom Primary and Accent brand hex colors.
                  </p>
                </button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-5 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Custom Brand Colors
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Adjust primary and accent colors. Hover and soft tint tokens are derived automatically.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Primary Color
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label="Primary color picker"
                      value={primaryValid ? customPrimary : '#243B8A'}
                      onChange={(e) => {
                        setSelectedPreset('custom');
                        setCustomPrimary(e.target.value.toUpperCase());
                      }}
                      className="h-9 w-11 rounded border border-slate-300 dark:border-slate-700 cursor-pointer bg-transparent p-0.5"
                    />
                    <input
                      type="text"
                      aria-label="Primary color hex"
                      data-testid="custom-primary-hex"
                      value={customPrimary}
                      onChange={(e) => {
                        setSelectedPreset('custom');
                        setCustomPrimary(e.target.value);
                      }}
                      placeholder="#243B8A"
                      className={`flex-1 rounded-lg border px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-800 ${
                        primaryValid
                          ? 'border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white'
                          : 'border-rose-400 text-rose-700'
                      }`}
                    />
                  </div>
                  {!primaryValid && (
                    <p className="text-[11px] text-rose-600 mt-1">Must be a 6-digit hex (e.g. #243B8A)</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Accent Color
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label="Accent color picker"
                      value={accentValid ? customAccent : '#3B82F6'}
                      onChange={(e) => {
                        setSelectedPreset('custom');
                        setCustomAccent(e.target.value.toUpperCase());
                      }}
                      className="h-9 w-11 rounded border border-slate-300 dark:border-slate-700 cursor-pointer bg-transparent p-0.5"
                    />
                    <input
                      type="text"
                      aria-label="Accent color hex"
                      data-testid="custom-accent-hex"
                      value={customAccent}
                      onChange={(e) => {
                        setSelectedPreset('custom');
                        setCustomAccent(e.target.value);
                      }}
                      placeholder="#3B82F6"
                      className={`flex-1 rounded-lg border px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-800 ${
                        accentValid
                          ? 'border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white'
                          : 'border-rose-400 text-rose-700'
                      }`}
                    />
                  </div>
                  {!accentValid && (
                    <p className="text-[11px] text-rose-600 mt-1">Must be a 6-digit hex (e.g. #3B82F6)</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right: Isolated Live Theme Preview */}
        <div className="lg:col-span-6">
          <Card className="overflow-hidden">
            <CardContent className="p-0">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Live Theme Preview
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Preview changes safely before saving organization-wide.
                  </p>
                </div>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  {selectedPreset === 'custom' ? 'Custom' : availablePresets.find((p) => p.id === selectedPreset)?.name}
                </span>
              </div>

              {/* Isolated Preview Canvas */}
              <div
                data-testid="theme-live-preview"
                className="p-4 space-y-4"
                style={{
                  backgroundColor: previewColors.background,
                  color: previewColors.text,
                }}
              >
                {/* Mini Navigation + Header */}
                <div
                  className="rounded-xl border overflow-hidden shadow-2xs"
                  style={{
                    backgroundColor: previewColors.surface,
                    borderColor: previewColors.border,
                  }}
                >
                  <div className="flex">
                    {/* Mini Sidebar */}
                    <div className="w-36 bg-slate-900 text-slate-200 p-3 space-y-1.5 flex-shrink-0">
                      <div className="flex items-center gap-2 pb-2 mb-2 border-b border-slate-800">
                        <span
                          className="h-6 w-6 rounded-md flex items-center justify-center text-white text-xs font-bold"
                          style={{ backgroundColor: previewColors.primary }}
                        >
                          O
                        </span>
                        <span className="text-xs font-semibold text-white">OpenChat</span>
                      </div>
                      <div className="px-2 py-1.5 rounded text-[11px] text-slate-400">Dashboard</div>
                      <div
                        className="px-2 py-1.5 rounded text-[11px] font-semibold text-white"
                        style={{ backgroundColor: previewColors.primary }}
                      >
                        Conversations
                      </div>
                      <div className="px-2 py-1.5 rounded text-[11px] text-slate-400">Agents</div>
                    </div>

                    {/* Mini Workspace Content */}
                    <div className="flex-1 p-3 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-bold" style={{ color: previewColors.text }}>
                            All Unresolved
                          </div>
                          <div className="text-[11px]" style={{ color: previewColors.text_secondary }}>
                            52 conversations · Live queue
                          </div>
                        </div>
                        <button
                          type="button"
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white transition-colors"
                          style={{ backgroundColor: previewColors.primary }}
                        >
                          Primary Action
                        </button>
                      </div>

                      {/* Selected Conversation Card */}
                      <div
                        className="rounded-lg border p-2.5 flex items-center justify-between gap-2"
                        style={{
                          backgroundColor: previewColors.primary_soft,
                          borderColor: previewColors.border,
                        }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold" style={{ color: previewColors.text }}>
                              John Doe
                            </span>
                            <span
                              className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold text-white"
                              style={{ backgroundColor: previewColors.accent }}
                            >
                              2 new
                            </span>
                          </div>
                          <p className="text-[11px] truncate" style={{ color: previewColors.text_secondary }}>
                            Need help with recent order status
                          </p>
                        </div>
                        <span
                          className="text-[11px] font-medium underline cursor-pointer flex-shrink-0"
                          style={{ color: previewColors.accent }}
                        >
                          View →
                        </span>
                      </div>

                      {/* Semantic Statuses (Preserved) */}
                      <div
                        className="rounded-lg border p-2.5 space-y-2"
                        style={{
                          backgroundColor: previewColors.surface,
                          borderColor: previewColors.border,
                        }}
                      >
                        <div className="text-[11px] font-medium" style={{ color: previewColors.text_secondary }}>
                          Semantic Status Colors (Always Preserved)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                            Resolved
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                            Pending
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-50 text-rose-700 border border-rose-200">
                            Urgent
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-sky-50 text-sky-700 border border-sky-200">
                            Open
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
