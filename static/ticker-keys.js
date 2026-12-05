export function isEditing(target) {
  return Boolean(target?.closest?.('input, select, textarea, [contenteditable]:not([contenteditable=false])'));
}

export function installTickerKeys({ input, exchange, form, openTyped, onEscape }) {
  let original;
  input.addEventListener('focus', () => {
    original ??= input.value;
  });

  function submit() {
    const ticker = input.value.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(ticker)) {
      input.setCustomValidity('Enter a stock ticker.');
      input.reportValidity();
      input.setCustomValidity('');
      return;
    }
    original = undefined;
    input.blur();
    openTyped(ticker, exchange.value);
  }

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.target === input && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      submit();
      return;
    }
    if (event.key === 'Escape') {
      if (event.target === input) {
        event.preventDefault();
        input.value = original ?? input.value;
        original = undefined;
        input.blur();
      } else if (!isEditing(event.target)) {
        onEscape();
      }
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || isEditing(event.target)) return;
    if (!/^[a-z]$/i.test(event.key)) return;
    event.preventDefault();
    original = input.value;
    input.value = event.key.toUpperCase();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, true);

  input.addEventListener('blur', () => { original = undefined; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    submit();
  });
}
