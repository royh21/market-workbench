const FIBONACCI_LEVELS = [0, .236, .382, .5, .618, .786, 1];

export function drawingAppearance(drawing) {
  const { color, size } = drawing.style ?? { color: '#53c6ba', size: 1 };
  return {
    line: { color, size },
    rect: { color: `${color}22`, borderColor: color, borderSize: size },
    text: { color },
  };
}

export function overlayName(name) {
  return name === 'fibonacciLine' ? 'workbenchFibonacci' : name;
}

export function registerDrawings(library, chart) {
  library.registerOverlay({
    name: 'workbenchFibonacci',
    totalStep: 3,
    needDefaultPointFigure: true,
    createPointFigures({ coordinates, overlay, bounding }) {
      const [first, second] = coordinates;
      if (!second) return [];
      const right = Math.max(first.x, second.x);
      const label = Math.max(0, Math.min(right + 5, (bounding?.width ?? right + 85) - 80));
      const left = Math.min(first.x, second.x);
      return FIBONACCI_LEVELS.flatMap(level => {
        const y = second.y + (first.y - second.y) * level;
        const price = overlay.points[1].value +
          (overlay.points[0].value - overlay.points[1].value) * level;
        return [
          { type: 'line', attrs: { coordinates: [{ x: left, y }, { x: right, y }] }, styles: overlay.styles?.line },
          { type: 'text', attrs: { x: label, y, baseline: 'middle', text: `${(level * 100).toFixed(1)}% · ${price.toFixed(2)}` },
            styles: overlay.styles?.text },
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
      const available = (bounding?.width ?? anchor.x + 150) - anchor.x;
      const direction = available >= 145 ? 1 : -1;
      const maxWidth = Math.min(140, Math.max(anchor.x, available));
      const color = overlay.styles?.line?.color ?? '#53c6ba';
      return bins.filter(bin => bin.volume > 0).flatMap(bin => {
        const [high, low] = chart.convertToPixel(
          [{ timestamp: overlay.points[0].timestamp, value: bin.high }, { timestamp: overlay.points[0].timestamp, value: bin.low }], { paneId: 'candle_pane' },
        ).map(point => point.y);
        if (!Number.isFinite(high) || !Number.isFinite(low)) return [];
        const width = maxWidth * bin.volume / maximum;
        return [{
          type: 'rect',
          attrs: { x: anchor.x + (direction < 0 ? -width : 0), y: Math.min(low, high),
            width, height: Math.max(1, Math.abs(low - high)) },
          styles: { style: 'stroke_fill', color: `${color}${bin.volume === maximum ? 'aa' : '66'}`,
            borderColor: `${color}aa`, borderSize: overlay.styles?.line?.size ?? 1 },
        }];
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
