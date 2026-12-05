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

const COLORS = ['#65bafa', '#ebac59', '#55c9a9', '#e37f90', '#baa8f4'];

function drawCloud({ ctx, xAxis, yAxis, visibleRange }, data) {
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
    ctx.fillStyle = row.spanA >= row.spanB ? '#55c9a930' : '#e37f9030';
    ctx.beginPath();
    ctx.moveTo(left, upperLeft);
    ctx.lineTo(right, upperRight);
    ctx.lineTo(right, lowerRight);
    ctx.lineTo(left, lowerLeft);
    ctx.closePath();
    ctx.fill();
    if (index >= rows.length) {
      for (const [from, to, color] of [[upperLeft, upperRight, COLORS[2]], [lowerLeft, lowerRight, COLORS[3]]]) {
        ctx.strokeStyle = color;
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

export function installIndicators({ library, chart, container, getAnalysis, applySettings, showError }) {
  const parameters = new URLSearchParams();
  const inputs = [];
  for (const definition of definitions) {
    const { key, title, lines, bar, onCandles, range, defaults } = definition;
    const name = `MW_${key}`;
    library.registerIndicator({
      name,
      shortName: title,
      series: onCandles ? 'price' : bar ? 'volume' : 'normal',
      ...(range ? { minValue: range[0], maxValue: range[1] } : {}),
      figures: lines.map((line, index) => ({
        key: line, title: `${line}: `, type: bar ? 'bar' : 'line',
        ...(bar ? { baseValue: 0 } : { styles: () => ({ color: COLORS[index] }) }),
      })),
      calc: bars => {
        const rows = new Map(getAnalysis()?.rows.map(row => [row.timestamp, row]));
        return bars.map(bar => rows.get(bar.timestamp) ?? {});
      },
      ...(key === 'ichimoku' ? { draw: params => drawCloud(params, getAnalysis()) } : {}),
    });

    const row = document.createElement('div');
    const label = document.createElement('label');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = localStorage.getItem(`indicator:${key}`) === 'true' ||
      (key === 'sma' && localStorage.getItem(`indicator:${key}`) === null);
    label.append(toggle, title);
    row.append(label);
    function setVisible() {
      if (toggle.checked) {
        chart.createIndicator({ name, ...(onCandles ? { paneId: 'candle_pane' } : {}) }, Boolean(onCandles));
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
      row.append(input);
    }
    container.append(row);
  }
  return parameters;
}
