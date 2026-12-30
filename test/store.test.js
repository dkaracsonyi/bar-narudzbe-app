'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Store } = require('../src/main/store');
const { barWithMenu, order } = require('./helpers');

test('data survives a restart', () => {
  const { dir, store, table, beer } = barWithMenu();
  store.placeOrder(table, order(beer));
  const again = new Store(path.join(dir, 'bar.json'));
  assert.deepEqual(again.data, store.data);
});

test('a damaged file falls back to the backup and keeps the damaged copy', () => {
  const { dir, store } = barWithMenu();
  store.updateSettings({ barName: 'Second' });
  fs.writeFileSync(path.join(dir, 'bar.json'), '{"half a fi');
  const again = new Store(path.join(dir, 'bar.json'));
  assert.equal(again.data.items.length, 2);
  assert.ok(fs.readdirSync(dir).some((f) => f.includes('.damaged-')));
});

test('a rejected change leaves nothing behind', () => {
  const { store, table } = barWithMenu();
  store.addTable({ shape: 'long' });
  const before = structuredClone(store.data);
  assert.throws(() => store.updateTable({ id: table.id, w: 200, name: 'stol 2' }), /već postoji/);
  assert.throws(() => store.updateTable({ id: table.id, w: 200, h: 1 }));
  assert.deepEqual(store.data, before);
});

test('tables get unique codes; counters get none', () => {
  const { store, table } = barWithMenu();
  const other = store.addTable({ shape: 'square' });
  assert.equal(table.token.length, 22);
  assert.notEqual(table.token, other.token);
  assert.equal(store.addTable({ shape: 'fixture' }).token, null);
  assert.equal(store.tableByToken(null), null);
});

test('renaming a table renames its waiting orders', () => {
  const { store, table, beer } = barWithMenu();
  store.placeOrder(table, order(beer));
  store.updateTable({ id: table.id, name: 'Terrace 1' });
  assert.equal(store.openOrders()[0].tableName, 'Terrace 1');
});

test('totals come from the menu, and invisible characters are stripped from names', () => {
  const { store, table, beer } = barWithMenu();
  const { order: made } = store.placeOrder(table, order(beer, { name: ' An\u202Ena\u0000 ' }));
  assert.equal(made.total, 900);
  assert.equal(made.customer, 'An na');
});

test('the same request is recorded once, and a different one with its id is refused', () => {
  const { store, table, beer } = barWithMenu();
  const input = order(beer);
  store.placeOrder(table, input);
  assert.equal(store.placeOrder(table, input).repeated, true);
  assert.throws(() => store.placeOrder(table, { ...input, name: 'Bela' }), { code: 'already_sent' });
  assert.equal(store.openOrders().length, 1);
});

test('bad orders are refused', () => {
  const { store, table, beer } = barWithMenu();
  const line = { id: beer.id, quantity: 1, price: beer.price };
  for (const over of [
    { name: '' }, { name: 'x'.repeat(41) }, { name: 5 }, { payment: 'free' }, { items: [] }, { items: 'x' }, { items: [null] },
    { items: [{ ...line, quantity: 0 }] }, { items: [{ ...line, quantity: -1 }] }, { items: [{ ...line, quantity: 1.5 }] },
    { items: [{ ...line, quantity: 21 }] }, { items: [{ ...line, price: 1 }] }, { items: [{ ...line, id: '__proto__' }] },
    { items: [line, line] }, { requestId: 'short' },
  ]) assert.throws(() => store.placeOrder(table, order(beer, over)), { name: 'Error' }, JSON.stringify(over));
  assert.throws(() => store.placeOrder(table, null));
  assert.equal(store.openOrders().length, 0);
});

test('sold out, paused and flooded tables cannot order', () => {
  const { store, table, beer } = barWithMenu();
  store.setAvailable({ id: beer.id, available: false });
  assert.throws(() => store.placeOrder(table, order(beer)), { code: 'menu_changed' });
  store.setAvailable({ id: beer.id, available: true });
  store.updateSettings({ accepting: false });
  assert.throws(() => store.placeOrder(table, order(beer)), { code: 'closed' });
  store.updateSettings({ accepting: true });
  for (let i = 0; i < 12; i++) store.placeOrder(table, order(beer));
  assert.throws(() => store.placeOrder(table, order(beer)), { code: 'too_many' });
});

