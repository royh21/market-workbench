import { drawingPoints, registerDrawings } from './drawings.js';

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
  registerDrawings(library);
  const chart = library.init('chart');
  chart.setTimezone('America/New_York');
  chart.setPeriod({ span: 1, type: 'day' });
  const overlayGroup = 'saved-drawings';
  let active;
  let draft;
  let loadNumber = 0;
  let drawingsNumber = 0;
  const path = symbol => `/api/drawings/${symbol}`;
  chart.setDataLoader({
    getBars: ({ type, callback }) => callback(type === 'init' ? active?.bars ?? [] : [], false),
  });

  function updatePrices(data) {
    const current = data.bars.at(-1);
    const previous = data.bars.at(-2);
    const movement = (price, baseline) => {
      if (!baseline) return dollars(price);
      const change = price - baseline;
      const sign = change >= 0 ? '+' : '−';
      return `${dollars(price)} · ${sign}${dollars(Math.abs(change))} (${sign}${Math.abs(change / baseline * 100).toFixed(2)}%)`;
    };
    element('regular').textContent = current ? movement(current.close, previous?.close) : '—';
    element('extended').textContent = data.afterHours && current
      ? `${movement(data.afterHours.price, current.close)} · ${new Date(data.afterHours.timestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })} ET`
      : data.warning || 'No quote available';
    element('source').textContent = data.source;
  }

  function cancelDrawing() {
    if (draft) chart.removeOverlay({ id: draft });
    draft = undefined;
  }

  async function refreshDrawings(context) {
    const sequence = ++drawingsNumber;
    const drawings = await request(path(context.symbol));
    if (active !== context || sequence !== drawingsNumber) return;
    chart.removeOverlay({ groupId: overlayGroup });
    element('drawings').replaceChildren();
    for (const drawing of drawings) {
      chart.createOverlay({
        ...drawing,
        groupId: overlayGroup,
        onRightClick: () => true,
        onPressedMoveEnd: ({ overlay }) => {
          request(`${path(context.symbol)}/${drawing.id}`, 'PUT', {
            name: drawing.name, points: drawingPoints(overlay, context.bars),
          }).catch(error => {
            status(error.message);
            if (active === context) refreshDrawings(context).catch(failure => status(failure.message));
          });
        },
      }, 'candle_pane');
      const item = document.createElement('li');
      const label = [...element('drawing-tool').options].find(option => option.value === drawing.name);
      item.append(label?.textContent ?? drawing.name);
      const remove = document.createElement('button');
      remove.textContent = 'Delete';
      remove.onclick = async () => {
        try {
          await request(`${path(context.symbol)}/${drawing.id}`, 'DELETE');
          if (active === context) await refreshDrawings(context);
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
      const data = await request(`/api/chart/${symbol}`);
      if (sequence !== loadNumber) return;
      cancelDrawing();
      chart.removeOverlay({ groupId: overlayGroup });
      element('drawings').replaceChildren();
      active = { symbol, bars: data.bars };
      chart.setSymbol({ ticker: symbol, pricePrecision: 2, volumePrecision: 0 });
      chart.resetData();
      element('symbol').textContent = symbol;
      updatePrices(data);
      await refreshDrawings(active);
      if (sequence === loadNumber) status(data.bars.length ? '' : 'No daily bars returned.');
    } catch (error) {
      if (sequence === loadNumber) status(error.message);
    }
  }

  element('ticker-form').onsubmit = event => {
    event.preventDefault();
    openChart(`${element('exchange').value}:${element('ticker').value.toUpperCase()}`);
  };
  element('cancel').onclick = cancelDrawing;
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
      onDrawEnd: ({ overlay }) => {
        const points = drawingPoints(overlay, context.bars);
        queueMicrotask(async () => {
          chart.removeOverlay({ id: overlay.id });
          if (draft === overlay.id) draft = undefined;
          try {
            await request(path(context.symbol), 'POST', { name, points });
            if (active === context) await refreshDrawings(context);
          } catch (error) { status(error.message); }
        });
      },
    }, 'candle_pane');
  };

  for (const [name, label, calcParams, onCandles] of [
    ['MA', 'SMA 20/50/150/200', [20, 50, 150, 200], true],
    ['VOL', 'Volume', [], false], ['RSI', 'RSI 14', [14], false],
    ['CCI', 'CCI 20', [20], false], ['BOLL', 'Bollinger Bands', [20, 2], true],
  ]) {
    const wrapper = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = localStorage.getItem(`indicator:${name}`) === 'true';
    let id;
    function apply() {
      if (input.checked) {
        id = chart.createIndicator({ name, calcParams, ...(onCandles ? { paneId: 'candle_pane' } : {}) }, onCandles);
      } else if (id) {
        chart.removeIndicator({ name });
        id = undefined;
      }
    }
    input.onchange = () => {
      localStorage.setItem(`indicator:${name}`, input.checked);
      apply();
    };
    wrapper.append(input, label);
    element('indicators').append(wrapper);
    if (input.checked) apply();
  }
  openChart('NASDAQ:AAPL');
  setInterval(async () => {
    const context = active;
    if (!context || document.hidden) return;
    try {
      const data = await request(`/api/chart/${context.symbol}`);
      if (active === context) updatePrices(data);
    } catch (error) {
      if (active === context) status(error.message);
    }
  }, 60_000);
}

window.addEventListener('DOMContentLoaded', () => {
  if (window.klinecharts) start(window.klinecharts);
  else status('KLineChart could not load. The browser needs access to cdn.jsdelivr.net.');
});
