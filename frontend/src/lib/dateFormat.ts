/**
 * Shared date, time, and timezone formatting utilities for OpenChat.
 */

export const TIMEZONE_STORAGE_KEY = 'openchat_timezone';

export const TIMEZONE_OPTIONS: { value: string; label: string }[] = [
  { value: 'auto', label: 'Auto-detect (Device Location)' },
  { value: 'Asia/Kolkata', label: 'IST — India Standard Time (UTC+05:30)' },
  { value: 'UTC', label: 'UTC — Coordinated Universal Time' },
  { value: 'Asia/Dubai', label: 'GST — Dubai (UTC+04:00)' },
  { value: 'Asia/Singapore', label: 'SGT — Singapore (UTC+08:00)' },
  { value: 'Europe/London', label: 'GMT/BST — London' },
  { value: 'America/New_York', label: 'EST/EDT — New York' },
  { value: 'America/Los_Angeles', label: 'PST/PDT — Los Angeles' },
  { value: 'Australia/Sydney', label: 'AEST/AEDT — Sydney' },
];

export function getBrowserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export function getStoredTimeZonePreference(): string {
  if (typeof window === 'undefined') return 'auto';
  try {
    return window.localStorage.getItem(TIMEZONE_STORAGE_KEY) || 'auto';
  } catch {
    return 'auto';
  }
}

export function setPreferredTimeZone(pref: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TIMEZONE_STORAGE_KEY, pref || 'auto');
    window.dispatchEvent(new CustomEvent('openchat-timezone-change', { detail: pref || 'auto' }));
  } catch {
    // ignore storage errors
  }
}

export function getPreferredTimeZone(override?: string): string {
  if (override && override !== 'auto') return override;
  const pref = getStoredTimeZonePreference();
  if (pref && pref !== 'auto') return pref;
  return getBrowserTimeZone();
}

export function getTimeZoneShortLabel(tz: string): string {
  if (tz === 'Asia/Kolkata') return 'IST';
  if (tz === 'UTC') return 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value || tz;
  } catch {
    return tz;
  }
}

export function parseSafeDate(value?: string | Date | null): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  // Ensure ISO timestamps without timezone suffix are treated as UTC
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const normalized =
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw) && !/[Zz]|[+-]\d{2}:?\d{2}$/.test(raw)
      ? `${raw}Z`
      : raw;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getDateKeyInTimeZone(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '0000';
  const month = parts.find((p) => p.type === 'month')?.value ?? '00';
  const day = parts.find((p) => p.type === 'day')?.value ?? '00';
  return `${year}-${month}-${day}`;
}

/**
 * Formats an activity timestamp compactly:
 * - Today: "08:20 PM · 2h ago"
 * - Yesterday: "Yesterday · 08:20 PM"
 * - Earlier (same year): "Nov 25 · 08:20 PM"
 * - Older years: "Nov 25, 2025 · 08:20 PM"
 */
export function formatActivityTimestamp(
  value?: string | Date | null,
  timeZone?: string,
  nowDate: Date = new Date()
): string {
  const date = parseSafeDate(value);
  if (!date) return '—';

  const resolvedTz = getPreferredTimeZone(timeZone);
  const tzOption = resolvedTz ? { timeZone: resolvedTz } : {};
  let timeStr: string;
  try {
    timeStr = new Intl.DateTimeFormat('en-US', {
      ...tzOption,
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    timeStr = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  }

  let dateKey: string;
  let todayKey: string;
  let yesterdayKey: string;
  try {
    dateKey = getDateKeyInTimeZone(date, resolvedTz);
    todayKey = getDateKeyInTimeZone(nowDate, resolvedTz);
    const yesterdayDate = new Date(nowDate.getTime() - 86400_000);
    yesterdayKey = getDateKeyInTimeZone(yesterdayDate, resolvedTz);
  } catch {
    dateKey = getDateKeyInTimeZone(date);
    todayKey = getDateKeyInTimeZone(nowDate);
    yesterdayKey = getDateKeyInTimeZone(new Date(nowDate.getTime() - 86400_000));
  }

  if (dateKey === todayKey) {
    const diffMs = Math.max(0, nowDate.getTime() - date.getTime());
    const diffMins = Math.floor(diffMs / 60000);
    const rel =
      diffMins < 1
        ? 'just now'
        : diffMins < 60
        ? `${diffMins}m ago`
        : `${Math.floor(diffMins / 60)}h ago`;
    return `${timeStr} · ${rel}`;
  }

  if (dateKey === yesterdayKey) {
    return `Yesterday · ${timeStr}`;
  }

  const sameYear = dateKey.slice(0, 4) === todayKey.slice(0, 4);
  try {
    const datePart = new Intl.DateTimeFormat('en-US', {
      ...tzOption,
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date);
    return `${datePart} · ${timeStr}`;
  } catch {
    const datePart = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date);
    return `${datePart} · ${timeStr}`;
  }
}

/**
 * Formats a compact message/conversation timestamp in the user's preferred/detected timezone.
 */
export function formatCompactTimestamp(value?: string | Date | null, timeZone?: string): string {
  const date = parseSafeDate(value);
  if (!date) return '';
  const now = new Date();
  const diffMs = Math.max(0, now.getTime() - date.getTime());
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;

  const resolvedTz = getPreferredTimeZone(timeZone);
  try {
    const dateKey = getDateKeyInTimeZone(date, resolvedTz);
    const todayKey = getDateKeyInTimeZone(now, resolvedTz);
    const yesterdayKey = getDateKeyInTimeZone(new Date(now.getTime() - 86400_000), resolvedTz);
    const timeStr = new Intl.DateTimeFormat('en-US', {
      timeZone: resolvedTz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    if (dateKey === todayKey) return timeStr;
    if (dateKey === yesterdayKey) return `Yesterday ${timeStr}`;
    const sameYear = dateKey.slice(0, 4) === todayKey.slice(0, 4);
    const dateStr = new Intl.DateTimeFormat('en-US', {
      timeZone: resolvedTz,
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date);
    return `${dateStr} · ${timeStr}`;
  } catch {
    return date.toLocaleString();
  }
}