test('done orders can be undone and are deleted after a day', () => {
  const { dir, store, table, beer } = barWithMenu();
  const { order: a } = store.placeOrder(table, order(beer));
  store.placeOrder(table, order(beer));
  store.setDone({ id: a.id, done: true });
  assert.equal(store.openOrders().length, 1);
  store.setDone({ id: a.id, done: false });
  assert.equal(store.openOrders().length, 2);
  store.setDone({ id: a.id, done: true });
  const later = new Store(path.join(dir, 'bar.json'), () => Date.now() + 25 * 3600_000);
  assert.equal(later.data.orders.length, 1);
});

test('moving an item only swaps it within its type', () => {
  const { store, beer, stout } = barWithMenu();
  const wine = store.saveItem({ categoryId: store.data.categories[3].id, name: 'Red', price: 1 });
  store.move({ list: 'items', id: stout.id, by: -1 });
  assert.deepEqual(store.data.items.map((i) => i.id), [stout.id, beer.id, wine.id]);
  store.move({ list: 'items', id: beer.id, by: 1 });
  assert.deepEqual(store.data.items.map((i) => i.id), [stout.id, beer.id, wine.id]);
});

test('only a plain https internet address is accepted', () => {
  const { store } = barWithMenu();
  for (const bad of ['http://a.b', 'https://a.b/x', 'https://u:p@a.b', 'javascript:alert(1)', 'bar']) {
    assert.throws(() => store.updateSettings({ publicUrl: bad }), /adresa nije/, bad);
  }
  assert.equal(store.updateSettings({ publicUrl: 'https://Bar.example.com/' }).publicUrl, 'https://bar.example.com');
});

test('the Wi-Fi address is preferred over virtual and unusual ones', () => {
  const { lanAddresses } = require('../src/main/network');
  const v4 = (address, internal = false) => [{ family: 'IPv4', address, internal }];
  const list = lanAddresses({
    lo: v4('127.0.0.1', true), Tailscale: v4('100.80.1.2'), 'vEthernet (WSL)': v4('172.20.0.1'), 'Wi-Fi': v4('192.168.1.20'), Unplugged: v4('169.254.3.4'),
  });
  assert.equal(list[0].address, '192.168.1.20');
  assert.equal(list.length, 3);
});

test('data from the English version is translated, but nothing typed by hand', () => {
  const { dir, store, table, beer } = barWithMenu();
  store.updateTable({ id: table.id, name: 'Table 1' });
  store.placeOrder(table, order(beer));
  const old = structuredClone(store.data);
  old.version = 1;
  old.settings.barName = 'My bar';
  old.categories[2].name = 'Beers';
  old.categories.push({ id: 'x', name: 'Table 5 specials' });
  fs.writeFileSync(path.join(dir, 'bar.json'), JSON.stringify(old));
  const { data } = new Store(path.join(dir, 'bar.json'));
  assert.equal(data.settings.barName, 'Moj bar');
  assert.equal(data.categories[2].name, 'Piva');
  assert.equal(data.categories.at(-1).name, 'Table 5 specials');
  assert.equal(data.tables[0].name, 'Stol 1');
  assert.equal(data.orders[0].tableName, 'Stol 1');
});

test('calls wait in line once per table, even while orders are paused', () => {
  const { store, table } = barWithMenu();
  store.updateSettings({ accepting: false });
  const call = (over) => store.placeCall(table, { requestId: `call-${Math.random()}`.replace('.', '').padEnd(20, '0'), kind: 'help', ...over });
  const { order: first } = call();
  assert.equal(call().repeated, true);
  assert.equal(call({ kind: 'bill', payment: 'card' }).repeated, false);
  assert.throws(() => call({ kind: 'bill' }));
  assert.throws(() => call({ kind: 'order' }));
  store.setDone({ id: first.id, done: true });
  assert.equal(call().repeated, false);
  assert.equal(store.summary().day.orders, 0, 'calls are not sales');
});

test('a phone sees the progress of its own requests only', () => {
  const { store, table, beer } = barWithMenu();
  const other = store.addTable({ shape: 'round' });
  const mine = order(beer, { note: ' bez leda ' });
  const { order: made } = store.placeOrder(table, mine);
  store.placeOrder(table, order(beer));
  assert.equal(made.note, 'bez leda');
  const status = () => store.statusOf(table, [mine.requestId]).map((e) => e.status);
  assert.deepEqual(status(), ['received']);
  store.setComing({ id: made.id, coming: true });
  assert.deepEqual(status(), ['coming']);
  store.setDone({ id: made.id, done: true });
  assert.deepEqual(status(), ['done']);
  assert.deepEqual(store.statusOf(other, [mine.requestId]), []);
  assert.throws(() => store.statusOf(table, 'x'));
});

