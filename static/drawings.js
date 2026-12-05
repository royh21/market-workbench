export function registerDrawings(library, chart) {
  library.registerOverlay({
    name: 'volumeProfile',
    totalStep: 2,
    needDefaultPointFigure: true,
    createPointFigures({ coordinates, overlay }) {
      const [anchor] = coordinates;
      if (!anchor) return [];
      const bins = overlay.extendData?.bins ?? [];
      const maximum = Math.max(0, ...bins.map(bin => bin.volume));
      if (!maximum) {
        return [{ type: 'text', attrs: { x: anchor.x, y: anchor.y, text: 'Volume profile' } }];
      }
      return bins.filter(bin => bin.volume > 0).map(bin => {
        const [high, low] = chart.convertToPixel(
          [{ value: bin.high }, { value: bin.low }], { paneId: 'candle_pane' },
        ).map(point => point.y);
        return {
          type: 'rect',
          attrs: { x: anchor.x, y: Math.min(low, high),
            width: 140 * bin.volume / maximum, height: Math.max(1, Math.abs(low - high)) },
          styles: { style: 'fill', color: bin.volume === maximum ? '#eda85f99' : '#53c6ba66' },
        };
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
          styles: { style: 'stroke_fill', color: '#3baaa833', borderColor: '#53c6ba', borderSize: 1 },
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
    timestamp: timestamp ?? bars[dataIndex]?.timestamp,
    value,
  }));
}
