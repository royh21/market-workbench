import { renderFundamentals, renderTechnical } from './stock-stats.js';
import { registerDrawings } from './drawings.js';
import { installDrawingController } from './drawing-controller.js';
import { installTickerKeys } from './ticker-keys.js';
import { installIndicators } from './indicators.js';

const element = id => document.getElementById(id);
const status = message => { element('status').textContent = message; };
const dollars = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);

async function request(path, method = 'GET', data) {
  const response = await fetch(path, {
    method,
    headers: data ? { 'Content-Type': 'application/json' } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('The local server returned an unexpected response. Restart it and try again.');
  }
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function start(library) {
  const chart = library.init('chart', { styles: 'dark' });
  registerDrawings(library, chart);
  chart.setTimezone('America/New_York');
  chart.setPeriod({ span: 1, type: 'day' });
  let active;
  let loadNumber = 0;
  const chartData = (symbol, parameters, years = 1) => {
    const query = new URLSearchParams(parameters);
    query.set('years', years);
    query.set('quote', '0');
    return request(`/api/chart/${symbol}?${query}`);
  };
  function loading(message) {
    element('loading-message').textContent = message;
    element('chart-loading').hidden = !message;
    element('chart').setAttribute('aria-busy', String(Boolean(message)));
    element('more-history').disabled = Boolean(message) || !active || active.years >= 3;
  }
  const drawings = installDrawingController({ chart, getContext: () => active, request, status });
  let updateBar;
  chart.setDataLoader({
    subscribeBar: ({ symbol, callback }) => { updateBar = { symbol: symbol.ticker, callback }; },
    unsubscribeBar: () => { updateBar = undefined; },
    getBars: ({ type, callback }) => callback(type === 'init' ? active?.bars ?? [] : [], false),
  });

  function updatePrices(data) {
    const current = data.bars.at(-1);
    const previous = data.bars.at(-2);
    const quoteTime = timestamp => new Date(timestamp).toLocaleString('en-US', {
      timeZone: 'America/New_York', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit',
    });
    const movement = (price, baseline) => {
      if (!baseline) return dollars(price);
      const change = price - baseline;
      const sign = change >= 0 ? '+' : '−';
      return `${dollars(price)} · ${sign}${dollars(Math.abs(change))} (${sign}${Math.abs(change / baseline * 100).toFixed(2)}%)`;
    };
    function colorMovement(id, delta) {
      element(id).classList.toggle('price-up', delta > 0);
      element(id).classList.toggle('price-down', delta < 0);
    }
    element('regular').textContent = current ? movement(current.close, previous?.close) : '—';
    colorMovement('regular', current && previous ? current.close - previous.close : 0);
    element('extended').textContent = data.afterHours && current
      ? `${movement(data.afterHours.price, current.close)} · ${quoteTime(data.afterHours.timestamp)} ET`
      : data.warning || (data.quotePending ? 'Loading after-hours quote…' : 'No quote available');
    colorMovement('extended', data.afterHours && current ? data.afterHours.price - current.close : 0);
    element('source').textContent = data.source;
    element('demo-notice').hidden = !(data.synthetic ?? data.source === 'Synthetic demo');
  }

  async function updateQuote(context) {
    try {
      const quote = await request(`/api/quote/${context.symbol}`);
      if (active === context) updatePrices({ ...context.data, ...quote });
    } catch {
      if (active === context) updatePrices({ ...context.data, warning: 'Extended-hours feed unavailable' });
    }
  }

  async function openChart(symbol, exchangeHint) {
    const sequence = ++loadNumber;
    status('');
    loading(`Loading ${symbol} · last 52 weeks`);
    try {
      let data;
      if (exchangeHint) {
        const parameters = new URLSearchParams(indicatorParameters);
        parameters.set('exchange', exchangeHint);
        try {
          data = await chartData(symbol, parameters);
          symbol = data.symbol;
        } catch (error) {
          // Compatibility with a server started before the unqualified chart route was added.
          if (error.status !== 404 || error.message !== 'Unknown endpoint.') throw error;
          for (const exchange of [exchangeHint, exchangeHint === 'NYSE' ? 'NASDAQ' : 'NYSE']) {
            try {
              data = await chartData(`${exchange}:${symbol}`, indicatorParameters);
              symbol = `${exchange}:${symbol}`;
              break;
            } catch (fallbackError) {
              if (![400, 404].includes(fallbackError.status)) throw fallbackError;
            }
          }
          if (!data) throw error;
        }
      } else {
        data = await chartData(symbol, indicatorParameters);
      }
      if (sequence !== loadNumber) return;
      drawings.reset();
      active = { symbol, bars: data.bars, analysis: data.indicators, years: 1, data };
      if (chart.getSymbol()?.ticker === symbol) chart.resetData();
      else chart.setSymbol({ ticker: symbol, pricePrecision: 2, volumePrecision: 0 });
      element('symbol').textContent = symbol;
      const [exchange, ticker] = symbol.split(':');
      element('exchange').value = exchange;
      element('ticker').value = ticker;
      const context = active;
      renderFundamentals(null);
      request(`/api/fundamentals/${symbol}`).then(result => {
        if (active === context) renderFundamentals(result);
      }).catch(() => {
        if (active === context) renderFundamentals({ note: 'Fundamentals request failed.' });
      });
      updatePrices({ ...data, quotePending: !data.synthetic });
      renderTechnical(data.technical);
      if (!data.synthetic) updateQuote(context);
      loading('');
      await drawings.refresh(active, true);
      if (sequence === loadNumber) status(data.bars.length ? '' : 'No daily bars returned.');
    } catch (error) {
      if (sequence === loadNumber) status(error.message);
    } finally {
      if (sequence === loadNumber) loading('');
    }
  }

  installTickerKeys({
    input: element('ticker'), exchange: element('exchange'), form: element('ticker-form'),
    onEscape: () => {
      if (element('indicator-menu').open) element('indicator-menu').open = false;
      else drawings.escape();
    },
    openTyped: openChart,
  });
  document.addEventListener('pointerdown', event => {
    const menu = element('indicator-menu');
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  element('refresh').onclick = () => {
    drawings.refresh(active, true).catch(error => status(error.message));
  };

  element('more-history').onclick = async () => {
    const context = active;
    if (!context || context.years >= 3) return;
    const sequence = ++loadNumber;
    const years = context.years + 1;
    loading(`Loading ${context.symbol} · ${years} years of history`);
    try {
      const data = await chartData(context.symbol, indicatorParameters, years);
      if (sequence !== loadNumber || context !== active) return;
      context.years = years;
      context.bars = data.bars;
      context.analysis = data.indicators;
      context.data = data;
      drawings.cancel();
      chart.resetData();
      renderTechnical(data.technical);
      if (data.bars.length) await drawings.refresh(context, true);
    } catch (error) {
      if (sequence === loadNumber) status(error.message);
    } finally {
      if (sequence === loadNumber) loading('');
    }
  };

  const indicatorParameters = installIndicators({
    library, chart, container: element('indicators'),
    getAnalysis: () => active?.analysis,
    showError: status,
    applySettings: async parameters => {
      const context = active;
      if (!context) throw new Error('Open a chart first.');
      const data = await chartData(context.symbol, parameters, context.years);
      if (active !== context) throw new Error('Apply settings again on the current chart.');
      context.analysis = data.indicators;
      context.bars = data.bars;
      drawings.cancel();
      chart.resetData();
    },
  });
  openChart('NASDAQ:AAPL');
  setInterval(async () => {
    const context = active;
    if (!context || document.hidden) return;
    try {
      const years = context.years;
      const data = await chartData(context.symbol, indicatorParameters, years);
      if (active !== context || context.years !== years) return;
      context.data = data;
      renderTechnical(data.technical);
      if (data.synthetic) updatePrices(data);
      else updateQuote(context);
      const bar = data.bars.at(-1);
      if (bar && updateBar?.symbol === context.symbol &&
          JSON.stringify(bar) !== JSON.stringify(context.bars.at(-1))) {
        context.bars = data.bars;
        context.analysis = data.indicators;
        updateBar.callback(bar);
      }
    } catch (error) {
      if (active === context) status(error.message);
    }
  }, 60_000);
  setInterval(() => {
    if (!document.hidden) drawings.refresh(active).catch(error => status(error.message));
  }, 5_000);
}

window.addEventListener('DOMContentLoaded', () => {
  if (window.klinecharts) start(window.klinecharts);
  else status('KLineChart could not load. The browser needs access to cdn.jsdelivr.net.');
});