test('daily totals follow done, undo and cancel, and outlive the orders', () => {
  const { dir, store, table, beer } = barWithMenu();
  const make = (over) => store.placeOrder(table, order(beer, over)).order.id;
  const [a, b, c] = [make(), make({ payment: 'cash' }), make()];
  for (const id of [a, b]) store.setDone({ id, done: true });
  store.setDone({ id: a, done: true });
  store.setDone({ id: c, done: true, cancelled: true });
  const { day } = store.summary();
  assert.deepEqual([day.orders, day.cash, day.card, day.items], [2, 900, 900, [{ name: 'Pale ale', quantity: 4, total: 1800 }]]);
  store.setDone({ id: b, done: false });
  store.setDone({ id: c, done: false });
  assert.equal(store.summary().day.orders, 1);
  const later = new Store(path.join(dir, 'bar.json'), () => Date.now() + 30 * 3600_000);
  assert.equal(later.data.orders.filter((o) => o.id === a).length, 0);
  assert.equal(later.data.days[0].card, 900);
  assert.ok(!JSON.stringify(later.data.days).includes('Anna'));
});

test('orders after midnight belong to the evening before', () => {
  const { dayOf } = require('../src/main/store');
  assert.equal(dayOf(new Date(2026, 11, 31, 23, 0)), '2026-12-31');
  assert.equal(dayOf(new Date(2027, 0, 1, 2, 30)), '2026-12-31');
  assert.equal(dayOf(new Date(2027, 0, 1, 7, 0)), '2027-01-01');
});

test('data from version 2 gets its daily totals', () => {
  const { dir, store, table, beer } = barWithMenu();
  const { order: made } = store.placeOrder(table, order(beer));
  store.setDone({ id: made.id, done: true });
  const old = structuredClone(store.data);
  old.version = 2;
  delete old.days;
  for (const o of old.orders) for (const k of ['kind', 'note', 'comingAt', 'cancelled']) delete o[k];
  fs.writeFileSync(path.join(dir, 'bar.json'), JSON.stringify(old));
  const again = new Store(path.join(dir, 'bar.json'));
  assert.equal(again.summary().day.orders, 1);
  assert.equal(again.data.tables[0].token, table.token);
});

test('import adds new items, updates prices and removes nothing', () => {
  const { store, beers } = barWithMenu();
  const result = store.importItems({ fallback: beers, items: [
    { name: 'pale ALE', price: 480 }, { name: 'Stout', price: 520 }, { name: 'Lager', price: 300 }, { name: 'Mojito', price: 800, category: 'Kokteli' }, { name: 'Spritz', price: 700, category: 'kokteli' }] });
  assert.deepEqual(result, { added: 3, updated: 1, unchanged: 1 });
  assert.equal(store.data.items.find((i) => i.name === 'Pale ale').price, 480);
  assert.equal(store.data.categories.filter((c) => c.name === 'Kokteli').length, 1);
  const before = structuredClone(store.data);
  assert.throws(() => store.importItems({ fallback: beers, items: [{ name: 'A', price: 1 }, { name: 'B', price: -1 }] }));
  assert.deepEqual(store.data, before);
});

test('guests never receive the descriptions', () => {
  const { store, beer } = barWithMenu();
  store.saveItem({ ...beer, description: 'samo za konobara' });
  assert.equal(store.data.items.find((i) => i.id === beer.id).description, 'samo za konobara');
  assert.ok(!JSON.stringify(store.publicMenu()).includes('samo za konobara'));
});

test('the receipt printer settings are checked', () => {
  const { store } = barWithMenu();
  store.updateSettings({ printer: 'POS-58', paper: 58, slipNames: true });
  assert.deepEqual([store.data.settings.printer, store.data.settings.paper, store.data.settings.slipNames], ['POS-58', 58, true]);
  assert.throws(() => store.updateSettings({ paper: 100 }), /papira/);
});

