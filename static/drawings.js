export function registerDrawings(library) {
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
