/**
 * Shared date and time formatting utilities for OpenChat.
 */

function parseSafeDate(value?: string | Date | null): Date | null {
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

  const tzOption = timeZone ? { timeZone } : {};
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
    dateKey = getDateKeyInTimeZone(date, timeZone);
    todayKey = getDateKeyInTimeZone(nowDate, timeZone);
    const yesterdayDate = new Date(nowDate.getTime() - 86400_000);
    yesterdayKey = getDateKeyInTimeZone(yesterdayDate, timeZone);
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
