export function installWorkspace({ request, openChart }) {
  const el = id => document.getElementById(id);
  const holding = el('holding-form');
  const note = el('note-form');
  const alert = el('alert-form');
  const selector = el('watchlists');
  let symbol;
  let lists = [];
  let stockBusy = false;
  let listBusy = false;
  let listRevision = 0;

  function renderStock(stock = {}) {
    holding.elements.units.value = stock.units ?? '';
    el('stock-notes').replaceChildren(...[...(stock.notes ?? [])].reverse().map(entry => {
      const item = document.createElement('li');
      const date = document.createElement('time');
      date.dateTime = entry.writtenAt;
      date.textContent = new Date(entry.writtenAt).toLocaleString();
      const text = document.createElement('p');
      text.textContent = entry.text;
      item.append(date, text);
      return item;
    }));
    const rule = stock.alert;
    alert.elements.direction.value = rule?.direction ?? 'above';
    alert.elements.target.value = rule?.target ?? '';
    el('alert-clear').disabled = !rule;
    el('alert-result').textContent = rule?.triggeredAt
      ? `Triggered at $${rule.triggeredPrice.toFixed(2)} · ${new Date(rule.triggeredAt).toLocaleString()}`
      : rule ? `Watching for $${rule.target} or ${rule.direction} when you reopen this stock.` : '';
    el('alert-result').classList.toggle('alert-triggered', Boolean(rule?.triggeredAt));
  }

  async function changeStock(payload, onSaved) {
    const current = symbol;
    if (!current || stockBusy) return;
    stockBusy = true;
    el('stock-workspace-status').textContent = '';
    try {
      const stock = await request(`/api/stock/${current}`, 'POST', payload);
      if (current === symbol) {
        renderStock(stock);
        onSaved?.();
        el('stock-workspace-status').textContent = 'Saved.';
      }
    } catch (error) {
      if (current === symbol) el('stock-workspace-status').textContent = error.message;
    } finally {
      stockBusy = false;
    }
  }

  holding.onsubmit = event => {
    event.preventDefault();
    changeStock({ action: 'units', units: holding.elements.units.valueAsNumber });
  };
  note.onsubmit = event => {
    event.preventDefault();
    changeStock({ action: 'note', text: note.elements.text.value, mode: note.elements.mode.value },
      () => { note.elements.text.value = ''; });
  };
  alert.onsubmit = event => {
    event.preventDefault();
    changeStock({ action: 'alert', direction: alert.elements.direction.value, target: alert.elements.target.valueAsNumber });
  };
  el('alert-clear').onclick = () => changeStock({ action: 'clear-alert' });

  function renderLists(preferred = selector.value) {
    selector.replaceChildren(...lists.map(list => new Option(list.name, list.id)));
    if (lists.some(list => list.id === preferred)) selector.value = preferred;
    selector.disabled = !lists.length;
    const selected = lists.find(list => list.id === selector.value);
    el('watchlist-add').disabled = !selected || !symbol || selected.symbols.includes(symbol);
    el('watchlist-delete').disabled = !selected;
    el('watchlist-items').replaceChildren(...(selected?.symbols ?? []).map(ticker => {
      const row = document.createElement('li');
      const open = document.createElement('button');
      open.textContent = ticker;
      open.onclick = () => openChart(ticker);
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${ticker} from ${selected.name}`);
      remove.onclick = () => changeList({ action: 'remove', id: selected.id, symbol: ticker });
      row.append(open, remove);
      return row;
    }));
  }

  async function changeList(payload) {
    if (listBusy) return;
    listBusy = true;
    ++listRevision;
    el('watchlist-status').textContent = '';
    try {
      lists = await request('/api/watchlists', 'POST', payload);
      renderLists(payload.action === 'create' ? lists.at(-1)?.id : selector.value);
      if (payload.action === 'create') el('create-watchlist').reset();
    } catch (error) {
      el('watchlist-status').textContent = error.message;
    } finally {
      listBusy = false;
    }
  }

  selector.onchange = () => renderLists();
  el('create-watchlist').onsubmit = event => {
    event.preventDefault();
    changeList({ action: 'create', name: event.currentTarget.elements.name.value });
  };
  el('watchlist-add').onclick = () => changeList({ action: 'add', id: selector.value, symbol });
  el('watchlist-delete').onclick = () => {
    const selected = lists.find(list => list.id === selector.value);
    if (selected && window.confirm(`Delete watchlist “${selected.name}”?`)) {
      changeList({ action: 'delete', id: selected.id });
    }
  };
  renderLists();
  request('/api/watchlists').then(result => {
    if (listRevision === 0) { lists = result; renderLists(); }
  }).catch(error => { el('watchlist-status').textContent = error.message; });

  return {
    showStock(current, stock) {
      symbol = current;
      el('stock-workspace').hidden = false;
      note.reset();
      el('stock-workspace-status').textContent = '';
      renderStock(stock);
      if (stock?.alert?.triggeredAt) el('stock-workspace').open = true;
      renderLists();
    },
  };
}
