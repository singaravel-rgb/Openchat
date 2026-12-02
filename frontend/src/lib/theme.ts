export interface ThemeColors {
  primary: string;
  primary_hover: string;
  accent: string;
  primary_soft: string;
  background: string;
  surface: string;
  text: string;
  text_secondary: string;
  border: string;
}

export interface ThemePreset {
  id: string;
  name: string;
  description: string;
  is_default?: boolean;
  colors: ThemeColors;
}

export interface OrganizationTheme {
  preset: string;
  name: string;
  colors: ThemeColors;
  presets?: ThemePreset[];
}

export const DEFAULT_THEME_COLORS: ThemeColors = {
  primary: '#243B8A',
  primary_hover: '#1E3275',
  accent: '#3B82F6',
  primary_soft: '#EAF0FF',
  background: '#F5F7FC',
  surface: '#FFFFFF',
  text: '#172554',
  text_secondary: '#64748B',
  border: '#DCE3F0',
};

export const DEFAULT_THEME: OrganizationTheme = {
  preset: 'deep_indigo',
  name: 'Deep Indigo',
  colors: DEFAULT_THEME_COLORS,
};

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'deep_indigo',
    name: 'Deep Indigo',
    description: 'Calm, authoritative indigo and electric blue workspace theme.',
    is_default: true,
    colors: DEFAULT_THEME_COLORS,
  },
  {
    id: 'ocean_teal',
    name: 'Ocean Teal',
    description: 'Balanced deep teal and seafoam palette for long support sessions.',
    colors: {
      primary: '#0F5C6E',
      primary_hover: '#0B4755',
      accent: '#0D9488',
      primary_soft: '#E6F6F5',
      background: '#F4F9F9',
      surface: '#FFFFFF',
      text: '#0F2D37',
      text_secondary: '#5B7078',
      border: '#D5E5E7',
    },
  },
  {
    id: 'emerald',
    name: 'Emerald',
    description: 'Fresh forest green and mint surface palette.',
    colors: {
      primary: '#166534',
      primary_hover: '#14532D',
      accent: '#10B981',
      primary_soft: '#ECFDF5',
      background: '#F4FBF7',
      surface: '#FFFFFF',
      text: '#143324',
      text_secondary: '#5E7468',
      border: '#D4E8DC',
    },
  },
  {
    id: 'royal_violet',
    name: 'Royal Violet',
    description: 'Refined plum and soft violet palette with crisp contrast.',
    colors: {
      primary: '#4C2889',
      primary_hover: '#3B1E6D',
      accent: '#7C3AED',
      primary_soft: '#F3EEFF',
      background: '#F8F6FC',
      surface: '#FFFFFF',
      text: '#271549',
      text_secondary: '#6A5F80',
      border: '#E2DBF0',
    },
  },
  {
    id: 'slate_blue',
    name: 'Slate Blue',
    description: 'Minimalist slate and cool steel palette.',
    colors: {
      primary: '#334155',
      primary_hover: '#1E293B',
      accent: '#475569',
      primary_soft: '#EEF2F6',
      background: '#F6F8FA',
      surface: '#FFFFFF',
      text: '#0F172A',
      text_secondary: '#64748B',
      border: '#DCE2EA',
    },
  },
];

export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

export function isValidHexColor(value: string): boolean {
  return HEX_COLOR_REGEX.test(value.trim());
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

export function deriveCustomColors(primary: string, accent: string, base: ThemeColors = DEFAULT_THEME_COLORS): ThemeColors {
  const safePrimary = isValidHexColor(primary) ? primary.trim().toUpperCase() : base.primary;
  const safeAccent = isValidHexColor(accent) ? accent.trim().toUpperCase() : base.accent;
  const [pr, pg, pb] = hexToRgb(safePrimary);
  const primary_hover = rgbToHex(pr * 0.84, pg * 0.84, pb * 0.84);
  const primary_soft = rgbToHex(pr * 0.1 + 255 * 0.9, pg * 0.1 + 255 * 0.9, pb * 0.1 + 255 * 0.9);
  return {
    ...base,
    primary: safePrimary,
    primary_hover,
    accent: safeAccent,
    primary_soft,
  };
}

export function themeColorsToCssVars(colors: ThemeColors): Record<string, string> {
  return {
    '--color-primary': colors.primary,
    '--color-primary-hover': colors.primary_hover,
    '--color-accent': colors.accent,
    '--color-primary-soft': colors.primary_soft,
    '--color-background': colors.background,
    '--color-surface': colors.surface,
    '--color-text': colors.text,
    '--color-text-secondary': colors.text_secondary,
    '--color-border': colors.border,
  };
}

export function applyThemeToDocument(theme: OrganizationTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const vars = themeColorsToCssVars(theme.colors || DEFAULT_THEME_COLORS);
  Object.entries(vars).forEach(([key, val]) => {
    root.style.setProperty(key, val);
  });
}
