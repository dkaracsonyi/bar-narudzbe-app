'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { UserError, text, int, oneOf, bool } = require('./validate');

const FLOOR = { width: 1200, height: 760 };
const LIMITS = {
  lines: 30, quantity: 20, openPerTable: 12, openTotal: 300,
  tables: 150, categories: 40, items: 500,
};
const KEEP_DONE_MS = 24 * 60 * 60 * 1000;
const SIZES = { round: [100, 100], square: [100, 100], long: [200, 100], fixture: [320, 60] };

const id = () => crypto.randomUUID();
// 128 random bits: a table's address can only be learned from its QR code.
const newToken = () => crypto.randomBytes(16).toString('base64url');

function defaults() {
  return {
    version: 2,
    nextOrderNumber: 1,
    tables: [],
    categories: ['Topli napitci', 'Gazirana pića', 'Piva', 'Vina', 'Žestoka pića'].map((name) => ({ id: id(), name })),
    items: [],
    orders: [],
    settings: {
      barName: 'Moj bar', currency: 'EUR', accepting: true, sound: true, flash: true, popup: true,
      port: 8443, mode: 'online', lanAddress: '', publicUrl: '', printedBase: '',
    },
  };
}

// Version 1 was in English: rename what it created itself, never what someone typed.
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
        return translate({ ...base, ...data, settings: { ...base.settings, ...data.settings } });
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
    const before = structuredClone(this.data);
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

  addTable({ shape }) {
    oneOf(shape, 'Oblik', Object.keys(SIZES));
    return this.#change('tables', (d) => {
      if (d.tables.length >= LIMITS.tables) throw new UserError('Tlocrt je pun.');
      const [w, h] = SIZES[shape];
      const isTable = shape !== 'fixture';
      let name = 'Šank';
      if (isTable) {
        let n = 1;
        while (d.tables.some((t) => t.name.toLocaleLowerCase() === `stol ${n}`)) n++;
        name = `Stol ${n}`;
      }
      const table = { id: id(), name, shape, ...this.#freeSpot(w, h), w, h, token: isTable ? newToken() : null };
      d.tables.push(table);
      return table;
    });
  }

  #freeSpot(w, h) {
    const gap = 20;
    for (let y = 40; y + h <= FLOOR.height - 20; y += 20) {
      for (let x = 40; x + w <= FLOOR.width - 20; x += 20) {
        const clash = this.data.tables.some((t) =>
          x < t.x + t.w + gap && x + w + gap > t.x && y < t.y + t.h + gap && y + h + gap > t.y);
        if (!clash) return { x, y };
      }
    }
    return { x: 40, y: 40 };
  }

  updateTable({ id: tableId, name, x, y, w, h }) {
    return this.#change('tables', (d) => {
      const table = this.#find('tables', tableId, 'Taj stol');
      if (name !== undefined) {
        const clean = text(name, 'Ime stola', { max: 24 });
        if (table.token) this.#uniqueName('tables', clean, 'Stol', tableId);
        table.name = clean;
        for (const o of d.orders) if (o.tableId === tableId) o.tableName = clean;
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
      items: items.map(({ id: iid, categoryId, name, description, price, available }) =>
        ({ id: iid, categoryId, name, description, price, available })),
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
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([customer, payment, wanted])).digest('hex');
    const earlier = this.data.orders.find((o) => o.requestId === input.requestId && o.tableId === table.id);
    if (earlier) {
      if (earlier.fingerprint === fingerprint) return { order: earlier, repeated: true };
      throw new UserError('Vaša prethodna narudžba već je stigla. Provjerite što je ostalo u ovoj prije nego što ponovno naručite.', 'already_sent');
    }

    if (!this.data.settings.accepting) throw new UserError('Bar trenutačno ne prima narudžbe.', 'closed');
    const open = this.openOrders();
    if (open.length >= LIMITS.openTotal || open.filter((o) => o.tableId === table.id).length >= LIMITS.openPerTable) {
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

    const order = this.#change('orders', (d) => {
      const created = {
        id: id(), number: d.nextOrderNumber++, requestId: input.requestId, fingerprint,
        tableId: table.id, tableName: table.name, customer, payment, items: lines,
        total: lines.reduce((sum, l) => sum + l.price * l.quantity, 0),
        createdAt: this.now(), doneAt: null,
      };
      d.orders.push(created);
      return created;
    });
    return { order, repeated: false };
  }

  setDone({ id: orderId, done }) {
    bool(done, 'Stanje');
    this.#change('orders', () => { this.#find('orders', orderId, 'Ta narudžba').doneAt = done ? this.now() : null; });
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
    if ('port' in patch) clean.port = int(patch.port, 'Vrata (port)', 1024, 65535);
    if ('mode' in patch) clean.mode = oneOf(patch.mode, 'Način povezivanja', ['online', 'wifi']);
    if ('lanAddress' in patch) {
      clean.lanAddress = text(patch.lanAddress, 'Adresa', { max: 15, required: false });
      if (clean.lanAddress && !require('node:net').isIPv4(clean.lanAddress)) throw new UserError('To nije mrežna adresa.');
    }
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

module.exports = { Store, FLOOR, LIMITS };
