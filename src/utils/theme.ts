import type {TenantProfile} from '../types/models';

export const BRAND_COLOR_PRESETS = [
  {name: 'Verde Mercado', primary: '#047857', secondary: '#0f172a'},
  {name: 'Azul Atlântico', primary: '#0369a1', secondary: '#0f172a'},
  {name: 'Terracota Sul', primary: '#b45309', secondary: '#1e293b'},
  {name: 'Vermelho Rubi', primary: '#be123c', secondary: '#18181b'},
  {name: 'Índigo Comercial', primary: '#4338ca', secondary: '#0f172a'},
];

function hexToRgb(hex: string): {r: number; g: number; b: number} | null {
  const clean = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function darkenHex(hex: string, factor = 0.16): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return '#065f46';
  const r = Math.max(0, Math.round(rgb.r * (1 - factor)));
  const g = Math.max(0, Math.round(rgb.g * (1 - factor)));
  const b = Math.max(0, Math.round(rgb.b * (1 - factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function applyTenantTheme(tenant?: TenantProfile | null): void {
  if (typeof document === 'undefined') return;
  const primary = tenant?.primaryColor || '#047857';
  const secondary = tenant?.secondaryColor || '#0f172a';
  const rgb = hexToRgb(primary) || {r: 4, g: 120, b: 87};

  const root = document.documentElement;
  root.style.setProperty('--brand-primary', primary);
  root.style.setProperty('--brand-primary-hover', darkenHex(primary, 0.15));
  root.style.setProperty('--brand-secondary', secondary);
  root.style.setProperty('--brand-tint', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.10)`);
  root.style.setProperty('--brand-border', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.25)`);
}
