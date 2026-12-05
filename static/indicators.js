const definitions = [
  { key: 'sma', title: 'Simple moving averages', parameters: 'Periods', defaults: '20,50,150,200',
    lines: ['sma1', 'sma2', 'sma3', 'sma4'], onCandles: true },
  { key: 'volume', title: 'Volume', lines: ['volume'], bar: true },
  { key: 'stochastic', title: 'Stochastic', parameters: 'Period, K smoothing, D smoothing',
    defaults: '14,3,3', lines: ['stochasticK', 'stochasticD'], range: [0, 100] },
  { key: 'rsi', title: 'RSI', parameters: 'Period', defaults: '14', lines: ['rsi'], range: [0, 100] },
  { key: 'cci', title: 'CCI', parameters: 'Period', defaults: '20', lines: ['cci'] },
  { key: 'bollinger', title: 'Bollinger Bands', parameters: 'Period, deviations', defaults: '20,2',
    lines: ['bandUpper', 'bandMiddle', 'bandLower'], onCandles: true },
  { key: 'ichimoku', title: 'Ichimoku Cloud', parameters: 'Conversion, base, span B, displacement',
    defaults: '9,26,52,26', lines: ['conversion', 'base', 'spanA', 'spanB', 'lagging'], onCandles: true },
];

const LINE_LABELS = {
  sma1: 'First SMA', sma2: 'Second SMA', sma3: 'Third SMA', sma4: 'Fourth SMA',
  stochasticK: '%K', stochasticD: '%D', rsi: 'RSI', cci: 'CCI',
  bandUpper: 'Upper band', bandMiddle: 'Middle band', bandLower: 'Lower band',
  conversion: 'Conversion', base: 'Base', spanA: 'Span A', spanB: 'Span B', lagging: 'Lagging',
};
const VOLUME_LABELS = ['Up candle', 'Down candle', 'Flat candle'];
const VOLUME_COLORS = ['#2dc08e', '#f05e75', '#90a4af'];
const COLORS = ['#65bafa', '#ebac59', '#55c9a9', '#e37f90', '#baa8f4'];

