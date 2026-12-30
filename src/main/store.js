'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { UserError, text, int, oneOf, bool } = require('./validate');

const FLOOR = { width: 1200, height: 760 };
const LIMITS = {
  lines: 30, quantity: 20, openPerTable: 12, openTotal: 300,
  tables: 150, floors: 8, categories: 60, items: 1000, note: 140,
};
const KEEP_DONE_MS = 24 * 60 * 60 * 1000;
const SIZES = { round: [100, 100], square: [100, 100], long: [200, 100], fixture: [320, 60] };

// Easy to tell apart, and none is close to the amber that marks waiting orders.
const FLOOR_COLORS = ['#4fd1b0', '#b79bff', '#ff9d7a', '#7ab8ff', '#f49ac8', '#b9d86a', '#d8c3a5', '#9fb4c4'];
const COLORS = ['background', 'panels', 'accent', 'table', 'waiting', 'late', 'flash'];

function color(value, label) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new UserError(`Polje „${label}“ nije ispravna boja.`);
  return value.toLowerCase();
}

// Only the colours someone changed are kept; an empty value goes back to the original.
function palette(value) {
  if (!value || typeof value !== 'object') throw new UserError('Boje nisu ispravne.');
  return Object.fromEntries(COLORS.filter((name) => value[name]).map((name) => [name, color(value[name], 'Boja')]));
}

