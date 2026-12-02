import { forwardRef, HTMLAttributes } from 'react';

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'ai' | 'agent' | 'customer' | 'system';
}

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className = '', variant = 'default', children, ...props }, ref) => {
    const variants: Record<string, string> = {
      default: 'bg-slate-100 text-slate-600 border border-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      primary: 'bg-sky-50 text-sky-700 border border-sky-200/70 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/50',
      success: 'bg-emerald-50 text-emerald-700 border border-emerald-200/70 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50',
      warning: 'bg-amber-50 text-amber-700 border border-amber-200/70 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/50',
      danger: 'bg-rose-50 text-rose-700 border border-rose-200/70 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/50',
      info: 'bg-slate-100 text-slate-700 border border-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      ai: 'bg-slate-100 text-slate-700 border border-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      agent: 'bg-slate-100 text-slate-700 border border-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      customer: 'bg-slate-100 text-slate-600 border border-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      system: 'bg-slate-100 text-slate-600 border border-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    };

    const variantStyle = variants[variant] || variants.default;

    return (
      <span
        ref={ref}
        className={`
          inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium
          ${variantStyle} ${className}
        `}
        {...props}
      >
        {children}
      </span>
    );
  }
);

Badge.displayName = 'Badge';

export function getStatusBadgeVariant(status: string): BadgeProps['variant'] {
  switch (status) {
    case 'open':
      return 'info'; // Sky / Cyan
    case 'assigned':
    case 'human_handling':
      return 'primary'; // Blue
    case 'pending':
    case 'waiting_on_customer':
    case 'on_hold':
      return 'warning'; // Amber / Orange
    case 'resolved':
      return 'success'; // Green
    case 'closed':
      return 'default'; // Slate / Gray
    case 'ai_handling':
      return 'ai'; // Purple
    default:
      return 'default';
  }
}

export function getSenderTypeBadgeVariant(type: string): BadgeProps['variant'] {
  switch (type) {
    case 'customer':
      return 'customer';
    case 'agent':
      return 'agent';
    case 'ai':
      return 'ai';
    case 'system':
      return 'system';
    default:
      return 'default';
  }
}