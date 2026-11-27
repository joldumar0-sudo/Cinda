/**
 * Date and 24h time utilities formatted for Mozambique (DD/MM/AAAA, HH:mm).
 */

export function formatDateMZ(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? parseDateInput(dateInput) : dateInput;
  if (!d || Number.isNaN(d.getTime())) return '—';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

export function formatTimeMZ(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? parseDateInput(dateInput) : dateInput;
  if (!d || Number.isNaN(d.getTime())) return '—';
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');
  return `${hours}:${mins}`;
}

export function formatDateTimeMZ(dateInput: Date | string): string {
  return `${formatDateMZ(dateInput)} ${formatTimeMZ(dateInput)}`;
}

export function toIsoDateOnly(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseDateInput(input: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const [y, m, d] = input.split('-').map(Number);
    return new Date(y, m - 1, d, 12, 0, 0);
  }
  return new Date(input);
}

export function daysUntil(dateOnlyStr: string | null | undefined): number | null {
  if (!dateOnlyStr) return null;
  const target = parseDateInput(dateOnlyStr);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
  const diffMs = target.getTime() - todayMid.getTime();
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

export function formatBackupFilename(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `MERCEARIA_POS_BACKUP_${y}-${m}-${d}_${hh}-${mm}.json`;
}