// A bar's day runs past midnight: until six in the morning it still counts as the evening before.
const DAY_STARTS_AT = 6;
const KEEP_DAYS = 400;
function dayOf(time) {
  const d = new Date(time);
  d.setHours(d.getHours() - DAY_STARTS_AT);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const id = () => crypto.randomUUID();
// 128 random bits: a table's address can only be learned from its QR code.
const newToken = () => crypto.randomBytes(16).toString('base64url');

function defaults() {
  return {
    version: 4,
    nextOrderNumber: 1,
    floors: ['Prizemlje', '1. kat'].map((name, i) => ({ id: id(), name, color: FLOOR_COLORS[i] })),
    tables: [],
    categories: ['Topli napitci', 'Gazirana pića', 'Piva', 'Vina', 'Žestoka pića'].map((name) => ({ id: id(), name })),
    items: [],
    orders: [],
    days: [], // totals only, never names of guests
    settings: {
      barName: 'Moj bar', currency: 'EUR', accepting: true, sound: true, flash: true, popup: true,
      port: 8443, mode: 'online', lanAddress: '', publicUrl: '', printedBase: '', colors: {}, printer: '', paper: 80, slipNames: false,
    },
  };
}

// Version 1 was in English: rename what it created itself, never what someone typed.
function upgrade(data) {
  const next = totals(translate(data));
  if (next.version >= 4) return next;
  // Version 3 had a single floor plan: everything on it starts out on the ground floor.
  for (const t of next.tables) t.floorId = next.floors[0].id;
  for (const o of next.orders) o.floorId = next.floors[0].id;
  return { ...next, version: 4 };
}

function totals(next) {
  if (next.version >= 3) return next;
  // Version 2 had no daily totals: start them from the finished orders that are still here.
  for (const o of next.orders) {
    Object.assign(o, { kind: 'order', note: '', comingAt: null, cancelled: false });
    if (o.doneAt) count(next.days, o, 1);
  }
  return { ...next, version: 3 };
}

// Adds a finished order to its day, or takes it out again (sign -1).
function count(days, order, sign) {
  if (order.kind !== 'order' || order.cancelled) return;
  const date = dayOf(order.createdAt);
  let day = days.find((d) => d.date === date);
  if (!day) {
    if (sign < 0) return;
    day = { date, orders: 0, cash: 0, card: 0, items: [] };
    days.push(day);
    days.sort((a, b) => (a.date < b.date ? -1 : 1));
    days.splice(0, Math.max(0, days.length - KEEP_DAYS));
  }
  day.orders += sign;
  day[order.payment] += sign * order.total;
  for (const line of order.items) {
    let item = day.items.find((i) => i.name === line.name);
    if (!item) { item = { name: line.name, quantity: 0, total: 0 }; day.items.push(item); }
    item.quantity += sign * line.quantity;
    item.total += sign * line.quantity * line.price;
  }
  day.items = day.items.filter((i) => i.quantity > 0);
  if (day.orders <= 0) days.splice(days.indexOf(day), 1);
}

function translate(data) {
  if (data.version >= 2) return data;
  const types = { 'Hot drinks': 'Topli napitci', Sodas: 'Gazirana pića', Beers: 'Piva', Wine: 'Vina', Liquors: 'Žestoka pića' };
  const table = (name) => (name === 'Counter' ? 'Šank' : name.replace(/^Table (\d+)$/, 'Stol $1'));
  for (const c of data.categories) if (Object.hasOwn(types, c.name)) c.name = types[c.name];
  for (const t of data.tables) t.name = table(t.name);
  for (const o of data.orders) o.tableName = table(o.tableName);
  if (data.settings.barName === 'My bar') data.settings.barName = 'Moj bar';
  return { ...data, version: 2 };
}

class Store extends EventEmitter {
  constructor(file, now = Date.now) {
    super();
    this.file = file;
    this.now = now;
    this.data = this.#load();
    this.purge();
  }

  #load() {
    let damaged = false;
    for (const file of [this.file, `${this.file}.bak`]) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        const base = defaults();
        if (!Array.isArray(data.tables) || !Array.isArray(data.orders)) throw new Error('bad shape');
        return upgrade({ ...base, ...data, settings: { ...base.settings, ...data.settings } });
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        damaged = true;
        try { fs.copyFileSync(file, `${file}.damaged-${this.now()}`); } catch { /* keep going */ }
      }
    }
    this.startedFresh = damaged;
    return defaults();
  }

  // Write to a temporary file and swap it in, so a power cut never leaves half a file.
  #save() {
    const tmp = `${this.file}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(this.data));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try { fs.copyFileSync(this.file, `${this.file}.bak`); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    fs.renameSync(tmp, this.file);
  }

  // Changes apply only if they validate AND reach the disk.
  #change(kind, fn) {
    const before = JSON.parse(JSON.stringify(this.data)); // structuredClone is missing on Windows 7
    let result;
    try {
      result = fn(this.data);
      this.#save();
    } catch (err) {
      this.data = before;
      throw err;
    }
    this.emit('change', kind, result);
    return result;
  }

  #find(list, wanted, label) {
    const found = this.data[list].find((entry) => entry.id === wanted);
    if (!found) throw new UserError(`${label} više ne postoji.`, 'not_found');
    return found;
  }

  #uniqueName(list, name, label, exceptId) {
    const same = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
    if (this.data[list].some((e) => e.id !== exceptId && same(e.name, name))) {
      throw new UserError(`${label} „${name}“ već postoji.`);
    }
  }

  // ---------- Tables ----------

  tableByToken(token) {
    if (typeof token !== 'string' || token.length !== 22) return null;
    return this.data.tables.find((t) => t.token === token) || null;
  }

  saveFloor({ id: floorId, name, color: picked }) {
    const clean = text(name, 'Ime kata', { max: 24 });
    if (picked !== undefined) color(picked, 'Boja');
    return this.#change('tables', (d) => {
      this.#uniqueName('floors', clean, 'Kat', floorId);
      if (floorId) return Object.assign(this.#find('floors', floorId, 'Taj kat'), { name: clean }, picked && { color: picked.toLowerCase() });
      if (d.floors.length >= LIMITS.floors) throw new UserError(`Može biti najviše ${LIMITS.floors} katova.`);
      const unused = FLOOR_COLORS.find((c) => !d.floors.some((f) => f.color === c)) || FLOOR_COLORS[0];
      const floor = { id: id(), name: clean, color: picked?.toLowerCase() || unused };
      d.floors.push(floor);
      return floor;
    });
  }

  removeFloor({ id: floorId }) {
    this.#change('tables', (d) => {
      const floor = this.#find('floors', floorId, 'Taj kat');
      if (d.floors.length === 1) throw new UserError('Mora ostati barem jedan kat.');
      // Deleting tables would silently kill their printed codes, so that stays a separate step.
      if (d.tables.some((t) => t.floorId === floorId)) throw new UserError(`„${floor.name}“ nije prazan. Najprije premjestite ili izbrišite sve što je na njemu.`);
      d.floors = d.floors.filter((f) => f.id !== floorId);
    });
  }

  addTable({ shape, floorId = this.data.floors[0].id }) {
    oneOf(shape, 'Oblik', Object.keys(SIZES));
    return this.#change('tables', (d) => {
      this.#find('floors', floorId, 'Taj kat');
      if (d.tables.length >= LIMITS.tables) throw new UserError('Tlocrt je pun.');
      const [w, h] = SIZES[shape];
      const isTable = shape !== 'fixture';
      let name = 'Šank';
      if (isTable) {
        let n = 1;
        while (d.tables.some((t) => t.name.toLocaleLowerCase() === `stol ${n}`)) n++;
        name = `Stol ${n}`;
      }
      const table = { id: id(), name, shape, floorId, ...this.#freeSpot(floorId, w, h), w, h, token: isTable ? newToken() : null };
      d.tables.push(table);
      return table;
    });
  }

  #freeSpot(floorId, w, h) {
    const others = this.data.tables.filter((t) => t.floorId === floorId);
    const gap = 20;
    for (let y = 40; y + h <= FLOOR.height - 20; y += 20) {
      for (let x = 40; x + w <= FLOOR.width - 20; x += 20) {
        const clash = others.some((t) =>
          x < t.x + t.w + gap && x + w + gap > t.x && y < t.y + t.h + gap && y + h + gap > t.y);
        if (!clash) return { x, y };
      }
    }
    return { x: 40, y: 40 };
  }

  updateTable({ id: tableId, name, floorId, x, y, w, h }) {
    return this.#change('tables', (d) => {
      const table = this.#find('tables', tableId, 'Taj stol');
      if (name !== undefined) {
        const clean = text(name, 'Ime stola', { max: 24 });
        if (table.token) this.#uniqueName('tables', clean, 'Stol', tableId);
        table.name = clean;
        for (const o of d.orders) if (o.tableId === tableId) o.tableName = clean;
      }
      if (floorId !== undefined && floorId !== table.floorId) {
        this.#find('floors', floorId, 'Taj kat');
        Object.assign(table, this.#freeSpot(floorId, table.w, table.h), { floorId });
        for (const o of d.orders) if (o.tableId === tableId) o.floorId = floorId;
      }
      if (w !== undefined) table.w = int(w, 'Širina', 60, FLOOR.width);
      if (h !== undefined) table.h = int(h, 'Visina', 40, FLOOR.height);
      if (x !== undefined) table.x = int(x, 'Položaj', 0, FLOOR.width);
      if (y !== undefined) table.y = int(y, 'Položaj', 0, FLOOR.height);
      table.x = Math.min(table.x, FLOOR.width - table.w);
      table.y = Math.min(table.y, FLOOR.height - table.h);
      return table;
    });
  }

  renewTableCode({ id: tableId }) {
    return this.#change('tables', () => {
      const table = this.#find('tables', tableId, 'Taj stol');
      if (!table.token) throw new UserError('To nije stol.');
      table.token = newToken();
      return table;
    });
  }

  removeTable({ id: tableId }) {
    this.#change('tables', (d) => {
      this.#find('tables', tableId, 'Taj stol');
      d.tables = d.tables.filter((t) => t.id !== tableId);
    });
  }

  // ---------- Menu ----------

  publicMenu() {
    const { settings, categories, items } = this.data;
    return {
      barName: settings.barName, currency: settings.currency, accepting: settings.accepting,
      categories: categories.map(({ id: cid, name }) => ({ id: cid, name })),
      items: items.map(({ id: iid, categoryId, name, price, available }) =>
        ({ id: iid, categoryId, name, price, available })), // descriptions are for the waiter only
    };
  }

  saveCategory({ id: catId, name }) {
    const clean = text(name, 'Ime vrste', { max: 30 });
    return this.#change('menu', (d) => {
      this.#uniqueName('categories', clean, 'Vrsta', catId);
      if (catId) {
        const cat = this.#find('categories', catId, 'Ta vrsta');
        cat.name = clean;
        return cat;
      }
      if (d.categories.length >= LIMITS.categories) throw new UserError('Previše je vrsta.');
      const cat = { id: id(), name: clean };
      d.categories.push(cat);
      return cat;
    });
  }

  removeCategory({ id: catId }) {
    this.#change('menu', (d) => {
      this.#find('categories', catId, 'Ta vrsta');
      d.categories = d.categories.filter((c) => c.id !== catId);
      d.items = d.items.filter((i) => i.categoryId !== catId);
    });
  }

  saveItem({ id: itemId, categoryId, name, description, price }) {
    const fields = {
      name: text(name, 'Ime artikla', { max: 60 }),
      description: text(description ?? '', 'Opis', { max: 160, required: false }),
      price: int(price, 'Cijena', 0, 100_000_000),
      categoryId,
    };
    return this.#change('menu', (d) => {
      this.#find('categories', categoryId, 'Ta vrsta');
      if (itemId) return Object.assign(this.#find('items', itemId, 'Taj artikl'), fields);
      if (d.items.length >= LIMITS.items) throw new UserError('Cjenik je pun.');
      const item = { id: id(), ...fields, available: true };
      d.items.push(item);
      return item;
    });
  }

  setAvailable({ id: itemId, available }) {
    bool(available, 'Dostupnost');
    this.#change('menu', () => { this.#find('items', itemId, 'Taj artikl').available = available; });
  }

  removeItem({ id: itemId }) {
    this.#change('menu', (d) => {
      this.#find('items', itemId, 'Taj artikl');
      d.items = d.items.filter((i) => i.id !== itemId);
    });
  }

  // Swap with the neighbour above (-1) or below (+1); items move within their own type.
  move({ list, id: entryId, by }) {
    oneOf(list, 'Popis', ['categories', 'items']);
    oneOf(by, 'Smjer', [-1, 1]);
    this.#change('menu', (d) => {
      const entry = this.#find(list, entryId, 'Taj unos');
      const peers = d[list].filter((e) => list === 'categories' || e.categoryId === entry.categoryId);
      const other = peers[peers.indexOf(entry) + by];
      if (!other) return;
      const a = d[list].indexOf(entry);
      const b = d[list].indexOf(other);
      [d[list][a], d[list][b]] = [other, entry];
    });
  }

  // ---------- Orders ----------

  openOrders() {
    return this.data.orders.filter((o) => !o.doneAt);
  }

  placeOrder(table, input) {
    if (!input || typeof input !== 'object') throw new UserError('Narudžba nije ispravna.');
    const customer = text(input.name, 'Vaše ime', { max: 40 });
    const payment = oneOf(input.payment, 'Plaćanje', ['cash', 'card']);
    const note = text(input.note ?? '', 'Napomena', { max: LIMITS.note, required: false });
    if (typeof input.requestId !== 'string' || !/^[\w-]{16,64}$/.test(input.requestId)) {
      throw new UserError('Narudžba nije ispravna.');
    }
    if (!Array.isArray(input.items) || !input.items.length) throw new UserError('Narudžba je prazna.');
    if (input.items.length > LIMITS.lines) throw new UserError(`Narudžba može imati najviše ${LIMITS.lines} različitih artikala.`);

    const wanted = input.items.map((line) => {
      if (!line || typeof line !== 'object' || typeof line.id !== 'string') throw new UserError('Narudžba nije ispravna.');
      return { id: line.id, quantity: int(line.quantity, 'Količina', 1, LIMITS.quantity), price: line.price };
    });
    if (new Set(wanted.map((l) => l.id)).size !== wanted.length) throw new UserError('Narudžba nije ispravna.');

    // A phone that lost its connection may send the same order again: record it once.
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([customer, payment, wanted, note])).digest('hex');
    const earlier = this.data.orders.find((o) => o.requestId === input.requestId && o.tableId === table.id);
    if (earlier) {
      if (earlier.fingerprint === fingerprint) return { order: earlier, repeated: true };
      throw new UserError('Vaša prethodna narudžba već je stigla. Provjerite što je ostalo u ovoj prije nego što ponovno naručite.', 'already_sent');
    }

    if (!this.data.settings.accepting) throw new UserError('Bar trenutačno ne prima narudžbe.', 'closed');
    const open = this.openOrders();
    if (open.length >= LIMITS.openTotal || open.filter((o) => o.kind === 'order' && o.tableId === table.id).length >= LIMITS.openPerTable) {
      throw new UserError('Ovaj stol već ima mnogo narudžbi na čekanju. Pričekajte konobara.', 'too_many');
    }

    // Names and prices always come from the menu here, never from the phone.
    const lines = wanted.map((line) => {
      const item = this.data.items.find((i) => i.id === line.id);
      if (!item || !item.available || item.price !== line.price) {
        throw new UserError('Cjenik se promijenio dok ste naručivali. Ponovno provjerite narudžbu.', 'menu_changed');
      }
      return { name: item.name, quantity: line.quantity, price: item.price };
    });

    const order = this.#change('placed', (d) => {
      const created = {
        id: id(), kind: 'order', note, comingAt: null, cancelled: false, number: d.nextOrderNumber++, requestId: input.requestId, fingerprint,
        tableId: table.id, tableName: table.name, floorId: table.floorId, customer, payment, items: lines,
        total: lines.reduce((sum, l) => sum + l.price * l.quantity, 0),
        createdAt: this.now(), doneAt: null,
      };
      d.orders.push(created);
      return created;
    });
    return { order, repeated: false };
  }

  // A guest asks for the waiter ('help') or the bill ('bill'). It waits in line with the orders.
  placeCall(table, input) {
    if (!input || typeof input !== 'object') throw new UserError('Zahtjev nije ispravan.');
    const kind = oneOf(input.kind, 'Zahtjev', ['help', 'bill']);
    const payment = kind === 'bill' ? oneOf(input.payment, 'Plaćanje', ['cash', 'card']) : null;
    if (typeof input.requestId !== 'string' || !/^[\w-]{16,64}$/.test(input.requestId)) throw new UserError('Zahtjev nije ispravan.');
    const same = this.data.orders.find((o) => o.tableId === table.id && (o.requestId === input.requestId || (o.kind === kind && !o.doneAt)));
    if (same) return { order: same, repeated: true };
    if (this.openOrders().length >= LIMITS.openTotal) throw new UserError('Previše je zahtjeva na čekanju. Pozovite konobara osobno.', 'too_many');
    const order = this.#change('placed', (d) => {
      const created = {
        id: id(), kind, note: '', comingAt: null, cancelled: false, number: d.nextOrderNumber++, requestId: input.requestId, fingerprint: '',
        tableId: table.id, tableName: table.name, floorId: table.floorId, customer: '', payment, items: [], total: 0, createdAt: this.now(), doneAt: null,
      };
      d.orders.push(created);
      return created;
    });
    return { order, repeated: false };
  }

  // What a phone may know: only the requests whose secret ids it made itself, at its own table.
  statusOf(table, requestIds) {
    if (!Array.isArray(requestIds) || requestIds.length > 20) throw new UserError('Zahtjev nije ispravan.');
    const recent = this.now() - 15 * 60_000;
    return this.data.orders
      .filter((o) => o.tableId === table.id && requestIds.includes(o.requestId) && (!o.doneAt || o.doneAt > recent))
      .map((o) => ({
        requestId: o.requestId, kind: o.kind, payment: o.payment,
        status: o.cancelled ? 'cancelled' : o.doneAt ? 'done' : o.comingAt ? 'coming' : 'received',
        items: o.items.map(({ name, quantity }) => ({ name, quantity })),
      }));
  }

  setComing({ id: orderId, coming }) {
    bool(coming, 'Stanje');
    return this.#change('orders', () => {
      const order = this.#find('orders', orderId, 'Ta narudžba');
      order.comingAt = coming ? this.now() : null;
      return order;
    });
  }

  // Cancelled orders leave the list too, but don't count in the day's totals.
  setDone({ id: orderId, done, cancelled = false }) {
    bool(done, 'Stanje');
    bool(cancelled, 'Stanje');
    return this.#change('orders', (d) => {
      const order = this.#find('orders', orderId, 'Ta narudžba');
      if (Boolean(order.doneAt) === done) return order;
      if (!done) count(d.days, order, -1);
      order.doneAt = done ? this.now() : null;
      order.cancelled = done && cancelled;
      if (done) count(d.days, order, 1);
      return order;
    });
  }

  // ---------- Daily totals ----------

  summary({ date } = {}) {
    const today = dayOf(this.now());
    const dates = [...new Set([...this.data.days.map((d) => d.date), today])].sort().reverse();
    const wanted = dates.includes(date) ? date : today;
    const day = this.data.days.find((d) => d.date === wanted) || { date: wanted, orders: 0, cash: 0, card: 0, items: [] };
    return { today, dates, day: { ...day, items: [...day.items].sort((a, b) => b.quantity - a.quantity || b.total - a.total) } };
  }

  // ---------- Import and backup ----------

  // Adds new items and updates the price of those already on the menu. Nothing is removed.
  importItems({ items, fallback }) {
    if (!Array.isArray(items) || !items.length) throw new UserError('Nema artikala za uvoz.');
    if (items.length > LIMITS.items) throw new UserError(`Odjednom se može uvesti najviše ${LIMITS.items} artikala.`);
    const clean = items.map((i) => ({
      name: text(i?.name, 'Ime artikla', { max: 60 }), price: int(i.price, 'Cijena', 0, 100_000_000),
      category: text(i.category ?? '', 'Ime vrste', { max: 30, required: false }),
      description: text(i.description ?? '', 'Opis', { max: 160, required: false }),
    }));
    const key = (s) => s.toLocaleLowerCase('hr');
    return this.#change('menu', (d) => {
      const result = { added: 0, updated: 0, unchanged: 0 };
      const types = new Map(d.categories.map((c) => [key(c.name), c]));
      const known = new Map(d.items.map((i) => [key(i.name), i]));
      for (const row of clean) {
        const existing = known.get(key(row.name));
        if (existing) {
          const description = row.description || existing.description;
          if (existing.price === row.price && existing.description === description) result.unchanged++;
          else { Object.assign(existing, { price: row.price, description }); result.updated++; }
          continue;
        }
        let type = row.category ? types.get(key(row.category)) : this.#find('categories', fallback, 'Ta vrsta');
        if (!type) {
          if (d.categories.length >= LIMITS.categories) throw new UserError('U popisu je previše vrsta. Provjerite jeste li odabrali pravi stupac.');
          type = { id: id(), name: row.category };
          d.categories.push(type);
          types.set(key(row.category), type);
        }
        if (d.items.length >= LIMITS.items) throw new UserError(`Cjenik može imati najviše ${LIMITS.items} artikala.`);
        const item = { id: id(), name: row.name, description: row.description, price: row.price, categoryId: type.id, available: true };
        d.items.push(item);
        known.set(key(row.name), item);
        result.added++;
      }
      return result;
    });
  }

  backup() {
    const { tables, categories, items, days, floors, settings: { barName, currency, colors } } = this.data;
    return { app: 'bar-narudzbe', format: 1, savedAt: new Date(this.now()).toISOString(), barName, currency, colors, floors, tables, categories, items, days };
  }

  // Everything in the file is checked before anything here is replaced. Waiting orders stay.
  restore(file) {
    const bad = () => new UserError('Ova datoteka nije ispravna sigurnosna kopija.');
    if (!file || file.app !== 'bar-narudzbe' || file.format !== 1) throw bad();
    const list = (value, max) => { if (!Array.isArray(value) || value.length > max) throw bad(); return value; };
    const key = (value) => { if (typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value)) throw bad(); return value; };
    const unique = (values) => { if (new Set(values).size !== values.length) throw bad(); };
    const amount = (value) => int(value, 'Iznos', 0, Number.MAX_SAFE_INTEGER);

    const categories = list(file.categories, LIMITS.categories).map((c) => ({ id: key(c?.id), name: text(c.name, 'Ime vrste', { max: 30 }) }));
    const types = new Set(categories.map((c) => c.id));
    const items = list(file.items, LIMITS.items).map((i) => {
      if (!types.has(i?.categoryId)) throw bad();
      return {
        id: key(i.id), categoryId: i.categoryId, name: text(i.name, 'Ime artikla', { max: 60 }), available: bool(i.available, 'Dostupnost'),
        description: text(i.description ?? '', 'Opis', { max: 160, required: false }), price: int(i.price, 'Cijena', 0, 100_000_000),
      };
    });
    // Copies made before there were floors hold one plan: the ground floor.
    const floors = file.floors === undefined ? defaults().floors
      : list(file.floors, LIMITS.floors).map((f) => ({ id: key(f?.id), name: text(f.name, 'Ime kata', { max: 24 }), color: color(f.color, 'Boja') }));
    if (!floors.length) throw bad();
    const colors = file.colors === undefined ? this.data.settings.colors : palette(file.colors);
    const tables = list(file.tables, LIMITS.tables).map((t) => {
      const shape = oneOf(t?.shape, 'Oblik', Object.keys(SIZES));
      const floorId = file.floors === undefined ? floors[0].id : t.floorId;
      if (!floors.some((f) => f.id === floorId)) throw bad();
      if (shape === 'fixture' ? t.token !== null : !/^[\w-]{22}$/.test(t.token)) throw bad();
      return {
        id: key(t.id), name: text(t.name, 'Ime stola', { max: 24 }), shape, floorId, token: t.token,
        x: int(t.x, 'Položaj', 0, FLOOR.width), y: int(t.y, 'Položaj', 0, FLOOR.height),
        w: int(t.w, 'Širina', 60, FLOOR.width), h: int(t.h, 'Visina', 40, FLOOR.height),
      };
    });
    const days = list(file.days ?? [], KEEP_DAYS).map((d) => {
      if (!/^\d{4}-\d\d-\d\d$/.test(d?.date)) throw bad();
      return {
        date: d.date, orders: amount(d.orders), cash: amount(d.cash), card: amount(d.card),
        items: list(d.items, 5000).map((i) => ({ name: text(i?.name, 'Ime artikla', { max: 60 }), quantity: amount(i.quantity), total: amount(i.total) })),
      };
    });
    for (const l of [categories, items, tables, floors]) unique(l.map((e) => e.id));
    unique(tables.filter((t) => t.token).map((t) => t.token));
    unique(days.map((d) => d.date));
    const barName = text(file.barName, 'Ime bara', { max: 40 });
    if (!/^[A-Z]{3}$/.test(file.currency)) throw bad();

    try { fs.copyFileSync(this.file, `${this.file}.before-restore`); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    this.#change('tables', (d) => {
      Object.assign(d, { categories, items, floors, tables, days: days.sort((a, b) => (a.date < b.date ? -1 : 1)) });
      Object.assign(d.settings, { barName, currency: file.currency, colors });
      // Waiting orders follow their table to the floor it is on now.
      for (const o of d.orders) o.floorId = tables.find((t) => t.id === o.tableId)?.floorId ?? o.floorId;
    });
    return { tables: tables.filter((t) => t.token).length, items: items.length };
  }

  // Guests' names are not kept longer than needed.
  purge() {
    const cutoff = this.now() - KEEP_DONE_MS;
    const keep = this.data.orders.filter((o) => !o.doneAt || o.doneAt > cutoff);
    if (keep.length !== this.data.orders.length) this.#change('orders', (d) => { d.orders = keep; });
  }

  // ---------- Settings ----------

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') throw new UserError('Postavke nisu ispravne.');
    const clean = {};
    if ('barName' in patch) clean.barName = text(patch.barName, 'Ime bara', { max: 40 });
    if ('currency' in patch) {
      clean.currency = text(patch.currency, 'Valuta', { max: 3 }).toUpperCase();
      if (!/^[A-Z]{3}$/.test(clean.currency)) throw new UserError('Valuta je oznaka od tri slova, na primjer EUR.');
    }
    if ('accepting' in patch) clean.accepting = bool(patch.accepting, 'Narudžbe');
    if ('sound' in patch) clean.sound = bool(patch.sound, 'Zvuk');
    if ('flash' in patch) clean.flash = bool(patch.flash, 'Bljesak');
    if ('popup' in patch) clean.popup = bool(patch.popup, 'Obavijest');
    if ('colors' in patch) clean.colors = palette(patch.colors);
    if ('port' in patch) clean.port = int(patch.port, 'Vrata (port)', 1024, 65535);
    if ('mode' in patch) clean.mode = oneOf(patch.mode, 'Način povezivanja', ['online', 'wifi']);
    if ('lanAddress' in patch) {
      clean.lanAddress = text(patch.lanAddress, 'Adresa', { max: 15, required: false });
      if (clean.lanAddress && !require('node:net').isIPv4(clean.lanAddress)) throw new UserError('To nije mrežna adresa.');
    }
    if ('printer' in patch) clean.printer = text(patch.printer, 'Printer', { max: 260, required: false });
    if ('paper' in patch) clean.paper = oneOf(patch.paper, 'Širina papira', [80, 58]);
    if ('slipNames' in patch) clean.slipNames = bool(patch.slipNames, 'Ime stola');
    if ('printedBase' in patch) clean.printedBase = text(patch.printedBase, 'Adresa', { max: 300, required: false });
    if ('publicUrl' in patch) {
      clean.publicUrl = text(patch.publicUrl, 'Internetska adresa', { max: 250, required: false });
      if (clean.publicUrl) {
        let url;
        try { url = new URL(clean.publicUrl); } catch { /* reported below */ }
        if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
          throw new UserError('Internetska adresa nije ispravna.');
        }
        clean.publicUrl = url.origin;
      }
    }
    this.#change('settings', (d) => { Object.assign(d.settings, clean); });
    return clean;
  }
}

module.exports = { Store, FLOOR, LIMITS, dayOf };