test('a backup restores on another computer with the same QR codes', () => {
  const { store, table, beer } = barWithMenu();
  store.updateSettings({ barName: 'Kod Ive' });
  store.setDone({ id: store.placeOrder(table, order(beer)).order.id, done: true });
  const copy = JSON.parse(JSON.stringify(store.backup()));
  assert.ok(!JSON.stringify(copy).includes('Anna'));
  const fresh = barWithMenu().store;
  assert.deepEqual(fresh.restore(copy), { tables: 1, items: 2 });
  assert.equal(fresh.tableByToken(table.token).name, 'Stol 1');
  assert.equal(fresh.data.settings.barName, 'Kod Ive');
  assert.equal(fresh.summary().day.orders, 1);
  const before = structuredClone(fresh.data);
  for (const spoil of [(c) => { c.app = 'x'; }, (c) => { c.items[0].price = -1; }, (c) => { c.items[0].categoryId = 'x'; }, (c) => { c.tables[0].token = 'x'; },
    (c) => { c.tables.push(c.tables[0]); }, (c) => { c.tables = null; }, (c) => { c.items = [null]; }]) {
    const bad = structuredClone(copy);
    spoil(bad);
    assert.throws(() => fresh.restore(bad), { name: 'Error' });
  }
  assert.deepEqual(fresh.data, before);
});

test('each floor keeps its own tables, and orders follow their table', () => {
  const { store, table, beer } = barWithMenu();
  const [ground, first] = store.data.floors;
  assert.equal(table.floorId, ground.id);
  store.placeOrder(table, order(beer));
  const upstairs = store.addTable({ shape: 'round', floorId: first.id });
  assert.deepEqual([upstairs.x, upstairs.y], [table.x, table.y], 'the same spot is free on another floor');
  store.updateTable({ id: table.id, floorId: first.id });
  assert.equal(store.data.orders[0].floorId, first.id);
  const moved = store.data.tables.find((t) => t.id === table.id);
  assert.notDeepEqual([moved.x, moved.y], [upstairs.x, upstairs.y], 'moved tables do not land on top of others');
  assert.equal(moved.token, table.token, 'the printed code stays valid');
  assert.throws(() => store.removeFloor({ id: first.id }), /nije prazan/);
  assert.throws(() => store.addTable({ shape: 'round', floorId: 'nowhere' }), /više ne postoji/);
  assert.throws(() => store.saveFloor({ name: 'prizemlje' }), /već postoji/);
  store.removeFloor({ id: ground.id });
  assert.throws(() => store.removeFloor({ id: first.id }), /barem jedan/);
});

test('a version 3 plan becomes the ground floor with its codes intact', () => {
  const { dir, store, table, beer } = barWithMenu();
  store.placeOrder(table, order(beer));
  const old = structuredClone(store.data);
  old.version = 3;
  delete old.floors;
  delete old.settings.colors;
  for (const entry of [...old.tables, ...old.orders]) delete entry.floorId;
  fs.writeFileSync(path.join(dir, 'bar.json'), JSON.stringify(old));
  const { data } = new Store(path.join(dir, 'bar.json'));
  assert.deepEqual(data.floors.map((f) => f.name), ['Prizemlje', '1. kat']);
  assert.equal(data.tables[0].token, table.token);
  assert.equal(data.tables[0].floorId, data.floors[0].id);
  assert.equal(data.orders[0].floorId, data.floors[0].id);
  assert.deepEqual(data.settings.colors, {});
});

test('backups carry floors and colours, and older ones still work', () => {
  const { store } = barWithMenu();
  store.updateTable({ id: store.data.tables[0].id, floorId: store.data.floors[1].id });
  store.updateSettings({ colors: { background: '#FFEEDD', accent: '' } });
  assert.deepEqual(store.data.settings.colors, { background: '#ffeedd' });
  assert.throws(() => store.updateSettings({ colors: { accent: 'red; } body {' } }), /boja/);
  const copy = JSON.parse(JSON.stringify(store.backup()));
  const other = barWithMenu().store;
  other.restore(copy);
  assert.deepEqual([other.data.floors, other.data.tables, other.data.settings.colors], [store.data.floors, store.data.tables, { background: '#ffeedd' }]);
  assert.throws(() => other.restore({ ...copy, tables: [{ ...copy.tables[0], floorId: 'x' }] }), /nije ispravna/);
  const { floors, colors, ...older } = copy;
  for (const t of older.tables) delete t.floorId;
  other.restore(older);
  assert.equal(other.data.tables[0].floorId, other.data.floors[0].id);
});
