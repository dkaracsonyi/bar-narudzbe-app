'use strict';
/* global formatMoney, bar, parseTable, guessColumns, toItems, applyTheme, inkOn, DEFAULT_COLORS */
const $ = (id) => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let S = null; // latest state from the app
let tab = null;
let selectedTable = null;
let selectedFloor = null;
let selectedType = null;

// Everything on screen is built from text nodes, so a guest's name can never become code.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list' && key !== 'role') el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

async function call(action, payload) {
  const { value, error } = await bar.call(action, payload);
  if (error) throw new Error(error);
  return value;
}
const run = (action, payload) => call(action, payload).catch((err) => toast(err.message));

let toastTimer;
function toast(message, actionLabel, onAction) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren(h('span', {}, message), actionLabel
    ? h('button', { onclick: () => { $('toast').hidden = true; onAction(); } }, actionLabel) : '');
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 8000);
}

const field = (label, input, hint) => h('label', { className: 'field' }, label, input, hint && h('small', {}, hint));

// A form in a dialog. `submit` may throw to show its message and stay open.
function icon(name) {
  return s('svg', { class: 'icon', 'aria-hidden': 'true' }, s('use', { href: `#i-${name}` }));
}
function openForm({ title, body = [], button, danger, submit, wide }) {
  const dialog = $('dialog');
  const error = h('p', { className: 'error', role: 'alert', hidden: true });
  const confirm = h('button', { type: 'submit', className: danger ? 'danger-fill' : 'main' }, button);
  dialog.replaceChildren(h('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      confirm.disabled = true;
      try { await submit(); dialog.close(); } catch (err) { error.textContent = err.message; error.hidden = false; }
      confirm.disabled = false;
    },
  }, h('h2', {}, title), body, error,
  h('div', { className: 'row' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Odustani'), confirm)));
  dialog.classList.toggle('wide', Boolean(wide));
  dialog.showModal();
  dialog.querySelector('input, select, textarea')?.select?.();
}

// ---------- Tabs and header ----------

function show(name) {
  tab = name;
  for (const button of document.querySelectorAll('[role=tab]')) {
    const on = button.dataset.tab === name;
    button.setAttribute('aria-selected', on);
    button.tabIndex = on ? 0 : -1;
    $(`view-${button.dataset.tab}`).hidden = !on;
  }
  if (name === 'settings') renderSettings();
  if (name === 'summary') loadSummary();
  if (S) renderHeader();
  run('viewing', { tab: name });
}
document.querySelector('[role=tablist]').addEventListener('click', (e) => {
  const button = e.target.closest('[role=tab]');
  if (button) show(button.dataset.tab);
});
document.querySelector('[role=tablist]').addEventListener('keydown', (e) => {
  const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!by) return;
  const tabs = [...document.querySelectorAll('[role=tab]')];
  const next = tabs[(tabs.indexOf(document.activeElement) + by + tabs.length) % tabs.length];
  show(next.dataset.tab);
  next.focus();
});
$('accepting').addEventListener('change', (e) => run('updateSettings', { accepting: e.target.checked }));

function renderHeader() {
  const { settings, orders, connection } = S;
  $('bar-name').textContent = settings.barName;
  $('order-count').hidden = !orders.length;
  $('order-count').textContent = orders.length;
  $('accepting').checked = settings.accepting;
  $('accepting-text').textContent = settings.accepting ? 'Primamo narudžbe' : 'Narudžbe su pauzirane';
  document.title = orders.length ? `(${orders.length}) ${settings.barName}` : settings.barName;

  const link = !connection.base ? ['bad', 'Nije povezano']
    : settings.mode === 'wifi' ? ['good', 'Povezano preko Wi-Fija']
      : S.online.problem ? ['bad', 'Nema veze'] : S.online.reach === 'ok' ? ['good', 'Povezano'] : ['wait', 'Provjeravam vezu'];
  $('link-status').className = `link-status ${link[0]}`;
  $('link-status').textContent = link[1];

  let message = '';
  let button = null;
  if (connection.status === 'error') message = connection.error;
  else if (connection.status === 'setup') {
    message = 'Gosti još ne mogu naručivati. Uključite internetsko naručivanje.';
    if (tab !== 'settings') button = h('button', { onclick: () => show('settings') }, 'Otvori postavke');
  } else if (connection.status === 'offline') message = 'Računalo nije spojeno na mrežu pa gosti ne mogu naručivati. Spojite ga na Wi-Fi bara ili kabel.';
  else if (S.online.problem) {
    message = S.online.problem;
    button = h('button', { onclick: goOnline }, 'Popravi');
  }
  else if (connection.base && settings.printedBase && settings.printedBase !== connection.base) {
    message = `Adresa se promijenila pa isprintani QR kodovi više ne rade (${settings.printedBase}). Ponovno ih spremite i isprintajte.`;
    button = h('button', { onclick: () => run('acceptAddress') }, 'Zatvori');
  }
  $('notice').hidden = !message;
  const key = `${message}|${button?.textContent}`;
  if ($('notice').dataset.key !== key) {
    $('notice').dataset.key = key;
    $('notice').replaceChildren(h('span', {}, message), button || '');
  }
}

// ---------- Orders ----------

const knownOrders = new Set();
let firstOrders = true;

function waited(order) {
  const minutes = Math.max(0, Math.floor((Date.now() - order.createdAt) / 60000));
  if (minutes < 1) return { text: 'Upravo sada', late: false };
  const text = minutes < 60 ? `Čeka ${minutes} min` : `Čeka ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return { text, late: minutes >= 10 };
}

function ticket(order) {
  return h('article', { className: 'ticket', 'data-id': order.id, 'aria-label': `Narudžba ${order.number}` },
    h('button', { className: 'floor', title: 'Prikaži stol na tlocrtu', hidden: true, onclick: () => showOnFloor(order) }),
    h('header', {},
      h('div', { className: 'top' }, h('h2', {}, order.tableName),
        order.kind === 'order' && h('button', { className: 'cancel danger', 'aria-label': `Otkaži narudžbu: ${order.tableName}, ${order.customer}`, onclick: () => finish(order, true) }, 'Otkaži')),
      order.customer && h('p', { className: 'who' }, order.customer), h('p', { className: 'wait' })),
    order.kind !== 'order' && h('p', { className: 'call' }, icon(order.kind === 'bill' ? 'cash' : 'hand'), order.kind === 'bill' ? 'Želi platiti' : 'Zove konobara'),
    order.kind === 'order' && h('ul', { tabIndex: -1 }, order.items.map((l) => h('li', {}, h('b', {}, `${l.quantity}×`), h('span', {}, l.name)))),
    order.note && h('p', { className: 'note' }, h('b', {}, 'Napomena: '), order.note),
    h('footer', {},
      order.payment && h('p', { className: 'pay' }, h('span', { className: 'how' }, icon(order.payment === 'card' ? 'card' : 'cash'), order.payment === 'card' ? 'Plaća karticom' : 'Plaća gotovinom'),
        order.kind === 'order' && h('span', {}, formatMoney(order.total, S.settings.currency))),
      h('div', { className: 'actions' },
        h('button', { className: 'coming', onclick: (e) => run('setComing', { id: order.id, coming: e.currentTarget.getAttribute('aria-pressed') !== 'true' }) }, 'Stižem'),
        h('button', { className: 'main', onclick: () => finish(order) }, 'Gotovo'))));
}

async function finish(order, cancelled = false) {
  try {
    await call('setDone', { id: order.id, done: true, cancelled });
    toast(`${[order.tableName, order.customer].filter(Boolean).join(', ')}: ${cancelled ? 'otkazano' : 'gotovo'}`, 'Vrati', () => run('setDone', { id: order.id, done: false }));
  } catch (err) { toast(err.message); }
}

// Naming the floor only helps once there are tables on more than one.
const usesFloors = () => new Set(S.tables.filter((t) => t.shape !== 'fixture').map((t) => t.floorId)).size > 1;

function paintFloor(el, floor) {
  el.style.setProperty('--floor', floor.color);
  el.style.setProperty('--on-floor', inkOn(floor.color));
}

function showOnFloor({ tableId }) {
  const { orders, tables } = S;
  selectedTable = tables.some((t) => t.id === tableId) ? tableId : null;
  selectedFloor = orders.find((o) => o.tableId === tableId)?.floorId ?? selectedFloor;
  show('floor');
  renderFloor();
  renderPanel();
}

function renderOrders() {
  const rail = $('rail');
  const before = new Map([...rail.children].map((el) => [el.dataset.id, el]));
  const left = new Map([...before].map(([id, el]) => [id, el.getBoundingClientRect().left]));
  const wanted = new Set(S.orders.map((o) => o.id));
  for (const [id, el] of before) if (!wanted.has(id)) el.remove();

  const arrived = [];
  S.orders.forEach((order, index) => {
    let el = before.get(order.id);
    if (!el) { el = ticket(order); arrived.push(el); }
    el.querySelector('h2').textContent = order.tableName;
    const floor = usesFloors() && S.floors.find((f) => f.id === order.floorId);
    const band = el.querySelector('.floor');
    band.hidden = !floor;
    if (floor) { band.textContent = floor.name; paintFloor(band, floor); }
    el.querySelector('.coming').setAttribute('aria-pressed', Boolean(order.comingAt));
    el.classList.toggle('underway', Boolean(order.comingAt));
    if (rail.children[index] !== el) rail.insertBefore(el, rail.children[index] || null);
  });

  if (!calm.matches && tab === 'orders') {
    const timing = { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' };
    for (const el of rail.children) {
      const now = el.getBoundingClientRect().left;
      const from = arrived.includes(el) ? innerWidth : left.get(el.dataset.id);
      if (from !== now) el.animate([{ transform: `translateX(${from - now}px)` }, { transform: 'none' }], timing);
    }
  }
  const fresh = S.orders.some((o) => !knownOrders.has(o.id));
  S.orders.forEach((o) => knownOrders.add(o.id));
  if (fresh && !firstOrders && S.settings.sound) chime();
  firstOrders = false;

  const tables = S.tables.some((t) => t.shape !== 'fixture');
  $('orders-empty-text').textContent = !tables ? 'Najprije nacrtajte stolove u tlocrtu. Svaki dobiva svoj QR kod.'
    : !S.items.length ? 'Cjenik je prazan pa gosti još nemaju što naručiti. Dodajte pića u cjenik.'
      : 'Nove narudžbe pojavit će se ovdje čim ih gost pošalje.';
  tick();
}

function tick() {
  if (!S) return;
  for (const order of S.orders) {
    const el = $('rail').querySelector(`[data-id="${order.id}"] .wait`);
    if (!el) continue;
    const { text, late } = waited(order);
    el.textContent = text;
    el.classList.toggle('late', late);
    el.closest('.ticket').classList.toggle('overdue', late);
  }
}
setInterval(tick, 10_000);

let audio;
function chime() {
  audio ??= new AudioContext();
  [880, 1318.5].forEach((pitch, i) => {
    const at = audio.currentTime + i * 0.16;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = pitch;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
    osc.connect(gain).connect(audio.destination);
    osc.start(at);
    osc.stop(at + 0.75);
  });
}

// ---------- Floor plan ----------

const GRID = 20;
const snap = (n) => Math.round(n / GRID) * GRID;
const clamp = (n, min, max) => Math.min(Math.max(n, min), max);
let drag = null;

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

// Seats around a table, only to make the plan easier to recognise: [x, y, rotation].
function chairSpots({ shape, w, h: height }) {
  const out = 9;
  if (shape === 'round') {
    const count = Math.max(3, Math.round((Math.PI * (w + height)) / 2 / 85));
    return Array.from({ length: count }, (_, i) => {
      const a = (i / count) * 2 * Math.PI - Math.PI / 2;
      return [w / 2 + Math.cos(a) * (w / 2 + out), height / 2 + Math.sin(a) * (height / 2 + out), (a * 180) / Math.PI + 90];
    });
  }
  const along = (length) => {
    const count = Math.max(1, Math.floor(length / 65));
    return Array.from({ length: count }, (_, i) => (length * (i + 0.5)) / count);
  };
  const sides = height >= 80 && w < 160 ? along(height).flatMap((y) => [[-out, y, 90], [w + out, y, 90]]) : [];
  return [...along(w).flatMap((x) => [[x, -out, 0], [x, height + out, 0]]), ...sides];
}

function placeShape(g, t) {
  g.setAttribute('transform', `translate(${t.x} ${t.y})`);
  const [chairs, body, label, handle] = g.children;
  chairs.replaceChildren(...(t.shape === 'fixture' ? [] : chairSpots(t)).map(([x, y, turn]) =>
    s('rect', { x: -15, y: -7, width: 30, height: 14, rx: 6, transform: `translate(${x} ${y}) rotate(${turn})` })));
  if (t.shape === 'round') {
    for (const [k, v] of Object.entries({ cx: t.w / 2, cy: t.h / 2, rx: t.w / 2, ry: t.h / 2 })) body.setAttribute(k, v);
  } else { body.setAttribute('width', t.w); body.setAttribute('height', t.h); }
  label.setAttribute('x', t.w / 2);
  label.setAttribute('y', t.h / 2);
  handle.setAttribute('cx', t.w);
  handle.setAttribute('cy', t.h);
  // Shrink long names to fit inside the shape.
  label.removeAttribute('textLength');
  const room = t.w - 16;
  const width = label.getComputedTextLength();
  label.style.fontSize = width > room ? `${Math.max(9, 19 * room / width)}px` : '';
}

function renderFloor() {
  const svg = $('floor');
  if (!svg.childElementCount) {
    svg.setAttribute('viewBox', `0 0 ${S.floor.width} ${S.floor.height}`);
    svg.append(
      s('defs', {}, s('pattern', { id: 'dots', width: 40, height: 40, patternUnits: 'userSpaceOnUse' }, s('circle', { class: 'floor-dot', cx: 20, cy: 20, r: 1.6 }))),
      s('rect', { class: 'floor-bg', width: S.floor.width, height: S.floor.height, rx: 10 }),
      s('rect', { fill: 'url(#dots)', width: S.floor.width, height: S.floor.height }),
      s('g', { id: 'tables' }));
  }
  if (selectedTable && !S.tables.some((t) => t.id === selectedTable)) selectedTable = null;
  // The plan follows the selected table, also when it moves to another floor.
  selectedFloor = S.tables.find((t) => t.id === selectedTable)?.floorId ?? selectedFloor;
  if (!S.floors.some((f) => f.id === selectedFloor)) selectedFloor = S.floors[0].id;
  renderFloors();
  const here = S.tables.filter((t) => t.floorId === selectedFloor);
  if (!drag) {
    const focused = document.activeElement?.dataset?.table;
    const waiting = new Set(S.orders.map((o) => o.tableId));
    const layer = $('tables');
    layer.replaceChildren();
    // Fixtures first, so tables are drawn on top of them.
    for (const t of [...here].sort((a, b) => (b.shape === 'fixture') - (a.shape === 'fixture'))) {
      const label = s('text');
      label.textContent = t.name;
      const g = s('g', {
        class: `t ${t.shape} ${waiting.has(t.id) ? 'waiting' : ''} ${t.id === selectedTable ? 'selected' : ''}`,
        tabindex: 0, role: 'button', 'data-table': t.id,
        'aria-label': waiting.has(t.id) ? `${t.name}, čeka narudžba` : t.name,
      }, s('g', { class: 'chairs' }), s(t.shape === 'round' ? 'ellipse' : 'rect', { class: 'body', rx: 8 }), label, s('circle', { class: 'handle', r: 10 }));
      layer.append(g);
      placeShape(g, t);
      if (focused === t.id) g.focus();
    }
  }
  $('floor-empty').hidden = here.length > 0;
  $('print-all').disabled = !S.tables.some((t) => t.shape !== 'fixture');
}

function renderFloors() {
  const focused = $('floors').contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const current = S.floors.find((f) => f.id === selectedFloor);
  $('floors').replaceChildren(
    ...S.floors.map((f) => {
      const waiting = S.orders.filter((o) => o.floorId === f.id).length;
      const button = h('button', {
        'data-floor': f.id, 'data-key': f.id, 'aria-pressed': f.id === selectedFloor, onclick: () => { selectedTable = null; selectedFloor = f.id; renderFloor(); renderPanel(); },
      }, f.name, waiting > 0 && h('b', { title: 'Na čekanju' }, String(waiting)));
      paintFloor(button, f);
      return button;
    }),
    h('button', { className: 'quiet', 'data-key': 'add', onclick: () => editFloor() }, 'Dodaj kat'),
    h('button', { className: 'quiet', 'data-key': 'edit', 'aria-label': `Uredi kat: ${current.name}`, onclick: () => editFloor(current) }, 'Uredi kat'));
  if (focused) $('floors').querySelector(`[data-key="${focused}"]`)?.focus();
}

function editFloor(floor) {
  const name = h('input', { value: floor?.name || '', maxLength: 24, required: true });
  const color = floor && h('input', { type: 'color', value: floor.color });
  openForm({
    title: floor ? 'Uredi kat' : 'Dodaj kat', button: floor ? 'Spremi' : 'Dodaj kat',
    body: [
      field('Ime', name, floor ? '' : 'Na primjer 2. kat, terasa ili galerija'),
      floor && field('Boja', color, 'Istom su bojom označene narudžbe s ovog kata.'),
      floor && S.floors.length > 1 && h('button', { type: 'button', className: 'danger', onclick: () => confirmRemoveFloor(floor) }, 'Izbriši kat'),
    ].filter(Boolean),
    submit: async () => {
      const id = await call('saveFloor', { id: floor?.id, name: name.value, color: color?.value });
      if (!floor) { selectedTable = null; selectedFloor = id; renderFloor(); renderPanel(); }
    },
  });
}

function confirmRemoveFloor(floor) {
  $('dialog').close();
  openForm({
    title: `Izbrisati „${floor.name}“?`, button: 'Izbriši', danger: true,
    body: [h('p', {}, 'Izbrisati se može samo prazan kat.')], submit: () => call('removeFloor', { id: floor.id }),
  });
}

function selectTable(id) {
  if (selectedTable === id) return;
  selectedTable = id;
  renderFloor();
  renderPanel();
}

$('floor').addEventListener('pointerdown', (e) => {
  const g = e.target.closest('.t');
  if (!g) { document.activeElement?.blur?.(); return selectTable(null); }
  const id = g.dataset.table;
  const resizing = e.target.classList.contains('handle');
  document.activeElement?.blur?.(); // saves a name that is still being typed
  selectTable(id);
  const table = { ...S.tables.find((t) => t.id === id) };
  const el = $('tables').querySelector(`[data-table="${id}"]`);
  const point = toFloor(e);
  drag = { el, table, resizing, start: point, from: { ...table }, moved: false };
  el.focus({ preventScroll: true });
  $('floor').setPointerCapture(e.pointerId);
});
const toFloor = (e) => new DOMPoint(e.clientX, e.clientY).matrixTransform($('floor').getScreenCTM().inverse());
$('floor').addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = toFloor(e);
  const dx = p.x - drag.start.x;
  const dy = p.y - drag.start.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  const { table, from } = drag;
  if (drag.resizing) {
    table.w = clamp(snap(from.w + dx), 60, S.floor.width - from.x);
    table.h = clamp(snap(from.h + dy), 40, S.floor.height - from.y);
  } else {
    table.x = clamp(snap(from.x + dx), 0, S.floor.width - from.w);
    table.y = clamp(snap(from.y + dy), 0, S.floor.height - from.h);
    drag.el.classList.add('dragging');
  }
  placeShape(drag.el, table);
});
async function endDrag() {
  if (!drag) return;
  const { table: { id, x, y, w, h: height }, moved } = drag;
  if (moved) await run('updateTable', { id, x, y, w, h: height });
  drag = null;
  renderFloor();
}
$('floor').addEventListener('pointerup', endDrag);
$('floor').addEventListener('pointercancel', endDrag);
$('floor').addEventListener('keydown', (e) => {
  const id = e.target.closest?.('.t')?.dataset.table;
  if (!id) return;
  const t = S.tables.find((x) => x.id === id);
  const by = { ArrowLeft: [-GRID, 0], ArrowRight: [GRID, 0], ArrowUp: [0, -GRID], ArrowDown: [0, GRID] }[e.key];
  if (by) {
    e.preventDefault();
    selectTable(id);
    run('updateTable', { id, x: clamp(t.x + by[0], 0, S.floor.width - t.w), y: clamp(t.y + by[1], 0, S.floor.height - t.h) });
  } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTable(id); }
  else if (e.key === 'Delete') { selectTable(id); confirmRemoveTable(t); }
});
document.querySelector('.tools').addEventListener('click', async (e) => {
  const add = e.target.closest('[data-add]')?.dataset.add;
  if (add) {
    const id = await run('addTable', { shape: add, floorId: selectedFloor });
    if (id) { selectTable(id); $('table-name')?.select(); }
  } else if (e.target.id === 'print-all') openSlips();
});

async function saveCodes(id) {
  if (await run('saveCodes', { id })) toast('QR kodovi su spremljeni. Isprintajte PDF i stavite po jedan na svaki stol.');
}

// Slips for the small receipt printer: the code and “Naruči online”.
async function openSlips(t) {
  const printers = await run('printers');
  if (!printers) return;
  const { settings } = S;
  const count = t ? 1 : S.tables.filter((x) => x.shape !== 'fixture').length;
  const printer = h('select', { id: 'slip-printer' }, printers.map((p) => h('option', { value: p.name, selected: p.name === settings.printer }, p.label)),
    h('option', { value: '' }, 'Spremi kao PDF, za ispis s drugog računala'));
  const paper = h('select', { id: 'slip-paper' }, [80, 58].map((mm) => h('option', { value: mm, selected: mm === settings.paper }, `Mali printer, ${mm} mm`)),
    !t && h('option', { value: 'a4' }, 'Obični A4 (PDF)'));
  const names = h('input', { type: 'checkbox', id: 'slip-names', checked: settings.slipNames });
  const onSlip = h('div', { className: 'slip-options' }, field('Printer', printer), h('label', { className: 'check' }, names, 'Ispiši i ime stola'),
    h('p', { className: 'muted' }, 'Na listiću su samo QR kod i „Naruči online“. Svaki kod vrijedi samo za svoj stol, pa uz ime stola nećete zamijeniti listiće.'));
  paper.addEventListener('change', () => { onSlip.hidden = paper.value === 'a4'; });
  openForm({
    title: t ? `QR kod za „${t.name}“` : `QR kodovi za sve stolove (${count})`, button: 'Ispiši',
    body: [field('Papir', paper), onSlip],
    submit: async () => {
      if (paper.value === 'a4') { await saveCodes(); return; }
      if (await call('printSlips', { id: t?.id, printer: printer.value, paper: Number(paper.value), slipNames: names.checked })) {
        toast(printer.value ? 'Poslano na printer.' : 'PDF je spremljen. Pri ispisu odaberite stvarnu veličinu (100 %).');
      }
    },
  });
}

function confirmRemoveTable(t) {
  openForm({
    title: `Izbrisati „${t.name}“?`, button: 'Izbriši', danger: true,
    body: [h('p', {}, t.shape === 'fixture' ? 'Nestat će s tlocrta.' : 'Njegov QR kod prestaje raditi. Već poslane narudžbe ostaju na popisu.')],
    submit: () => call('removeTable', { id: t.id }),
  });
}

let panelKey = '';
function renderPanel() {
  const t = S.tables.find((x) => x.id === selectedTable);
  // Rebuild only when something shown here changed, so typing isn't interrupted.
  const key = JSON.stringify([t?.id, t?.name, t?.floorId, S.floors, S.connection.base]);
  if (key === panelKey) return;
  panelKey = key;
  const panel = $('table-panel');
  if (!t) {
    panel.replaceChildren(h('h2', {}, 'Nijedan stol nije odabran'), h('p', { className: 'muted' }, 'Kliknite stol da mu promijenite ime ili uzmete QR kod. Povucite ga da ga pomaknete, a točku u kutu da mu promijenite veličinu.'));
    return;
  }
  const name = h('input', {
    id: 'table-name', value: t.name, maxLength: 24,
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
    onblur: async () => {
      if (name.value.trim() === t.name) return;
      try { await call('updateTable', { id: t.id, name: name.value }); } catch (err) { name.value = t.name; toast(err.message); }
    },
  });
  const floor = h('select', { onchange: () => run('updateTable', { id: t.id, floorId: floor.value }) },
    S.floors.map((f) => h('option', { value: f.id, selected: f.id === t.floorId }, f.name)));
  const parts = [field('Ime', name), S.floors.length > 1 && field('Kat', floor)].filter(Boolean);
  if (t.shape !== 'fixture') {
    const image = h('img', { alt: `QR kod: ${t.name}` });
    const problem = h('p', { className: 'muted', hidden: true });
    loadQr(t.id, image, problem);
    parts.push(image, problem,
      h('button', { className: 'main', onclick: () => saveCodes(t.id) }, 'Spremi QR kod za ispis'),
      h('button', { onclick: () => openSlips(t) }, 'Ispiši na mali printer'),
      h('button', { onclick: () => run('openGuestPage', { id: t.id }) }, 'Otvori cjenik kao gost'),
      h('button', {
        onclick: () => openForm({
          title: `Zamijeniti QR kod za „${t.name}“?`, button: 'Zamijeni kod',
          body: [h('p', {}, 'Isprintani kod odmah prestaje raditi. Učinite to ako netko naručuje izvan bara pomoću fotografije koda.')],
          submit: async () => { await call('renewTableCode', { id: t.id }); loadQr(t.id, image, problem); toast('Kod je zamijenjen. Isprintajte novi za ovaj stol.'); },
        }),
      }, 'Zamijeni QR kod'));
  }
  parts.push(h('button', { className: 'danger', onclick: () => confirmRemoveTable(t) }, t.shape === 'fixture' ? 'Izbriši' : 'Izbriši stol'));
  panel.replaceChildren(...parts);
}

async function loadQr(id, image, problem) {
  try { image.src = await call('qr', { id }); image.hidden = false; problem.hidden = true; } catch (err) {
    image.hidden = true; problem.textContent = err.message; problem.hidden = false;
  }
}

// ---------- Menu ----------

function editType(type) {
  const name = h('input', { value: type?.name || '', maxLength: 30, required: true });
  openForm({
    title: type ? 'Preimenuj vrstu' : 'Dodaj vrstu', button: type ? 'Spremi' : 'Dodaj vrstu', body: [field('Ime', name, type ? '' : 'Na primjer kokteli ili grickalice')],
    submit: async () => { selectedType = await call('saveCategory', { id: type?.id, name: name.value }); renderMenu(); },
  });
}

function parsePrice(value) {
  const clean = value.replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(clean)) throw new Error('Cijenu upišite kao broj, na primjer 3,50.');
  return Math.round(Number(clean) * 100);
}

function editItem(item) {
  const name = h('input', { value: item?.name || '', maxLength: 60, required: true });
  const description = h('textarea', { value: item?.description || '', maxLength: 160, rows: 2 });
  const price = h('input', { value: item ? (item.price / 100).toFixed(2).replace('.', ',') : '', inputMode: 'decimal', required: true });
  const type = h('select', {}, S.categories.map((c) => h('option', { value: c.id, selected: c.id === (item?.categoryId || selectedType) }, c.name)));
  openForm({
    title: item ? 'Uredi artikl' : 'Dodaj artikl', button: item ? 'Spremi' : 'Dodaj artikl',
    body: [field('Ime', name), field('Opis', description, 'Nije obavezno. Vidi ga samo konobar, gosti ne.'), field(`Cijena (${S.settings.currency})`, price), field('Vrsta', type)],
    submit: () => call('saveItem', { id: item?.id, categoryId: type.value, name: name.value, description: description.value, price: parsePrice(price.value) }),
  });
}

const arrows = (list, entry, index, length) => h('div', { className: 'moves' },
  h('button', { disabled: index === 0, 'aria-label': `Pomakni gore: ${entry.name}`, onclick: () => run('move', { list, id: entry.id, by: -1 }) }, '▲'),
  h('button', { disabled: index === length - 1, 'aria-label': `Pomakni dolje: ${entry.name}`, onclick: () => run('move', { list, id: entry.id, by: 1 }) }, '▼'));

function renderMenu() {
  if (!S.categories.some((c) => c.id === selectedType)) selectedType = S.categories[0]?.id || null;
  const type = S.categories.find((c) => c.id === selectedType);
  // Rebuilding drops keyboard focus; put it back on the same control.
  const focus = $('view-menu').contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;

  $('types').replaceChildren(...S.categories.map((c) => h('button', {
    'aria-current': c.id === selectedType, onclick: () => { selectedType = c.id; renderMenu(); },
  }, c.name, h('span', {}, String(S.items.filter((i) => i.categoryId === c.id).length)))),
  h('button', { className: 'add', onclick: () => editType() }, 'Dodaj vrstu'),
  h('button', { className: 'add import', onclick: openImport }, 'Uvezi cjenik'));

  if (!type) {
    $('items').replaceChildren(h('h1', {}, 'Još nema vrsta'), h('p', { className: 'blank' }, 'Dodajte vrstu, na primjer piva ili tople napitke, pa u nju dodajte artikle.'));
    return;
  }
  const items = S.items.filter((i) => i.categoryId === type.id);
  const index = S.categories.indexOf(type);
  $('items').replaceChildren(
    h('div', { className: 'items-head' },
      h('h1', {}, type.name),
      h('button', { disabled: index === 0, onclick: () => run('move', { list: 'categories', id: type.id, by: -1 }) }, 'Pomakni gore'),
      h('button', { disabled: index === S.categories.length - 1, onclick: () => run('move', { list: 'categories', id: type.id, by: 1 }) }, 'Pomakni dolje'),
      h('button', { onclick: () => editType(type) }, 'Preimenuj'),
      h('button', {
        className: 'danger',
        onclick: () => openForm({
          title: `Izbrisati „${type.name}“?`, button: 'Izbriši', danger: true,
          body: [h('p', {}, items.length ? `Brišu se i svi artikli u njoj (${items.length}).` : 'U njoj nema artikala.')],
          submit: () => call('removeCategory', { id: type.id }),
        }),
      }, 'Izbriši'),
      h('button', { className: 'main', onclick: () => editItem() }, 'Dodaj artikl')),
    ...(items.length ? items.map((item, i) => h('div', { className: `item ${item.available ? '' : 'off'}` },
      arrows('items', item, i, items.length),
      h('div', {}, h('h3', {}, item.name), item.description && h('p', { className: 'muted' }, item.description)),
      h('span', { className: 'price' }, formatMoney(item.price, S.settings.currency)),
      h('label', { className: 'switch' }, h('input', {
        type: 'checkbox', role: 'switch', checked: item.available, 'aria-label': `Dostupno: ${item.name}`,
        onchange: (e) => run('setAvailable', { id: item.id, available: e.target.checked }),
      }), h('i', { 'aria-hidden': 'true' }), item.available ? 'Dostupno' : 'Rasprodano'),
      h('div', { className: 'row' },
        h('button', { 'aria-label': `Uredi: ${item.name}`, onclick: () => editItem(item) }, 'Uredi'),
        h('button', {
          className: 'danger', 'aria-label': `Izbriši: ${item.name}`,
          onclick: () => openForm({
            title: `Izbrisati „${item.name}“?`, button: 'Izbriši', danger: true,
            body: [h('p', {}, 'Ako ga samo večeras nema, radije ga prebacite na „Rasprodano“.')],
            submit: () => call('removeItem', { id: item.id }),
          }),
        }, 'Izbriši')))) : [h('p', { className: 'muted blank' }, 'Ovdje još nema ničega. Artikli koje dodate odmah se pojavljuju na mobitelima gostiju.')]));
  if (focus) $('view-menu').querySelector(`[aria-label="${CSS.escape(focus)}"]`)?.focus();
}

function plural(n, one, few, many) {
  return `${n} ${{ one, few }[new Intl.PluralRules('hr').select(n)] || many}`;
}

// Any register can export a list, but each names its columns differently: guess, show the result, let the person correct it.
function openImport() {
  const source = h('textarea', { rows: 5, placeholder: 'Zalijepite ovdje', spellcheck: false });
  const result = h('div', { className: 'import' });
  const labels = { name: 'Ime', price: 'Cijena', category: 'Vrsta', description: 'Opis' };
  let rows = [];
  let header = false;
  let columns = {};
  let items = [];

  const fallback = h('select', {}, S.categories.map((c) => h('option', { value: c.id, selected: c.id === selectedType }, c.name)));

  function read() {
    rows = parseTable(source.value);
    ({ header, columns } = guessColumns(rows));
    draw();
  }

  function draw() {
    items = [];
    if (!rows.length) { result.replaceChildren(); return; }
    const width = Math.max(...rows.slice(0, 60).map((r) => r.length));
    const title = (i) => (header && rows[0][i]) || `Stupac ${i + 1}: ${rows[header ? 1 : 0]?.[i] || 'prazno'}`;
    const pickers = Object.entries(labels).map(([key, label]) => {
      const select = h('select', { onchange: (e) => { columns[key] = Number(e.target.value); draw(); } },
        h('option', { value: -1 }, 'Nema'), Array.from({ length: width }, (_, i) => h('option', { value: i, selected: columns[key] === i }, title(i).slice(0, 40))));
      return field(label, select);
    });
    const read = toItems(rows, header, columns);
    items = read.items;
    const known = new Set(S.items.map((i) => i.name.toLocaleLowerCase('hr')));
    const existing = items.filter((i) => known.has(i.name.toLocaleLowerCase('hr'))).length;
    result.replaceChildren(
      h('h3', {}, 'Provjerite stupce'), h('div', { className: 'pickers' }, pickers),
      items.length ? h('table', {}, h('tbody', {}, items.slice(0, 5).map((i) => h('tr', {},
        h('td', {}, i.name), h('td', {}, i.category || '–'), h('td', {}, formatMoney(i.price, S.settings.currency)))))) : '',
      h('p', { role: 'status' }, items.length
        ? `Pronađeno: ${plural(items.length, 'artikl', 'artikla', 'artikala')}. Već u cjeniku: ${existing}.${read.skipped ? ` Preskočeno redaka bez imena ili cijene: ${read.skipped}.` : ''}`
        : 'Nema redaka s imenom i cijenom. Odaberite druge stupce.'),
      items.some((i) => !i.category) ? field('Vrsta za artikle bez vrste', fallback) : '');
  }
  source.addEventListener('input', read);

  openForm({
    title: 'Uvezi cjenik', button: 'Uvezi', wide: true,
    body: [
      h('p', { className: 'muted' }, 'Iz programa blagajne izvezite popis artikala kao CSV ili u Excelu označite i kopirajte ćelije. Novi artikli se dodaju, postojećima se mijenja cijena, a ništa se ne briše.'),
      h('div', { className: 'row start' }, h('button', {
        type: 'button', onclick: async () => {
          const text = await run('readPriceList');
          if (typeof text === 'string') { source.value = text; read(); }
        },
      }, 'Odaberi datoteku')),
      field('Ili zalijepite ćelije iz Excela', source), result,
    ],
    submit: async () => {
      if (!items.length) throw new Error('Najprije odaberite datoteku ili zalijepite popis.');
      const done = await call('importItems', { items, fallback: fallback.value });
      toast(`Cjenik je uvezen. Dodano: ${done.added}, promijenjeno: ${done.updated}, bez promjene: ${done.unchanged}.`);
    },
  });
}

// ---------- Daily totals ----------

let summaryDate = null;

async function loadSummary() {
  const data = await run('summary', { date: summaryDate });
  if (!data) return;
  const { dates, day, today } = data;
  const money = (n) => formatMoney(n, S.settings.currency);
  const label = (date) => {
    const [y, m, d] = date.split('-').map(Number);
    const text = new Date(y, m - 1, d).toLocaleDateString('hr-HR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return date === today ? `Danas, ${text}` : text;
  };
  const pick = h('select', { 'aria-label': 'Dan', onchange: (e) => { summaryDate = e.target.value === today ? null : e.target.value; loadSummary(); } },
    dates.map((d) => h('option', { value: d, selected: d === day.date }, label(d))));
  const line = (name, value) => h('div', {}, h('dt', {}, name), h('dd', {}, value));
  $('summary').replaceChildren(
    h('div', { className: 'summary-day' }, field('Dan', pick),
      h('dl', {}, line('Ukupno', money(day.cash + day.card)), line('Gotovina', money(day.cash)), line('Kartica', money(day.card)), line('Narudžbe', String(day.orders))),
      h('p', { className: 'muted' }, 'Računaju se narudžbe označene kao gotove. Dan traje do 6 ujutro. Ovo je pregled za vas i ne zamjenjuje blagajnu.')),
    h('div', { className: 'summary-items' }, h('h1', {}, 'Najprodavanije'),
      day.items.length ? h('table', {},
        h('thead', {}, h('tr', {}, ['Artikl', 'Količina', 'Iznos'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, day.items.map((i) => h('tr', {}, h('td', {}, i.name), h('td', {}, String(i.quantity)), h('td', {}, money(i.total))))))
        : h('p', { className: 'muted blank' }, 'Za ovaj dan još nema gotovih narudžbi.')));
}

// ---------- Settings ----------

async function goOnline() {
  show('settings');
  try {
    await call('goOnline');
    toast('Internetsko naručivanje je uključeno. Sada isprintajte QR kodove.');
  } catch (err) { toast(err.message); }
}

const alertSwitch = (key, label, hint) => h('label', { className: 'switch wide' },
  h('span', {}, h('b', {}, label), h('small', {}, hint)),
  h('input', { type: 'checkbox', role: 'switch', checked: S.settings[key], 'aria-label': label, onchange: (e) => run('updateSettings', { [key]: e.target.checked }) }),
  h('i', { 'aria-hidden': 'true' }));

function renderSettings() {
  const { settings, connection } = S;
  const save = (values, done) => async (e) => {
    e.preventDefault();
    try { update(await call('updateSettings', values())); toast(done); renderSettings(); } catch (err) { toast(err.message); }
  };
  const barName = h('input', { value: settings.barName, maxLength: 40, required: true });
  const currency = h('input', { value: settings.currency, maxLength: 3, required: true });
  const port = h('input', { value: settings.port, type: 'number', min: 1024, max: 65535, required: true });
  const lan = h('select', {}, h('option', { value: '' }, 'Odaberi automatski'),
    connection.addresses.map((a) => h('option', { value: a.address, selected: a.address === settings.lanAddress }, `${a.address} (${a.name})`)));
  const mode = h('select', {},
    h('option', { value: 'online', selected: settings.mode === 'online' }, 'Putem interneta (preporučeno)'),
    h('option', { value: 'wifi', selected: settings.mode === 'wifi' }, 'Samo preko Wi-Fija u baru'));
  const lanField = field('Adresa ovog računala', lan, 'Ako ih je više, odaberite onu koja pripada Wi-Fiju bara.');
  const showLan = () => { lanField.hidden = mode.value !== 'wifi'; };
  mode.addEventListener('change', showLan);
  showLan();

  $('settings').replaceChildren(
    h('div', { id: 'connection' }),
    h('form', { onsubmit: save(() => ({ barName: barName.value, currency: currency.value }), 'Podaci o baru su spremljeni') },
      h('h1', {}, 'Bar'), field('Ime', barName, 'Gosti ga vide na vrhu cjenika i na isprintanim QR kodovima.'),
      field('Valuta', currency, 'Oznaka od tri slova, na primjer EUR'), h('button', { className: 'main' }, 'Spremi podatke o baru')),
    h('div', {}, h('h1', {}, 'Obavijesti o novim narudžbama'),
      alertSwitch('popup', 'Obavijest na zaslonu', 'Ostaje iznad drugih programa dok je ne kliknete. Ne prikazuje se ako već gledate narudžbe.'),
      alertSwitch('flash', 'Bljesak zaslona', 'Cijeli zaslon tri puta polako zasvijetli.'),
      alertSwitch('sound', 'Zvučni signal', 'Provjerite je li zvuk na računalu uključen.'),
      h('button', {
        onclick: () => {
          const { sound, flash, popup } = S.settings;
          if (!sound && !flash && !popup) { toast('Najprije uključite barem jednu obavijest.'); return; }
          if (sound) chime();
          run('testAlert');
        },
      }, 'Isprobaj')),
    h('div', { id: 'colors' }),
    h('div', {}, h('h1', {}, 'Sigurnosna kopija'),
      h('p', { className: 'muted' }, 'Datoteka sadrži katove i stolove s njihovim QR kodovima, cjenik, boje i promet po danima. Spremite je na USB ili u oblak i ne dijelite je s gostima.'),
      h('div', { className: 'row' },
        h('button', { className: 'main', onclick: async () => { if (await run('saveBackup')) toast('Sigurnosna kopija je spremljena.'); } }, 'Spremi kopiju'),
        h('button', {
          onclick: () => openForm({
            title: 'Vratiti iz sigurnosne kopije?', button: 'Odaberi datoteku', danger: true,
            body: [h('p', {}, 'Stolovi, cjenik i promet iz datoteke zamijenit će sadašnje. Narudžbe na čekanju ostaju.')],
            submit: async () => {
              const done = await call('restoreBackup');
              if (!done) return;
              renderSettings();
              toast(`Vraćeno iz kopije. Stolovi: ${done.tables}, artikli: ${done.items}.`);
            },
          }),
        }, 'Vrati iz kopije'))),
    h('form', { onsubmit: save(() => ({ mode: mode.value, lanAddress: lan.value, port: Number(port.value) }), 'Mreža je spremljena') },
      h('h1', {}, 'Napredno'),
      field('Kako se gosti povezuju', mode, 'Preko Wi-Fija mobiteli prvi put prikažu sigurnosno upozorenje. Nakon promjene treba ponovno isprintati QR kodove.'),
      lanField,
      field('Port', port, 'Promijenite ga samo ako aplikacija javi da je zauzet.'), h('button', { className: 'main' }, 'Spremi mrežu')));
  $('colors').replaceChildren(...colorSettings());
  renderConnection();
}

const COLOR_NAMES = {
  background: 'Pozadina', panels: 'Kartice i okviri', accent: 'Glavni gumbi i istaknuto', table: 'Stolovi na tlocrtu',
  waiting: 'Stol s narudžbom na čekanju', late: 'Oznaka za dugo čekanje', flash: 'Bljesak zaslona',
};

function colorSettings() {
  const { colors } = S.settings;
  const save = async (next) => {
    await run('updateSettings', { colors: next });
    $('colors').replaceChildren(...colorSettings());
  };
  return [
    h('h1', {}, 'Boje'),
    h('p', { className: 'muted' }, 'Mijenjaju se samo ova aplikacija i njezine obavijesti. Gosti uvijek vide isti izgled. Boja teksta prilagođava se sama da ostane čitljiva, a boju kata mijenjate u tlocrtu.'),
    h('div', { className: 'colors' }, Object.entries(COLOR_NAMES).map(([key, label]) => h('div', {},
      h('label', {}, h('input', {
        type: 'color', value: colors[key] || DEFAULT_COLORS[key], 'data-color': key,
        // Shown at once while choosing, saved when the picker closes.
        oninput: (e) => applyTheme({ ...S.settings.colors, [key]: e.target.value }),
        onchange: (e) => save({ ...S.settings.colors, [key]: e.target.value }),
      }), label),
      colors[key] && h('button', { className: 'reset', 'aria-label': `Vrati početnu boju: ${label}`, onclick: () => save({ ...S.settings.colors, [key]: '' }) }, 'Vrati')))),
    Object.keys(colors).length > 0 && h('button', { onclick: () => save({}) }, 'Vrati sve početne boje'),
  ].filter(Boolean);
}

const STEPS = {
  start: 'Povezujem se s Tailscaleom…',
  login: 'U pregledniku se otvorila stranica Tailscale. Prijavite se, na primjer Google računom. Zatim se vratite ovamo.',
  publish: 'Uključujem internetsku adresu…',
  approve: 'U pregledniku se otvorila stranica Tailscale. Potvrdite uključivanje Funnela. Aplikacija zatim sama nastavlja.',
};

// Separate from the forms, so it stays current without disturbing what is being typed.
function renderConnection() {
  const root = $('connection');
  if (!root) return;
  const { settings, connection, online, lightDuty } = S;
  const key = JSON.stringify([settings.mode, settings.publicUrl, connection.base, connection.error, online]);
  if (root.childElementCount && root.dataset.key === key) return;
  root.dataset.key = key;
  const draw = (...parts) => root.replaceChildren(...parts.filter(Boolean));
  const address = () => h('p', {}, 'Adresa za goste: ', h('span', { className: 'address' }, connection.base));
  const title = h('h1', {}, 'Internetsko naručivanje');

  if (settings.mode === 'wifi') {
    draw(h('h1', {}, 'Naručivanje preko Wi-Fija'),
      connection.base ? address() : h('p', { className: 'error' }, connection.error || 'Računalo nije spojeno na mrežu.'),
      h('p', { className: 'muted' }, 'Mobiteli moraju biti na istom Wi-Fiju kao ovo računalo. Veza je šifrirana, ali mobiteli prvi put prikažu sigurnosno upozorenje.'));
  } else if (online.step) {
    draw(title, h('p', { role: 'status' }, STEPS[online.step]),
      h('button', { onclick: () => run('cancelOnline') }, 'Odustani'));
  } else if (settings.publicUrl) {
    const soon = online.expires && online.expires - Date.now() < 21 * 86400_000;
    draw(title, address(),
      online.problem ? h('p', { className: 'error' }, online.problem)
        : h('p', { role: 'status' }, online.reach === 'ok' ? 'Radi. Gosti mogu naručivati s bilo koje mreže.' : 'Provjeravam je li adresa dostupna. Novoj adresi ponekad treba do 10 minuta.'),
      online.expires && h('p', { className: soon ? 'error' : 'muted' },
        `Prijava u Tailscale vrijedi do ${new Date(online.expires).toLocaleDateString('hr-HR')}. Da ne istekne, na stranici Tailscale otvorite Machines i za ovo računalo odaberite „Disable key expiry“.`),
      h('div', { className: 'row' },
        online.problem && h('button', { className: 'main', onclick: goOnline }, 'Popravi'),
        h('button', {
          className: 'danger', onclick: () => openForm({
            title: 'Isključiti internetsko naručivanje?', button: 'Isključi', danger: true,
            body: [h('p', {}, 'QR kodovi prestaju raditi dok ga ponovno ne uključite.')], submit: () => call('goOffline'),
          }),
        }, 'Isključi')));
  } else if (!online.installed) {
    draw(title,
      h('p', {}, 'Potreban je besplatni program Tailscale, koji ovom računalu daje stalnu i sigurnu internetsku adresu. Instalira se samo jednom, a gosti ne trebaju ništa instalirati.'),
      h('ol', {}, h('li', {}, lightDuty ? 'Preuzmite i instalirajte verziju 1.44.3, zadnju za Windows 7. Novije se ne mogu instalirati.' : 'Preuzmite i instalirajte Tailscale.'), h('li', {}, 'Vratite se ovamo. Aplikacija će vas voditi dalje.')),
      h('button', { className: 'main', onclick: () => run('downloadTailscale') }, 'Preuzmi Tailscale'));
  } else {
    draw(title,
      h('p', {}, 'Tailscale je instaliran. Pritisnite gumb i po potrebi potvrdite u pregledniku. To se radi samo jednom.'),
      h('button', { className: 'main', onclick: goOnline }, 'Uključi internetsko naručivanje'));
  }
}

// ---------- Start ----------

let themeKey = '';
function update(next) {
  S = next;
  document.documentElement.toggleAttribute('data-light-duty', S.lightDuty);
  const theme = JSON.stringify(S.settings.colors);
  if (theme !== themeKey) { themeKey = theme; applyTheme(S.settings.colors); }
  if (!tab) show(S.tables.length ? 'orders' : 'floor');
  renderHeader();
  renderOrders();
  renderFloor();
  renderPanel();
  renderMenu();
  renderConnection();
  if (tab === 'summary' && !$('summary').contains(document.activeElement)) loadSummary();
}
bar.onState(update);
bar.onOpenOrders(() => { if (S) show('orders'); });
call('ready').then(update);
