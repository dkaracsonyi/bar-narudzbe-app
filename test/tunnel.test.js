'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Tunnel, reaches } = require('../src/main/tunnel');
const { getCertificate } = require('../src/main/cert');
const { createCustomerServer } = require('../src/main/server');
const { vault, tempDir, barWithMenu, fakeTailscale } = require('./helpers');

function setup(state) {
  const fake = fakeTailscale(tempDir(), state);
  const opened = [];
  return { fake, opened, tunnel: new Tunnel({ locate: () => process.execPath, before: [fake.script], openUrl: (u) => opened.push(u), retryMs: 10 }) };
}

test('signs in, asks for approval once and returns the address', async () => {
  const { fake, opened, tunnel } = setup({ state: 'NeedsLogin' });
  const steps = [];
  const { url } = await tunnel.turnOn(8443, { onStep: (s) => steps.push(s) });
  assert.equal(url, 'https://bar-pc.tail1.ts.net');
  assert.deepEqual(opened, ['https://login.tailscale.com/a/abc123', 'https://login.tailscale.com/f/funnel?node=xyz']);
  assert.ok(steps.includes('login') && steps.includes('approve'));
  assert.equal(await tunnel.isPublished('bar-pc.tail1.ts.net', 8443), true);
  assert.equal(await tunnel.isPublished('bar-pc.tail1.ts.net', 9000), false);
  await tunnel.turnOff();
  assert.equal(fake.read().target, undefined);
});

test('when everything is already on, nothing is asked', async () => {
  const { fake, opened, tunnel } = setup({ state: 'Running', target: 'https+insecure://127.0.0.1:8443' });
  await tunnel.turnOn(8443);
  assert.deepEqual(opened, []);
  assert.ok(!fake.read().calls.some((c) => c.startsWith('up') || c.includes('--bg')));
});

test('the last Tailscale for Windows 7 is driven with its own commands, and waits for approval', async () => {
  const { fake, opened, tunnel } = setup({ state: 'Running', version: '1.44.3-tcdea4432e', refusals: 5 });
  const steps = [];
  const { url } = await tunnel.turnOn(8443, { onStep: (s) => steps.push(s) });
  assert.equal(url, 'https://bar-pc.tail1.ts.net');
  assert.deepEqual(opened, ['https://login.tailscale.com/f/funnel?node=nXYZ']);
  assert.equal(steps.at(-1), 'approve');
  assert.equal(fake.read().target, 'https+insecure://127.0.0.1:8443');
  await tunnel.turnOff();
  assert.equal(fake.read().target, undefined);
});

test('refusals, a missing program and cancelling end with a clear message', async () => {
  await assert.rejects(setup({ state: 'Running', refuse: true }).tunnel.turnOn(8443), /not allowed here/);
  await assert.rejects(new Tunnel({ locate: () => null }).turnOn(8443), { code: 'not_installed' });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 400);
  await assert.rejects(setup({ state: 'NeedsLogin', hang: true }).tunnel.turnOn(8443, { signal: stop.signal }), { code: 'cancelled' });
});

test('the outside check needs a trusted certificate and this very app', async () => {
  const bar = barWithMenu();
  const pair = await getCertificate(path.join(bar.dir, 'c.json'), [], vault);
  const api = createCustomerServer({ store: bar.store, ...pair });
  const port = await api.listen(0, '127.0.0.1');
  const at = { port, resolve: async () => '127.0.0.1' };
  assert.equal(await reaches('https://localhost', api.instanceId, { ...at, ca: pair.cert }), true);
  assert.equal(await reaches('https://localhost', 'another-app', { ...at, ca: pair.cert }), false);
  assert.equal(await reaches('https://localhost', api.instanceId, at), false);
  await api.close();
});
