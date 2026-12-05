export function formatCompactNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatUsd(value: number, estimated = false, incomplete = false): string {
  const digits = value > 0 && value < 1 ? 4 : 2;
  const formatted = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
  return `${estimated ? '≈' : ''}${formatted}${incomplete ? '+' : ''}`;
}
