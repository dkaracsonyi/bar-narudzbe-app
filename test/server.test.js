'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const tls = require('node:tls');
const path = require('node:path');
const { getCertificate } = require('../src/main/cert');
const { createCustomerServer } = require('../src/main/server');
const { vault, tempDir, barWithMenu, order } = require('./helpers');

const open = [];
after(() => Promise.all(open.map((s) => s.close())));

async function start(limits) {
  const bar = barWithMenu();
  const pair = await getCertificate(path.join(bar.dir, 'cert.json'), ['192.168.1.5'], vault);
  const api = createCustomerServer({ store: bar.store, ...pair, limits });
  const port = await api.listen(0, '127.0.0.1');
  open.push(api);
  const ask = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path: url, method, headers, ca: pair.cert, servername: 'localhost', agent: false }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
  const post = (input, headers = {}, token = bar.table.token) => ask(`/api/t/${token}/orders`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: typeof input === 'string' ? input : JSON.stringify(input),
  });
  return { ...bar, pair, port, api, ask, post, menuUrl: `/api/t/${bar.table.token}/menu` };
}

test('a guest reads the menu and orders; the table comes from the QR code', async () => {
  const bar = await start();
  const { json } = await bar.ask(bar.menuUrl);
  assert.equal(json.table, 'Stol 1');
  assert.equal(json.items.length, 2);
  const res = await bar.post(order(bar.beer));
  assert.equal(res.status, 201);
  assert.equal(bar.store.openOrders()[0].tableId, bar.table.id);
});

test('nothing about the waiter side can be reached or leaks', async () => {
  const bar = await start();
  await bar.post(order(bar.beer));
  for (const url of ['/', '/admin', '/admin.html', '/admin/index.html', '/orders', '/api', '/api/orders', '/api/state', '/api/tables', '/assets/admin.js',
    '/assets/../../main/store.js', '/assets/..%2f..%2fmain%2fstore.js', '/t/../../package.json', '/bar.json', '/certificate.json', '//evil', `/api/t/${'A'.repeat(22)}/menu`]) {
    assert.equal((await bar.ask(url)).status, 404, url);
  }
  assert.equal((await bar.ask(`/api/t/${bar.table.token}/orders`)).status, 405);
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS', 'POST']) assert.ok((await bar.ask(bar.menuUrl, { method })).status >= 400, method);
  const { text } = await bar.ask(bar.menuUrl);
  for (const secret of [bar.table.token, 'Anna', 'token', 'port', 'tables']) assert.ok(!text.includes(secret), secret);
});

test('forged, oversized and malformed orders are refused', async () => {
  const bar = await start({ orders: 1000, ordersPerTable: 1000 });
  const good = order(bar.beer);
  assert.equal((await bar.post(good, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await bar.post(good, { origin: 'null' })).status, 403);
  assert.equal((await bar.post(good, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await bar.post(good, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await bar.post('{oops')).status, 400);
  assert.equal((await bar.post('null')).status, 400);
  assert.equal((await bar.post('x'.repeat(20_000))).status, 413);
  assert.equal((await bar.post({ ...good, items: [{ id: bar.beer.id, quantity: 1, price: 1 }] })).json.code, 'menu_changed');
  assert.equal(bar.store.openOrders().length, 0);
  assert.equal((await bar.post(good, { origin: 'https://127.0.0.1:1' })).status, 403);
  assert.equal((await bar.post(good, { origin: `https://127.0.0.1:${bar.port}` })).status, 201);
});

test('order floods are slowed down', async () => {
  const bar = await start({ ordersPerTable: 3 });
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await bar.post(order(bar.beer))).status);
  assert.deepEqual(codes, [201, 201, 201, 429, 429, 429]);
  const small = await start({ requests: 5 });
  let last;
  for (let i = 0; i < 7; i++) last = await small.ask(small.menuUrl);
  assert.equal(last.status, 429);
});

test('replacing a code cuts off the old one', async () => {
  const bar = await start();
  const old = bar.table.token;
  assert.equal((await bar.post(order(bar.beer), {}, old)).status, 201);
  bar.store.renewTableCode({ id: bar.table.id });
  assert.equal((await bar.ask(bar.menuUrl)).json.code, 'bad_code');
  assert.equal((await bar.post(order(bar.beer), {}, old)).status, 404);
  assert.equal((await bar.ask(`/api/t/${bar.store.data.tables[0].token}/menu`)).status, 200);
});

test('menu changes are pushed to open phones', async () => {
  const bar = await start();
  const got = [];
  await new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port: bar.port, path: `/api/t/${bar.table.token}/events`, ca: bar.pair.cert, agent: false }, (res) => {
      res.on('data', (d) => {
        got.push(String(d));
        if (got.length === 1) bar.store.saveItem({ categoryId: bar.beers, name: 'New lager', price: 300 });
        if (got.join('').includes('New lager')) { req.destroy(); resolve(); }
      });
    });
    req.on('error', reject);
  });
});

test('only modern encryption is accepted, and pages carry strict headers', async () => {
  const bar = await start();
  await assert.rejects(new Promise((resolve, reject) => {
    const s = tls.connect({ host: '127.0.0.1', port: bar.port, ca: bar.pair.cert, minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT@SECLEVEL=0' }, resolve);
    s.on('error', reject);
  }));
  const page = await bar.ask(`/t/${bar.table.token}`);
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['access-control-allow-origin'], undefined);
  assert.equal(page.headers['strict-transport-security'], undefined);
  bar.store.updateSettings({ publicUrl: 'https://bar.example.com' });
  assert.ok((await bar.ask('/ping', { headers: { host: 'bar.example.com' } })).headers['strict-transport-security']);
});

test('the certificate is kept until the address changes', async () => {
  const file = path.join(tempDir(), 'c.json');
  const a = await getCertificate(file, ['192.168.1.5'], vault);
  assert.equal((await getCertificate(file, ['192.168.1.5'], vault)).cert, a.cert);
  assert.notEqual((await getCertificate(file, ['192.168.1.6'], vault)).cert, a.cert);
});

test('calls and progress work over the network without revealing other orders', async () => {
  const bar = await start();
  const send = (action, body, headers = {}) => bar.ask(`/api/t/${bar.table.token}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const id = 'c'.repeat(20);
  assert.equal((await send('calls', { requestId: id, kind: 'bill', payment: 'cash' })).status, 201);
  await bar.post(order(bar.beer));
  const { json } = await send('status', { requestIds: [id] });
  assert.deepEqual(json.entries.map((e) => [e.kind, e.status]), [['bill', 'received']]);
  assert.equal((await send('status', { requestIds: Array(21).fill(id) })).status, 400);
  assert.equal((await send('status', null)).status, 400);
  assert.equal((await send('calls', { requestId: id, kind: 'help' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await bar.ask(`/api/t/${bar.table.token}/calls`)).status, 405);
  for (let i = 0; i < 8; i++) await send('calls', { requestId: id, kind: 'help' });
  assert.equal((await send('calls', { requestId: id, kind: 'help' })).status, 429);
});
