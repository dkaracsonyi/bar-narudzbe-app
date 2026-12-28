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
