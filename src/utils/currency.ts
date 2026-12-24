/**
 * Currencies a user can bet in. The calculator's maths does not depend on the currency (it only uses odds),
 * so the currency is a label: it is saved on each bet (the user's setting at that moment, no extra step when
 * saving) and amounts in different currencies are never added together.
 * Keep this list the same as src/lib/utils/money.ts in the website.
 */
export const CURRENCIES: { code: string; countries: string[] }[] = [
  { code: 'NGN', countries: ['NG'] },
  { code: 'GHS', countries: ['GH'] },
  { code: 'KES', countries: ['KE'] },
  { code: 'UGX', countries: ['UG'] },
  { code: 'TZS', countries: ['TZ'] },
  { code: 'ZAR', countries: ['ZA', 'LS', 'NA'] },
  { code: 'USD', countries: ['US', 'LR', 'EC', 'SV', 'ZW'] },
  { code: 'EUR', countries: ['DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'IE', 'PT', 'AT', 'FI', 'GR', 'SK', 'SI', 'LT', 'LV', 'EE', 'LU', 'MT', 'CY', 'HR'] },
  { code: 'GBP', countries: ['GB'] },
];

// Bets saved before currencies existed were all in naira
export const DEFAULT_CURRENCY = 'NGN';

const CODES = new Set(CURRENCIES.map((c) => c.code));

export const validCurrency = (code: unknown): string | null =>
  typeof code === 'string' && CODES.has(code.toUpperCase()) ? code.toUpperCase() : null;

/** The currency for a country (ISO 2-letter code, e.g. "NG" from the sign up IP lookup); naira when unknown. */
export const currencyForCountry = (countryCode: unknown): string => {
  const cc = typeof countryCode === 'string' ? countryCode.toUpperCase() : '';
  return CURRENCIES.find((c) => c.countries.includes(cc))?.code ?? DEFAULT_CURRENCY;
};

/** The currency in a user's settings, or naira. */
export const currencyOfSettings = (settings: any): string => validCurrency(settings?.currency) ?? DEFAULT_CURRENCY;
