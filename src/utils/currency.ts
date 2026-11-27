/**
 * Monetary utilities using integer centavos to prevent floating-point drift.
 * Example: 1 234,50 MT = 123450 centavos.
 */

export function mtToCents(mtValue: number | string): number {
  if (typeof mtValue === 'string') {
    const normalized = mtValue.replace(/\s+/g, '').replace(',', '.');
    const parsed = Number.parseFloat(normalized);
    if (!Number.isFinite(parsed)) return 0;
    return Math.round(parsed * 100);
  }
  if (!Number.isFinite(mtValue)) return 0;
  return Math.round(mtValue * 100);
}

export function centsToMt(cents: number): number {
  return Math.round(cents) / 100;
}

/**
 * Formats centavos as "1 234,50 MT" (Mozambican Metical standard).
 */
export function formatMT(cents: number): string {
  const safeCents = Math.round(Number.isFinite(cents) ? cents : 0);
  const isNegative = safeCents < 0;
  const absCents = Math.abs(safeCents);
  const integerPart = Math.floor(absCents / 100);
  const decimalPart = String(absCents % 100).padStart(2, '0');

  const integerFormatted = integerPart
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  return `${isNegative ? '-' : ''}${integerFormatted},${decimalPart} MT`;
}

/**
 * Calculates line subtotal safely in centavos for fractional quantities (e.g., 1.5 Kg).
 */
export function calcLineCents(unitPriceCents: number, quantity: number): number {
  return Math.round(unitPriceCents * quantity);
}
