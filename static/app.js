import { drawingPoints, registerDrawings } from './drawings.js';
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
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function start(library) {
  const chart = library.init('chart', { styles: 'dark' });
  registerDrawings(library, chart);
  chart.setTimezone('America/New_York');
  chart.setPeriod({ span: 1, type: 'day' });
  const overlayGroup = 'saved-drawings';
  let active;
  let draft;
  let loadNumber = 0;
  let lookupNumber = 0;
  let drawingsNumber = 0;
  let renderNumber = 0;
  let undo = [];
  const chartData = (symbol, parameters) => request(`/api/chart/${symbol}?${parameters}`);
  const path = symbol => `/api/drawings/${symbol}`;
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
      : data.warning || 'No quote available';
    colorMovement('extended', data.afterHours && current ? data.afterHours.price - current.close : 0);
    element('source').textContent = data.source;
  }

  function cancelDrawing() {
    if (draft) chart.removeOverlay({ id: draft });
    draft = undefined;
  }

  async function refreshDrawings(context, force = true) {
    const sequence = ++drawingsNumber;
    const drawings = await request(path(context.symbol));
    if (active !== context || sequence !== drawingsNumber) return;
    const fingerprint = JSON.stringify(drawings);
    if (!force && context.fingerprint === fingerprint) return;
    context.fingerprint = fingerprint;
    const render = ++renderNumber;
    chart.removeOverlay({ groupId: overlayGroup });
    element('drawings').replaceChildren();
    for (const drawing of drawings) {
      const profile = drawing.name === 'volumeProfile';
      chart.createOverlay({
        ...drawing,
        groupId: overlayGroup,
        paneId: 'candle_pane',
        onRightClick: () => true,
        onPressedMoveEnd: ({ overlay }) => {
          const itemPath = `${path(context.symbol)}/${drawing.id}`;
          request(itemPath, 'PUT', {
            name: drawing.name, points: drawingPoints(overlay, context.bars),
          }).then(async () => {
            if (active !== context) return;
            undo.push(() => request(itemPath, 'PUT', drawing));
            await refreshDrawings(context);
          }).catch(error => {
            status(error.message);
            if (active === context) refreshDrawings(context).catch(failure => status(failure.message));
          });
        },
      });
      if (profile) {
        request(`/api/profile/${context.symbol}?anchor=${drawing.points[0].timestamp}`).then(result => {
          if (active !== context || render !== renderNumber) return;
          chart.overrideOverlay({ id: drawing.id, extendData: result });
          item.title = result.notice;
          if (result.firstBar && result.firstBar - drawing.points[0].timestamp > 4 * 86400000) {
            item.title += ' Intraday coverage begins after the anchor.';
            item.firstChild.textContent += ' (partial)';
          } else if (!result.bins.length) {
            item.firstChild.textContent += ' (unavailable)';
          }
        }).catch(error => {
          item.title = error.message;
          item.firstChild.textContent += ' (unavailable)';
        });
      }
      const item = document.createElement('li');
      const label = [...element('drawing-tool').options].find(option => option.value === drawing.name);
      item.append(label?.textContent ?? drawing.name);
      const remove = document.createElement('button');
      remove.textContent = 'Delete';
      remove.onclick = async () => {
        try {
          await request(`${path(context.symbol)}/${drawing.id}`, 'DELETE');
          if (active === context) {
            undo.push(() => request(path(context.symbol), 'POST', drawing));
            await refreshDrawings(context);
          }
        } catch (error) { status(error.message); }
      };
      item.append(remove);
      element('drawings').append(item);
    }
  }

  async function openChart(symbol) {
    const sequence = ++loadNumber;
    status(`Loading ${symbol}…`);
    try {
      const data = await chartData(symbol, indicatorParameters);
      if (sequence !== loadNumber) return;
      cancelDrawing();
      chart.removeOverlay({ groupId: overlayGroup });
      element('drawings').replaceChildren();
      active = { symbol, bars: data.bars, analysis: data.indicators };
      undo = [];
      if (chart.getSymbol()?.ticker === symbol) chart.resetData();
      else chart.setSymbol({ ticker: symbol, pricePrecision: 2, volumePrecision: 0 });
      element('symbol').textContent = symbol;
      const [exchange, ticker] = symbol.split(':');
      element('exchange').value = exchange;
      element('ticker').value = ticker;
      const context = active;
      const marketCap = element('market-cap');
      marketCap.textContent = '…';
      marketCap.title = '';
      request(`/api/fundamentals/${symbol}`).then(data => {
        if (active !== context) return;
        marketCap.textContent = data.marketCap == null ? '—' : new Intl.NumberFormat('en-US', {
          style: 'currency', currency: data.currency, notation: 'compact', maximumFractionDigits: 2,
        }).format(data.marketCap) + (data.synthetic ? ' (demo)' : '');
        marketCap.title = data.note ?? '';
      }).catch(() => {
        if (active === context) marketCap.textContent = 'Unavailable';
      });
      updatePrices(data);
      await refreshDrawings(active);
      if (sequence === loadNumber) status(data.bars.length ? '' : 'No daily bars returned.');
    } catch (error) {
      if (sequence === loadNumber) status(error.message);
    }
  }

  element('ticker-form').onsubmit = event => {
    event.preventDefault();
    ++lookupNumber;
    openChart(`${element('exchange').value}:${element('ticker').value.toUpperCase()}`);
  };
  element('cancel').onclick = cancelDrawing;
  installTickerKeys({
    input: element('ticker'), exchange: element('exchange'), form: element('ticker-form'),
    onEscape: () => {
      if (element('indicator-menu').open) element('indicator-menu').open = false;
      else cancelDrawing();
    },
    openTyped: async (ticker, exchange) => {
      const lookup = ++lookupNumber;
      ++loadNumber;
      status(`Looking up ${ticker}…`);
      try {
        const result = await request(`/api/symbol/${ticker}?exchange=${exchange}`);
        if (lookup === lookupNumber) await openChart(result.symbol);
      } catch (error) {
        if (lookup === lookupNumber) status(error.message);
      }
    },
  });
  document.addEventListener('pointerdown', event => {
    const menu = element('indicator-menu');
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  element('undo').onclick = async () => {
    const context = active;
    const operation = undo.pop();
    if (!operation) return;
    try {
      await operation();
      if (active === context) await refreshDrawings(context);
    } catch (error) { status(error.message); }
  };
  element('refresh').onclick = () => {
    if (active) refreshDrawings(active).catch(error => status(error.message));
  };
  element('draw').onclick = () => {
    if (!active?.bars.length) return;
    const context = active;
    const name = element('drawing-tool').value;
    cancelDrawing();
    draft = chart.createOverlay({
      name,
      paneId: 'candle_pane',
      onDrawEnd: ({ overlay }) => {
        const points = drawingPoints(overlay, context.bars);
        queueMicrotask(async () => {
          chart.removeOverlay({ id: overlay.id });
          if (draft === overlay.id) draft = undefined;
          try {
            const saved = await request(path(context.symbol), 'POST', { name, points });
            if (active === context) {
              undo.push(() => request(`${path(context.symbol)}/${saved.id}`, 'DELETE'));
              await refreshDrawings(context);
            }
          } catch (error) { status(error.message); }
        });
      },
    });
  };

  const indicatorParameters = installIndicators({
    library, chart, container: element('indicators'),
    getAnalysis: () => active?.analysis,
    showError: status,
    applySettings: async parameters => {
      const context = active;
      if (!context) throw new Error('Open a chart first.');
      const data = await chartData(context.symbol, parameters);
      if (active !== context) throw new Error('Apply settings again on the current chart.');
      context.analysis = data.indicators;
      context.bars = data.bars;
      cancelDrawing();
      chart.resetData();
    },
  });
  openChart('NASDAQ:AAPL');
  setInterval(async () => {
    const context = active;
    if (!context || document.hidden) return;
    try {
      const data = await chartData(context.symbol, indicatorParameters);
      if (active !== context) return;
      updatePrices(data);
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
    if (active && !draft && !document.hidden) {
      refreshDrawings(active, false).catch(error => status(error.message));
    }
  }, 5_000);
}

window.addEventListener('DOMContentLoaded', () => {
  if (window.klinecharts) start(window.klinecharts);
  else status('KLineChart could not load. The browser needs access to cdn.jsdelivr.net.');
});
