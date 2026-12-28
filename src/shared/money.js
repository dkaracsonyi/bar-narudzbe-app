'use strict';
// Amounts are stored as whole hundredths everywhere, so totals never drift.
// eslint-disable-next-line no-unused-vars
function formatMoney(hundredths, currency) {
  const whole = hundredths % 100 === 0;
  const casual = ['HUF', 'CZK', 'RSD', 'ISK', 'JPY', 'SEK', 'NOK', 'DKK'].includes(currency);
  const digits = whole && casual ? 0 : 2;
  try {
    return new Intl.NumberFormat('hr-HR', {
      style: 'currency', currency, currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    }).format(hundredths / 100);
  } catch {
    return `${(hundredths / 100).toFixed(digits)} ${currency}`;
  }
}
