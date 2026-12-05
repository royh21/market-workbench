const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

const companyFields = [
  ['enterpriseValue', 'Enterprise value', 'money'], ['trailingPE', 'Trailing P/E'],
  ['forwardPE', 'Forward P/E'], ['priceToBook', 'Price / book'],
  ['revenue', 'Revenue · TTM', 'money'], ['netIncome', 'Net income to common · TTM', 'money'],
  ['cash', 'Total cash · MRQ', 'money'], ['debt', 'Total debt', 'money'], ['currentRatio', 'Current ratio'],
  ['equity', 'Shareholders’ equity · FY', 'money'], ['liabilities', 'Total liabilities · FY', 'money'],
  ['liabilitiesToEquity', 'Liabilities / equity · FY', 'percent'],
];

function compactMoney(value, currency) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency, notation: 'compact', maximumFractionDigits: 2,
  }).format(value);
}

export function fundamentalTone(key, values) {
  const value = values?.[key];
  if (!Number.isFinite(value)) return '';
  if (key === 'liabilitiesToEquity') return value < 100 ? 'good' : value <= 120 ? 'caution' : 'bad';
  if (key === 'currentRatio') return value < 1 ? 'bad' : value < 1.5 ? 'caution' : 'good';
  if (key === 'enterpriseValue' && values.marketCapCurrency && values.currency &&
      values.marketCapCurrency !== values.currency) return '';
  const benchmark = key === 'enterpriseValue' ? values.marketCap : key === 'debt' ? values.cash : null;
  if (!Number.isFinite(benchmark)) return '';
  return value < benchmark ? 'good' : value === benchmark ? 'caution' : 'bad';
}

function renderRows(target, rows, values, currency = 'USD') {
  const list = document.getElementById(target);
  list.replaceChildren();
  for (const [key, label, type] of rows) {
    const name = document.createElement('dt');
    name.textContent = label;
    const entry = document.createElement('dd');
    const value = values?.[key];
    entry.textContent = value == null ? '—' : type === 'money' ? compactMoney(value, currency)
      : type === 'percent' ? `${decimal.format(value)}%`
      : type === 'match' ? (value ? 'Meets criteria' : 'Does not meet criteria')
      : type === 'price' ? `$${value}` : decimal.format(value);
    if (target === 'fundamentals') {
      const tone = fundamentalTone(key, values);
      if (tone) entry.classList.add(`metric-${tone}`);
    }
    list.append(name, entry);
  }
}

export function renderFundamentals(data) {
  document.getElementById('market-cap').textContent = data === null ? 'Loading…'
    : data.marketCap == null ? '—'
    : compactMoney(data.marketCap, data.marketCapCurrency ?? data.currency ?? 'USD')
      + (data.synthetic ? ' (demo)' : '');
  document.getElementById('fundamentals-source').textContent =
    data === null ? 'Loading fundamentals…' : data.note ?? (data.synthetic ? 'Demo mode' : '');
  renderRows('fundamentals', companyFields, data, data?.currency);
}

export function renderTechnical(data) {
  const price = data ? { ...data,
    price: data.price == null ? null : decimal.format(data.price),
    sma150: data.sma150 == null ? null : decimal.format(data.sma150),
    high52Week: data.high52Week == null ? null : decimal.format(data.high52Week),
  } : null;
  renderRows('technical-summary', [
    ['price', 'Current price', 'price'], ['sma150', 'SMA 150', 'price'],
    ['high52Week', '52-week high', 'price'], ['distanceSma150', 'Distance from SMA 150', 'percent'],
    ['cci20', 'CCI 20'], ['rsi14', 'RSI 14'], ['screenerMatch', 'SMA 150 screen', 'match'],
  ], price);
}
