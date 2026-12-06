import { drawingAppearance, drawingPoints, drawingStyle, overlayName } from './drawings.js';
import { isEditing } from './ticker-keys.js';

export function installDrawingController({ chart, getContext, request, status }) {
  const toolbar = document.getElementById('drawing-toolbar');
  const list = document.getElementById('drawings');
  const dialog = document.getElementById('drawing-style');
  const styleForm = document.getElementById('drawing-style-form');
  const tools = [...toolbar.querySelectorAll('[data-tool]')];
  const names = new Map(tools.map(button => [button.dataset.tool, button.title]));
  const groupId = 'saved-drawings';
  const endpoint = context => `/api/drawings/${context.symbol}`;
  let draft;
  let selected;
  let clipboard;
  const history = new Map();
  let deferredUndo;
  let drawings = [];
  let requestNumber = 0;
  let renderNumber = 0;
  let pending = false;
  let editing;
  let dragging = false;

  function select(id) {
    selected = id;
    for (const item of list.children) item.classList.toggle('selected', item.dataset.id === id);
  }

  function crosshair() {
    if (draft) chart.removeOverlay({ id: draft });
    draft = undefined;
    tools.forEach(button => button.setAttribute('aria-pressed', String(!button.dataset.tool)));
  }

  function reset() {
    ++requestNumber;
    ++renderNumber;
    crosshair();
    chart.removeOverlay({ groupId });
    list.replaceChildren();
    selected = undefined;
    drawings = [];
    dragging = false;
    if (dialog.open) dialog.close();
  }

  async function mutate(context, action) {
    if (pending || !context) return;
    pending = true;
    try {
      const inverse = await action();
      if (inverse) {
        const stack = history.get(context.symbol) ?? [];
        stack.push(inverse);
        history.set(context.symbol, stack);
      }
      const current = getContext();
      if (current?.symbol === context.symbol) await refresh(current, true);
    } catch (error) {
      status(error.message);
      if (getContext() === context) await refresh(context, true).catch(() => {});
    } finally {
      pending = false;
      if (deferredUndo === getContext()?.symbol && deferredUndo) {
        deferredUndo = undefined;
        queueMicrotask(undo);
      } else {
        deferredUndo = undefined;
      }
    }
  }

  function create(context, drawing) {
    return mutate(context, async () => {
      const saved = await request(endpoint(context), 'POST', drawing);
      if (getContext() === context) selected = saved.id;
      return () => request(`${endpoint(context)}/${saved.id}`, 'DELETE');
    });
  }

  function update(context, before, after) {
    return mutate(context, async () => {
      const path = `${endpoint(context)}/${before.id}`;
      await request(path, 'PUT', after);
      return () => request(path, 'PUT', before);
    });
  }

  function remove(context, drawing) {
    return mutate(context, async () => {
      await request(`${endpoint(context)}/${drawing.id}`, 'DELETE');
      return () => request(endpoint(context), 'POST', drawing);
    });
  }

  function undo() {
    const context = getContext();
    if (draft) {
      crosshair();
      return;
    }
    if (!context) return;
    if (pending) {
      deferredUndo = context.symbol;
      return;
    }
    const stack = history.get(context.symbol);
    const inverse = stack?.at(-1);
    if (!inverse) return;
    return mutate(context, async () => {
      await inverse();
      stack.pop();
    });
  }

  function edit(context, drawing) {
    select(drawing.id);
    editing = { context, drawing };
    const { color, size } = drawingStyle(drawing);
    styleForm.elements.color.value = color;
    styleForm.elements.size.value = size;
    if (!dialog.open) dialog.showModal();
  }

  styleForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing) return;
    const { context, drawing } = editing;
    const style = { color: styleForm.elements.color.value, size: Number(styleForm.elements.size.value) };
    dialog.close();
    if (context === getContext()) update(context, drawing, { ...drawing, style });
  });
  document.getElementById('cancel-style').onclick = () => dialog.close();
  document.getElementById('undo').onclick = undo;

  function weekKey(timestamp) {
    const day = Math.floor(timestamp / 86400000);
    return day - ((day + 3) % 7);
  }

  function addDrawing(context, drawing, render, weeks) {
    const points = weeks ? drawing.points.map(point => ({
      ...point, timestamp: weeks.get(weekKey(point.timestamp)) ?? point.timestamp,
    })) : drawing.points;
    const id = drawing.id;
    const choose = () => { select(id); return false; };
    const openEditor = () => { dragging = false; edit(context, drawing); return true; };
    chart.createOverlay({
      id, points, name: overlayName(drawing.name),
      groupId, paneId: 'candle_pane', styles: drawingAppearance(drawing),
      onClick: choose,
      onSelected: choose,
      onRightClick: openEditor,
      onPressedMoveStart: () => { dragging = true; select(id); },
      onPressedMoveEnd: ({ overlay }) => {
        dragging = false;
        const moved = drawingPoints(overlay, context.bars);
        if (weeks) moved.forEach((point, index) => {
          if (point.timestamp === points[index]?.timestamp) point.timestamp = drawing.points[index].timestamp;
        });
        update(context, drawing, { ...drawing, points: moved });
      },
    });
    const item = document.createElement('li');
    item.dataset.id = id;
    const label = document.createElement('button');
    label.textContent = drawing.label ?? names.get(drawing.name) ?? drawing.name;
    label.onclick = choose;
    label.oncontextmenu = event => { event.preventDefault(); openEditor(); };
    const removeButton = document.createElement('button');
    removeButton.textContent = 'Delete';
    removeButton.onclick = () => remove(context, drawing);
    item.append(label, removeButton);
    list.append(item);
    if (drawing.name === 'volumeProfile') {
      const anchor = drawing.points[0].timestamp;
      request(`/api/profile/${context.symbol}?anchor=${anchor}`).then(result => {
        if (render !== renderNumber || getContext() !== context) return;
        chart.overrideOverlay({ id, extendData: result });
        label.title = result.notice;
        if (!result.bins.length) label.textContent += ' (unavailable)';
        else if (result.firstBar && result.firstBar - anchor > 4 * 86400000) label.textContent += ' (partial)';
      }).catch(error => {
        label.title = error.message;
        label.textContent += ' (unavailable)';
      });
    }
  }

  async function refresh(context, force = false) {
    if (!context || (!force && (draft || pending || dragging || dialog.open))) return;
    const sequence = ++requestNumber;
    const next = await request(endpoint(context));
    if (getContext() !== context || sequence !== requestNumber || (!force && (draft || pending || dragging || dialog.open))) return;
    if (!force && JSON.stringify(next) === JSON.stringify(drawings)) return;
    drawings = next;
    const render = ++renderNumber;
    const restoreSelection = selected;
    chart.removeOverlay({ groupId });
    list.replaceChildren();
    const weeks = context.interval === 'week'
      ? new Map(context.bars.map(bar => [weekKey(bar.timestamp), bar.timestamp])) : null;
    drawings.forEach(drawing => addDrawing(context, drawing, render, weeks));
    select(drawings.some(drawing => drawing.id === restoreSelection) ? restoreSelection : undefined);
  }

  tools.forEach(button => {
    button.onclick = () => {
      crosshair();
      const context = getContext();
      const name = button.dataset.tool;
      if (!name || !context?.bars.length || pending) return;
      select(undefined);
      tools.forEach(tool => tool.setAttribute('aria-pressed', String(tool === button)));
      draft = chart.createOverlay({
        name: overlayName(name), paneId: 'candle_pane', styles: drawingAppearance({ name }),
        onDrawEnd: ({ overlay }) => {
          const points = drawingPoints(overlay, context.bars);
          queueMicrotask(() => {
            if (draft === overlay.id) crosshair();
            if (context === getContext()) create(context, { name, points });
          });
        },
      });
      if (!draft) {
        crosshair();
        status('The drawing tool could not start.');
      }
    };
  });

  const plot = document.getElementById('chart');
  let chartRightClick = -Infinity;
  document.addEventListener('pointerdown', event => {
    if (event.button === 2) chartRightClick = plot.contains(event.target) ? event.timeStamp : -Infinity;
  }, true);
  document.addEventListener('contextmenu', event => {
    if (plot.contains(event.target) || event.timeStamp - chartRightClick < 1500) {
      event.preventDefault();
      chartRightClick = -Infinity;
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.isComposing || isEditing(event.target) || dialog.open ||
        !(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) undo();
  }, true);
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || isEditing(event.target) || dialog.open) return;
    const context = getContext();
    const drawing = drawings.find(item => item.id === selected);
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (!command && event.key === 'Delete' && drawing) {
      event.preventDefault();
      remove(context, drawing);
    } else if (command && key === 'c' && drawing) {
      event.preventDefault();
      const { name, points, style, label } = drawing;
      clipboard = { name, points, style, label, reference: context.bars.at(-1)?.close };
    } else if (command && key === 'v' && clipboard && context) {
      event.preventDefault();
      const { name, points, style, label, reference } = clipboard;
      const last = context.bars.at(-1)?.close;
      const scale = last && reference ? last / reference : 1;
      create(context, {
        name, style, label,
        points: points.map(point => ({ ...point, value: point.value * scale + (last ?? 0) * .005 })),
      });
    }
  });
  return {
    reset, refresh, cancel: crosshair,
    escape() { if (draft) crosshair(); else select(undefined); },
  };
}