function drawCloud({ ctx, xAxis, yAxis, visibleRange }, data, styles) {
  if (!data || !xAxis?.convertToPixel || !yAxis?.convertToPixel) return false;
  const { rows, ichimokuProjection } = data;
  const allRows = rows.concat(ichimokuProjection);
  const first = Math.max(1, visibleRange.from - 1);
  const last = Math.min(visibleRange.to + ichimokuProjection.length, allRows.length);
  ctx.save();
  for (let index = first; index < last; index++) {
    const previous = allRows[index - 1];
    const row = allRows[index];
    if ([previous.spanA, previous.spanB, row.spanA, row.spanB].some(value => value == null)) continue;
    const left = xAxis.convertToPixel(index - 1);
    const right = xAxis.convertToPixel(index);
    const upperLeft = yAxis.convertToPixel(previous.spanA);
    const lowerLeft = yAxis.convertToPixel(previous.spanB);
    const upperRight = yAxis.convertToPixel(row.spanA);
    const lowerRight = yAxis.convertToPixel(row.spanB);
    ctx.fillStyle = `${styles[row.spanA >= row.spanB ? 2 : 3].color}30`;
    ctx.beginPath();
    ctx.moveTo(left, upperLeft);
    ctx.lineTo(right, upperRight);
    ctx.lineTo(right, lowerRight);
    ctx.lineTo(left, lowerLeft);
    ctx.closePath();
    ctx.fill();
    if (index >= rows.length) {
      for (const [from, to, style] of [[upperLeft, upperRight, styles[2]], [lowerLeft, lowerRight, styles[3]]]) {
        ctx.strokeStyle = style.color;
        ctx.lineWidth = style.size;
        ctx.beginPath();
        ctx.moveTo(left, from);
        ctx.lineTo(right, to);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
  return false;
}

function drawStochasticLevels({ ctx, yAxis, bounding }) {
  if (!yAxis?.convertToPixel || !bounding) return false;
  ctx.save();
  ctx.strokeStyle = '#b5c5ce';
  ctx.lineWidth = 1;
  ctx.lineCap = 'round';
  ctx.setLineDash([1, 4]);
  for (const level of [20, 80]) {
    const y = yAxis.convertToPixel(level);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(bounding.width, y);
    ctx.stroke();
  }
  ctx.restore();
  return false;
}

export function installIndicators({ library, chart, container, getAnalysis, applySettings, showError }) {
  const parameters = new URLSearchParams();
  const inputs = [];
  for (const definition of definitions) {
    const { key, title, lines, bar, onCandles, range, defaults } = definition;
    const name = `MW_${key}`;
    const styleKey = `indicator-style:${key}`;
    let saved;
    try { saved = JSON.parse(localStorage.getItem(styleKey)); } catch { saved = null; }
    const styleOptions = (bar ? VOLUME_COLORS : lines.map((_, index) => COLORS[index])).map((color, index) => {
      const preference = saved?.[index];
      const size = Number(preference?.size);
      return {
        color: /^#[0-9a-f]{6}$/i.test(preference?.color) ? preference.color : color,
        size: Number.isInteger(size) && size >= 1 && size <= 8 ? size : 2,
      };
    });
    const figureStyles = () => bar
      ? { bars: styleOptions.map(({ color }) => ({ style: 'fill', color, upColor: color, downColor: color, noChangeColor: color })) }
      : { lines: styleOptions.map(({ color, size }) => ({ style: 'solid', color, size })) };

    library.registerIndicator({
      name,
      shortName: title,
      series: onCandles ? 'price' : bar ? 'volume' : 'normal',
      ...(range ? { minValue: range[0], maxValue: range[1] } : {}),
      figures: bar
        ? VOLUME_LABELS.map((_, index) => ({
          key: `volume${index}`, title: 'Volume: ', type: 'bar', baseValue: 0,
          styles: () => ({ style: 'fill', color: styleOptions[index].color }),
        }))
        : lines.map((line, index) => ({
          key: line, title: `${LINE_LABELS[line]}: `, type: 'line',
          styles: () => ({ style: 'solid', ...styleOptions[index] }),
        })),
      styles: figureStyles(),
      calc: bars => {
        const rows = new Map(getAnalysis()?.rows.map(row => [row.timestamp, row]));
        return bars.map(candle => {
          if (!bar) return rows.get(candle.timestamp) ?? {};
          const direction = candle.close > candle.open ? 0 : candle.close < candle.open ? 1 : 2;
          return { [`volume${direction}`]: candle.volume };
        });
      },
      ...(key === 'stochastic' ? { draw: drawStochasticLevels } : {}),
      ...(key === 'ichimoku' ? { draw: params => drawCloud(params, getAnalysis(), styleOptions) } : {}),
    });

    const row = document.createElement('div');
    row.className = 'indicator-row';
    const controls = document.createElement('div');
    controls.className = 'indicator-controls';
    row.append(controls);
    const label = document.createElement('label');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = localStorage.getItem(`indicator:${key}`) === 'true' ||
      (key === 'sma' && localStorage.getItem(`indicator:${key}`) === null);
    label.append(toggle, title);
    controls.append(label);
    function setVisible() {
      if (toggle.checked) {
        chart.createIndicator({ name, styles: figureStyles(), ...(onCandles ? { paneId: 'candle_pane' } : {}) }, Boolean(onCandles));
      } else {
        chart.removeIndicator({ name });
      }
    }
    toggle.onchange = () => {
      localStorage.setItem(`indicator:${key}`, String(toggle.checked));
      setVisible();
    };
    if (toggle.checked) setVisible();

    if (defaults) {
      const input = document.createElement('input');
      input.value = localStorage.getItem(`parameters:${key}`) ?? defaults;
      input.setAttribute('aria-label', `${title} settings: ${definition.parameters}`);
      input.title = definition.parameters;
      inputs.push(input);
      parameters.set(key, input.value);
      input.onchange = async () => {
        const previous = parameters.get(key);
        const value = input.value.trim();
        const next = new URLSearchParams(parameters);
        next.set(key, value);
        inputs.forEach(field => { field.disabled = true; });
        try {
          await applySettings(next);
          parameters.set(key, value);
          localStorage.setItem(`parameters:${key}`, value);
        } catch (error) {
          input.value = previous;
          showError(error.message);
        } finally {
          inputs.forEach(field => { field.disabled = false; });
        }
      };
      controls.append(input);
    }
    function updateStyle() {
      localStorage.setItem(styleKey, JSON.stringify(styleOptions));
      if (toggle.checked) chart.overrideIndicator({ name, styles: figureStyles() });
    }
    const panel = document.createElement('details');
    panel.className = 'indicator-styles';
    const summary = document.createElement('summary');
    summary.textContent = 'Style';
    panel.append(summary);
    styleOptions.forEach((style, index) => {
      const label = document.createElement('label');
      const line = bar ? VOLUME_LABELS[index] : LINE_LABELS[lines[index]];
      const color = document.createElement('input');
      color.type = 'color';
      color.value = style.color;
      color.setAttribute('aria-label', `${title} ${line} color`);
      color.onchange = () => { style.color = color.value; updateStyle(); };
      label.append(line, color);
      if (!bar) {
        const size = document.createElement('input');
        size.type = 'number';
        size.min = '1';
        size.max = '8';
        size.value = String(style.size);
        size.setAttribute('aria-label', `${title} ${line} thickness`);
        size.onchange = () => {
          if (!size.checkValidity() || !size.value) {
            size.value = String(style.size);
            return;
          }
          style.size = Number(size.value);
          updateStyle();
        };
        label.append(size);
      }
      panel.append(label);
    });
    row.append(panel);
    container.append(row);
  }
  return parameters;
}
