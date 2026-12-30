'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store');

const vault = { available: () => false };
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bar-orders-'));

function barWithMenu(dir = tempDir()) {
  const store = new Store(path.join(dir, 'bar.json'));
  const table = store.addTable({ shape: 'round' });
  const beers = store.data.categories.find((c) => c.name === 'Piva').id;
  const beer = store.saveItem({ categoryId: beers, name: 'Pale ale', price: 450 });
  const stout = store.saveItem({ categoryId: beers, name: 'Stout', price: 520 });
  return { dir, store, table, beer, stout, beers };
}
let n = 0;
const order = (item, over = {}) => ({
  requestId: `request-number-${++n}`.padEnd(20, 'x'), name: 'Anna', payment: 'card',
  items: [{ id: item.id, quantity: 2, price: item.price }], ...over,
});
// Stands in for the Tailscale program; its state lives in a JSON file next to it.
function fakeTailscale(dir, state) {
  const file = path.join(dir, 'ts.json');
  const script = path.join(dir, 'tailscale.js');
  fs.writeFileSync(file, JSON.stringify({ calls: [], ...state }));
  fs.writeFileSync(script, `const fs = require('fs'), f = ${JSON.stringify(file)}, s = JSON.parse(fs.readFileSync(f)), a = process.argv.slice(2);
const save = () => fs.writeFileSync(f, JSON.stringify(s));
s.calls.push(a.join(' '));
const host = 'bar-pc.tail1.ts.net';
if (a[0] === 'status') console.log(JSON.stringify({ Version: s.version || '1.90.1-t1', BackendState: s.state, Self: { ID: 'nXYZ', DNSName: host + '.', KeyExpiry: s.expires } }));
else if (a[0] === 'up') { console.error('\\nTo authenticate, visit:\\n\\n\\thttps://login.tailscale.com/a/abc123\\n'); if (!s.hang) s.state = 'Running'; }
else if (a.join(' ') === 'funnel status --json') console.log(JSON.stringify(s.target ? { Web: { [host + ':443']: { Handlers: { '/': { Proxy: s.target } } } }, AllowFunnel: { [host + ':443']: true } } : {}));
else if (s.version) { // 1.44: two commands, and no link to approve
  if (a[0] === 'serve' && a[1] === 'https:443' && a[2] === '/' && a.length === 4) s.served = a[3];
  else if (a.join(' ') === 'funnel 443 on') {
    if (s.refusals-- > 0) { console.error('Funnel not available; "funnel" node attribute not set. See https://tailscale.com/s/no-funnel.'); save(); process.exit(1); }
    s.target = s.served;
  } else if (a.join(' ') === 'funnel 443 off') delete s.target;
  else { console.error('flag provided but not defined'); save(); process.exit(1); }
} else if (a[1] === '--bg') {
  if (s.refuse) { console.error('error: not allowed here'); save(); process.exit(1); }
  if (!s.approved) { console.log('\\nFunnel is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         https://login.tailscale.com/f/funnel?node=xyz\\n'); s.approved = true; }
  else s.target = a[2];
} else if (a.at(-1) === 'off') delete s.target;
save();
if (s.hang && a[0] === 'up') setTimeout(() => {}, 60000);
`);
  return { script, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}
module.exports = { fakeTailscale, vault, tempDir, barWithMenu, order };
