/**
 * Exact integer minor-unit currency utilities (ADR-0005).
 * Never store money as IEEE 754 floating point.
 */

const ZERO_DECIMAL_CURRENCIES = new Set([
  'JPY',
  'KRW',
  'VND',
  'CLP',
  'ISK',
  'UGX',
  'RWF',
]);

const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND']);

export function getCurrencyExponent(currency: string | null | undefined): number {
  if (!currency) return 2;
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

export function isValidIso4217(code: string): boolean {
  return /^[A-Z]{3}$/.test(code);
}

/**
 * Parses a decimal money string like "1,499.50" into exact integer minor units (149950).
 * Avoids floating-point rounding bugs by parsing integer and fractional digits separately.
 */
export function parseMoneyToMinorUnits(
  raw: string,
  currency: string = 'USD'
): number | null {
  const cleaned = raw.trim().replace(/[,\s]/g, '').replace(/^[^\d\-+]+/, '');
  if (!cleaned) return null;

  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) return null;

  const sign = match[1] === '-' ? -1 : 1;
  const intPart = match[2];
  const fracRaw = match[3] ?? '';
  const exponent = getCurrencyExponent(currency);

  const paddedFrac = (fracRaw + '0'.repeat(exponent)).slice(0, exponent);
  const extraDigits = fracRaw.slice(exponent);

  let minor = Number(intPart) * 10 ** exponent + (exponent > 0 ? Number(paddedFrac) : 0);
  // Half-up rounding if extra fractional digit >= 5
  if (extraDigits.length > 0 && extraDigits[0] >= '5') {
    minor += 1;
  }

  if (!Number.isSafeInteger(minor)) return null;
  return sign * minor;
}

export function formatMinorUnits(
  amountMinorUnits: number | null | undefined,
  currency: string | null | undefined
): string {
  if (amountMinorUnits == null || !Number.isFinite(amountMinorUnits)) return '';
  const code = currency && isValidIso4217(currency.toUpperCase()) ? currency.toUpperCase() : 'USD';
  const exponent = getCurrencyExponent(code);
  const divisor = 10 ** exponent;
  const value = amountMinorUnits / divisor;

  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    }).format(value);
  } catch {
    const sign = amountMinorUnits < 0 ? '-' : '';
    const abs = Math.abs(amountMinorUnits);
    if (exponent === 0) return `${code} ${sign}${abs}`;
    const intPart = Math.floor(abs / divisor);
    const fracPart = String(abs % divisor).padStart(exponent, '0');
    return `${code} ${sign}${intPart}.${fracPart}`;
  }
}

export function minorUnitsToDecimalInput(
  amountMinorUnits: number | null | undefined,
  currency: string | null | undefined
): string {
  if (amountMinorUnits == null || !Number.isFinite(amountMinorUnits)) return '';
  const exponent = getCurrencyExponent(currency);
  const sign = amountMinorUnits < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(amountMinorUnits));
  if (exponent === 0) return `${sign}${abs}`;
  const divisor = 10 ** exponent;
  const intPart = Math.floor(abs / divisor);
  const fracPart = String(abs % divisor).padStart(exponent, '0');
  return `${sign}${intPart}.${fracPart}`;
}
