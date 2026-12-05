export function installTickerKeys({ input, exchange, form, openTyped, onEscape }) {
  let original;
  function restore() {
    if (!original) return;
    input.value = original.value;
    exchange.value = original.exchange;
    original = undefined;
  }

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape') {
      if (original || event.target === input) {
        event.preventDefault();
        restore();
        input.blur();
      } else {
        onEscape();
      }
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat ||
        event.target?.closest?.('input, select, textarea, [contenteditable]:not([contenteditable=false])')) return;
    if (!/^[a-z]$/i.test(event.key)) return;
    event.preventDefault();
    original = { value: input.value, exchange: exchange.value };
    input.value = event.key.toUpperCase();
    input.focus();
  }, true);

  form.addEventListener('submit', event => {
    if (!original) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const ticker = input.value.toUpperCase();
    const fallback = exchange.value;
    restore();
    input.blur();
    openTyped(ticker, fallback);
  }, true);
}
