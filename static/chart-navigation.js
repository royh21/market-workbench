export function enableTimeAxisWheel(chart, container) {
  chart.overrideXAxis({ scrollZoomEnabled: true });
  container.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || event.deltaY === 0 ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;

    const timeAxis = chart.getDom('x_axis_pane', 'main');
    if (!timeAxis?.contains(event.target)) return;

    const plot = chart.getDom('candle_pane', 'main');
    if (!plot) return;

    const bounds = plot.getBoundingClientRect();
    event.preventDefault();
    event.stopImmediatePropagation();

    // Give the existing chart wheel handler a point inside the plot at the same date.
    plot.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: event.clientX,
      clientY: bounds.top + bounds.height / 2,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    }));
  }, { capture: true, passive: false });
}
