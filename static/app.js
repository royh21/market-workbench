import { installWorkspace } from './stock-workspace.js';
import { enableTimeAxisWheel } from './chart-navigation.js';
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
  if (response.status === 401 && !path.startsWith('/api/account/')) window.location.reload();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function start(library) {
  const chart = library.init('chart', { styles: 'dark' });
  chart.setStyles({ candle: { bar: { compareRule: 'current_open' } } });
  registerDrawings(library, chart);
  enableTimeAxisWheel(chart, element('chart'));
  chart.setTimezone('America/New_York');
  chart.setPeriod({ span: 1, type: 'day' });
  let active;
  let loadNumber = 0;
  const chartData = (symbol, parameters, years = 4, interval = 'day', visit = false) => {
    const query = new URLSearchParams(parameters);
    query.set('years', years);
    query.set('quote', '0');
    query.set('interval', interval);
    if (visit) query.set('visit', '1');
    return request(`/api/chart/${symbol}?${query}`);
  };
  function loading(message) {
    element('loading-message').textContent = message;
    element('chart-loading').hidden = !message;
    element('chart').setAttribute('aria-busy', String(Boolean(message)));
  }
  const drawings = installDrawingController({ chart, getContext: () => active, request, status });
  let updateBar;
  chart.setDataLoader({
    subscribeBar: ({ symbol, callback }) => { updateBar = { symbol: symbol.ticker, callback }; },
    unsubscribeBar: () => { updateBar = undefined; },
    getBars: ({ type, callback }) => callback(type === 'init' ? active?.bars ?? [] : [], false),
  });

  function updatePrices(data) {
    const prices = data.priceBars ?? data.bars;
    const current = prices.at(-1);
    const previous = prices.at(-2);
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

  async function openChart(symbol, exchangeHint, visit = true) {
    const interval = element('interval').value;
    const sequence = ++loadNumber;
    status('');
    element('history-loading').hidden = true;
    loading(`Loading ${symbol} · four years of history`);
    try {
      let data;
      if (exchangeHint) {
        const parameters = new URLSearchParams(indicatorParameters);
        parameters.set('exchange', exchangeHint);
        try {
          data = await chartData(symbol, parameters, 4, interval, visit);
          symbol = data.symbol;
        } catch (error) {
          // Compatibility with a server started before the unqualified chart route was added.
          if (error.status !== 404 || error.message !== 'Unknown endpoint.') throw error;
          for (const exchange of [exchangeHint, exchangeHint === 'NYSE' ? 'NASDAQ' : 'NYSE']) {
            try {
              data = await chartData(`${exchange}:${symbol}`, indicatorParameters, 4, interval, visit);
              symbol = `${exchange}:${symbol}`;
              break;
            } catch (fallbackError) {
              if (![400, 404].includes(fallbackError.status)) throw fallbackError;
            }
          }
          if (!data) throw error;
        }
      } else {
        data = await chartData(symbol, indicatorParameters, 4, interval, visit);
      }
      if (sequence !== loadNumber) return;
      drawings.reset();
      const previousInterval = active?.interval ?? 'day';
      active = { symbol, bars: data.bars, analysis: data.indicators, data, years: 4, interval };
      if (previousInterval !== interval) chart.setPeriod({ span: 1, type: interval });
      if (chart.getSymbol()?.ticker === symbol) {
        if (previousInterval === interval) chart.resetData();
      } else {
        chart.setSymbol({ ticker: symbol, pricePrecision: 2, volumePrecision: 0 });
      }
      element('symbol').textContent = data.companyName ? `${data.companyName} · ${symbol}` : symbol;
      if (visit) workspace.showStock(symbol, data.stock);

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
      if (sequence === loadNumber) status(data.bars.length ? '' : 'No candles returned.');
    } catch (error) {
      if (sequence === loadNumber) {
        status(error.message);
        if (active) element('interval').value = active.interval;
      }
    } finally {
      if (sequence === loadNumber) loading('');
    }
  }

  const workspace = installWorkspace({ request, openChart });
  element('interval').onchange = () => {
    if (active) openChart(active.symbol, undefined, false);
  };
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

  async function extendHistory(range) {
    const context = active;
    const warmup = Math.max(200, ...indicatorParameters.get('sma').split(',').map(Number)) + 20;
    if (!context || !context.bars.length || !Number.isFinite(range?.from) || range.from > warmup ||
        (context.bars.length <= warmup && range.to >= context.bars.length - 2) || context.extending ||
        context.years >= 12 || context.historyExhausted || Date.now() < (context.retryHistoryAt ?? 0)) return;
    context.extending = true;
    element('history-loading').hidden = false;
    const sequence = loadNumber;
    const years = Math.min(12, context.years + 2);
    try {
      const data = await chartData(context.symbol, indicatorParameters, years, context.interval);
      if (active !== context || sequence !== loadNumber) return;
      if (!data.bars.length || data.bars[0].timestamp >= context.bars[0]?.timestamp) {
        context.historyExhausted = true;
        return;
      }
      const visible = chart.getVisibleRange();
      const last = Math.min(context.bars.length - 1, Math.max(0, Math.ceil(visible.to) - 1));
      const anchor = context.bars[last]?.timestamp;
      context.years = years;
      context.bars = data.bars;
      context.analysis = data.indicators;
      context.data = data;
      chart.resetData();
      if (anchor) requestAnimationFrame(() => {
        if (active === context) chart.scrollToTimestamp(anchor, 0);
      });
      await drawings.refresh(context, true);
    } catch (error) {
      if (active === context && sequence === loadNumber) {
        context.retryHistoryAt = Date.now() + 15000;
        status(error.message);
      }
    } finally {
      context.extending = false;
      if (active === context && sequence === loadNumber) element('history-loading').hidden = true;
    }
  }

  const indicatorParameters = installIndicators({
    library, chart, container: element('indicators'),
    getAnalysis: () => active?.analysis,
    showError: status,
    applySettings: async parameters => {
      const context = active;
      if (!context) throw new Error('Open a chart first.');
      const years = context.years;
      const data = await chartData(context.symbol, parameters, years, context.interval);
      if (active !== context || context.years !== years) throw new Error('Apply settings again on the current chart.');
      context.analysis = data.indicators;
      context.bars = data.bars;
      drawings.cancel();
      chart.resetData();
    },
  });
  chart.subscribeAction('onVisibleRangeChange', range => { void extendHistory(range); });
  openChart('NASDAQ:AAPL');
  setInterval(async () => {
    const context = active;
    if (!context || document.hidden) return;
    try {
      const years = context.years;
      const data = await chartData(context.symbol, indicatorParameters, years, context.interval);
      if (active !== context || context.years !== years || context.extending) return;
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
  const form = element('account-form');
  const invite = new URLSearchParams(window.location.hash.slice(1)).get('invite');
  if (invite) {
    form.elements.invite.value = invite;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  const feedback = element('account-status');
  function showWorkspace(email) {
    document.body.classList.remove('signed-out');
    element('account-email').textContent = email;
    if (window.klinecharts) start(window.klinecharts);
    else status('KLineChart could not load. The browser needs access to cdn.jsdelivr.net.');
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const action = event.submitter?.value ?? 'login';
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach(button => { button.disabled = true; });
    feedback.textContent = '';
    try {
      const result = await request(`/api/account/${action}`, 'POST', {
        email: form.elements.email.value, password: form.elements.password.value,
        invite: form.elements.invite.value,
      });
      form.reset();
      showWorkspace(result.email);
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  });
  element('logout').onclick = async () => {
    try {
      await request('/api/account/logout', 'POST');
      window.location.reload();
    } catch (error) { status(error.message); }
  };
  request('/api/account/session').then(session => {
    element('account-invite').hidden = !session.inviteRequired;
    if (session.email) showWorkspace(session.email);
  }).catch(error => { feedback.textContent = error.message; });
});
