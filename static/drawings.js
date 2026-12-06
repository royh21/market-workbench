const FIBONACCI_LEVELS = [
  [0, '#ffffff'], [.236, '#9ca3af'], [.382, '#22c55e'], [.5, '#fb923c'],
  [.618, '#facc15'], [.786, '#ffffff'], [1, '#ffffff'],
];

const DRAWING_DEFAULTS = {
  segment: { color: '#3b82f6', size: 1 },
  horizontalStraightLine: { color: '#fb923c', size: 3 },
};

export function drawingStyle(drawing) {
  return drawing.style ?? DRAWING_DEFAULTS[drawing.name] ?? { color: '#53c6ba', size: 1 };
}

export function drawingAppearance(drawing) {
  const { color, size } = drawingStyle(drawing);
  return {
    line: { color, size },
    rect: { color: `${color}22`, borderColor: color, borderSize: size },
    text: { color },
  };
}

export function overlayName(name) {
  const custom = {
    fibonacciLine: 'workbenchFibonacci',
    horizontalStraightLine: 'workbenchHorizontal',
    segment: 'workbenchTrendline',
  };
  return custom[name] ?? name;
}

export function registerDrawings(library, chart) {
  for (const horizontal of [true, false]) {
    library.registerOverlay({
      name: horizontal ? 'workbenchHorizontal' : 'workbenchTrendline',
      totalStep: horizontal ? 2 : 3,
      needDefaultPointFigure: true,
      needDefaultYAxisFigure: horizontal,
      createPointFigures({ coordinates, overlay, bounding }) {
        const [first, second] = coordinates;
        if (!first || (!horizontal && !second)) return [];
        const points = horizontal
          ? [{ x: 0, y: first.y }, { x: bounding.width, y: first.y }]
          : [first, second];
        return [{
          type: 'line',
          attrs: { coordinates: points },
          styles: { style: 'solid', ...overlay.styles?.line },
        }];
      },
    });
  }
  library.registerOverlay({
    name: 'workbenchFibonacci',
    totalStep: 3,
    needDefaultPointFigure: true,
    createPointFigures({ coordinates, overlay, bounding }) {
      const [first, second] = coordinates;
      if (!second) return [];
      const right = (bounding?.width ?? chart.getSize?.('candle_pane', 'main')?.width
        ?? Math.max(first.x, second.x)) - 1;
      const label = Math.max(0, right - 8);
      const left = Math.min(first.x, second.x);
      return FIBONACCI_LEVELS.flatMap(([level, color]) => {
        const y = second.y + (first.y - second.y) * level;
        const price = overlay.points[1].value +
          (overlay.points[0].value - overlay.points[1].value) * level;
        return [
          { type: 'line', attrs: { coordinates: [{ x: left, y }, { x: right, y }] }, styles: { ...overlay.styles?.line, color } },
          { type: 'text', attrs: { x: label, y, align: 'right', baseline: 'middle', text: `${(level * 100).toFixed(1)}% · ${price.toFixed(2)}` },
            styles: { ...overlay.styles?.text, color, weight: 'bold' } },
        ];
      });
    },
  });
  library.registerOverlay({
    name: 'volumeProfile',
    totalStep: 2,
    needDefaultPointFigure: true,
    createPointFigures({ coordinates, overlay, bounding }) {
      const [anchor] = coordinates;
      if (!anchor) return [];
      const bins = overlay.extendData?.bins ?? [];
      const maximum = Math.max(0, ...bins.map(bin => bin.volume));
      if (!maximum) {
        return [{ type: 'text', attrs: { x: anchor.x, y: anchor.y, text: 'Volume profile' } }];
      }
      const right = (bounding?.width ?? chart.getSize?.('candle_pane', 'main')?.width ?? anchor.x + 150) - 1;
      const maxWidth = Math.min(right * .23, 180);
      return bins.filter(bin => bin.volume > 0).flatMap(bin => {
        const [high, low] = chart.convertToPixel(
          [bin.high, bin.low].map(value => ({ timestamp: overlay.points[0].timestamp, value })),
          { paneId: 'candle_pane' },
        ).map(point => point.y);
        if (!Number.isFinite(high) || !Number.isFinite(low)) return [];
        let edge = right;
        return [
          [bin.up ?? 0, '#2dc08ecc'],
          [bin.down ?? 0, '#f05e75cc'],
          [bin.neutral ?? (bin.up == null ? bin.volume : 0), '#90a4af99'],
        ].filter(([volume]) => volume > 0).map(([volume, color]) => {
          const width = maxWidth * volume / maximum;
          edge -= width;
          return {
            type: 'rect',
            attrs: { x: edge, y: Math.min(low, high), width, height: Math.max(1, Math.abs(low - high)) },
            styles: { style: 'fill', color },
          };
        });
      });
    },
  });
  for (const name of ['rectangle', 'priceRange']) {
    library.registerOverlay({
      name,
      totalStep: 3,
      needDefaultPointFigure: true,
      createPointFigures({ coordinates, overlay }) {
        const [a, b] = coordinates;
        if (!b) return [];
        const rect = {
          x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
          width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
        };
        const figures = [{
          type: 'rect', attrs: rect,
          styles: { style: 'stroke_fill', ...overlay.styles?.rect },
        }];
        if (name === 'priceRange') {
          const first = overlay.points[0].value;
          const difference = overlay.points[1].value - first;
          const percentage = first ? ` (${(100 * difference / first).toFixed(2)}%)` : '';
          figures.push({
            type: 'text', attrs: { x: rect.x, y: rect.y, text: `$${difference.toFixed(2)}${percentage}` },
          });
        }
        return figures;
      },
    });
  }
}

export function drawingPoints(overlay, bars) {
  return overlay.points.map(({ timestamp, dataIndex, value }) => ({
    timestamp: timestamp ?? bars[Math.max(0, Math.min(dataIndex ?? bars.length - 1, bars.length - 1))]?.timestamp,
    value,
  }));
}
