'use strict';
/*
 * The only part of the app that phones can reach.
 *
 * All it can do for someone holding a table's QR code: show the menu, stream menu changes,
 * place an order or call the waiter, and tell a phone how its own requests are doing. There is no waiter page, login or admin
 * route here to attack; the waiter's window talks to the app inside this computer only.
 */
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { UserError } = require('./validate');

const SRC = path.join(__dirname, '..');
const MAX_BODY = 16 * 1024;
const MAX_STREAMS = 500;
const MAX_SOCKETS = 1000;
const MAX_SOCKETS_PER_PHONE = 40;

// A fixed list held in memory: no request can ever name a file on disk.
const file = (name, type) => ({ type, body: fs.readFileSync(path.join(SRC, name)) });
const PAGE = file('customer/index.html', 'text/html; charset=utf-8');
const ASSETS = new Map(Object.entries({
  '/assets/app.js': file('customer/app.js', 'text/javascript; charset=utf-8'),
  '/assets/app.css': file('customer/app.css', 'text/css; charset=utf-8'),
  '/assets/money.js': file('shared/money.js', 'text/javascript; charset=utf-8'),
  '/assets/font-latin.woff2': file('shared/font-latin.woff2', 'font/woff2'),
  '/assets/font-latin-ext.woff2': file('shared/font-latin-ext.woff2', 'font/woff2'),
}));

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  // The table's secret is in the page address, so never send that address anywhere.
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store',
};

// Allows `burst` at once, then `perMinute` steadily.
class RateLimit {
  constructor(burst, perMinute) {
    Object.assign(this, { burst, rate: perMinute / 60000, seen: new Map() });
  }

  allow(key) {
    const now = Date.now();
    const entry = this.seen.get(key) || { left: this.burst, at: now };
    entry.left = Math.min(this.burst, entry.left + (now - entry.at) * this.rate);
    entry.at = now;
    const ok = entry.left >= 1;
    if (ok) entry.left -= 1;
    this.seen.set(key, entry);
    return ok;
  }

  sweep() {
    const now = Date.now();
    for (const [key, e] of this.seen) if (e.left + (now - e.at) * this.rate >= this.burst) this.seen.delete(key);
  }
}

const isLoopback = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

function createCustomerServer({ store, cert, key, limits = {} }) {
  const instanceId = crypto.randomUUID();
  // Everyone on the bar's Wi-Fi can share one internet address, so per-address limits are roomy.
  const requests = new RateLimit(limits.requests ?? 400, 600);
  const ordersByAddress = new RateLimit(limits.orders ?? 40, 40);
  const ordersByTable = new RateLimit(limits.ordersPerTable ?? 8, 6);
  const callsByTable = new RateLimit(limits.callsPerTable ?? 6, 4);
  const streams = new Set();
  const socketsByAddress = new Map();

  function clientAddress(req) {
    const direct = req.socket.remoteAddress || 'unknown';
    // Only a tunnel program on this very computer may speak for someone else.
    if (isLoopback(direct) && typeof req.headers['x-forwarded-for'] === 'string') {
      return req.headers['x-forwarded-for'].split(',').pop().trim().slice(0, 64);
    }
    return direct;
  }

  function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': data.length, ...extra });
    res.end(res.req.method === 'HEAD' ? undefined : data);
  }

  const fail = (res, status, error, code) =>
    send(res, status, { error, code }, undefined, status === 413 ? { Connection: 'close' } : {});

  function sameOrigin(req) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin') return false;
    if (!req.headers.origin) return true;
    try {
      const { host } = new URL(req.headers.origin);
      const { publicUrl } = store.data.settings;
      return host === req.headers.host || Boolean(publicUrl && host === new URL(publicUrl).host);
    } catch {
      return false;
    }
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          req.pause();
          reject(new UserError('Narudžba je prevelika.', 'too_large'));
        } else chunks.push(chunk);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new UserError('Narudžba nije ispravna.')); }
      });
      req.on('error', reject);
    });
  }

  const menuFor = (table) => ({ table: table.name, ...store.publicMenu() });
  const push = (stream, event, data) => stream.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  function openStream(req, res, table) {
    if (streams.size >= MAX_STREAMS) return fail(res, 503, 'Povezano je previše mobitela.', 'busy');
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    const stream = { res, token: table.token };
    streams.add(stream);
    res.on('close', () => streams.delete(stream));
    push(stream, 'menu', menuFor(table));
  }

  async function handle(req, res) {
    const { pathname } = new URL(req.url, 'https://bar.invalid');
    const { publicUrl } = store.data.settings;
    if (publicUrl && req.headers.host === new URL(publicUrl).host) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    if (!requests.allow(clientAddress(req))) return fail(res, 429, 'Previše zahtjeva. Pričekajte trenutak pa pokušajte ponovno.', 'slow_down');

    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (reading && ASSETS.has(pathname)) {
      const asset = ASSETS.get(pathname);
      return send(res, 200, asset.body, asset.type, { 'Cache-Control': asset.type === 'font/woff2' ? 'public, max-age=604800' : 'no-cache' });
    }
    if (reading && pathname === '/ping') return send(res, 200, { instanceId });
    // The page is the same for any code; it explains itself if the code is no longer valid.
    if (reading && /^\/t\/[\w-]{1,64}$/.test(pathname)) return send(res, 200, PAGE.body, PAGE.type);

    const match = /^\/api\/t\/([\w-]{22})\/(menu|events|orders|calls|status)$/.exec(pathname);
    if (!match) return fail(res, 404, 'Nije pronađeno.', 'not_found');
    const [, token, action] = match;
    const table = store.tableByToken(token);
    if (!table) return fail(res, 404, 'Ovaj QR kod više ne vrijedi. Zatražite novi od konobara.', 'bad_code');

    if (action === 'orders' || action === 'calls' || action === 'status') {
      if (req.method !== 'POST') return fail(res, 405, 'Nije dopušteno.', 'method');
      if (!sameOrigin(req)) return fail(res, 403, 'Nije dopušteno.', 'origin');
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return fail(res, 415, 'Nije dopušteno.', 'type');
      if (action !== 'status' && (!ordersByAddress.allow(clientAddress(req)) || !(action === 'calls' ? callsByTable : ordersByTable).allow(table.id))) {
        return fail(res, 429, 'Odavde je upravo poslano mnogo narudžbi. Pričekajte minutu pa pokušajte ponovno.', 'slow_down');
      }
      const input = await readJson(req);
      // The code may have been replaced while the order was still arriving.
      const current = store.tableByToken(token);
      if (!current) return fail(res, 404, 'Ovaj QR kod više ne vrijedi. Zatražite novi od konobara.', 'bad_code');
      if (action === 'status') return send(res, 200, { entries: store.statusOf(current, input?.requestIds) });
      const { order, repeated } = action === 'calls' ? store.placeCall(current, input) : store.placeOrder(current, input);
      return send(res, repeated ? 200 : 201, { number: order.number, table: order.tableName });
    }
    if (req.method !== 'GET') return fail(res, 405, 'Nije dopušteno.', 'method');
    if (action === 'events') return openStream(req, res, table);
    return send(res, 200, menuFor(table));
  }

  const STATUS = { closed: 409, menu_changed: 409, already_sent: 409, too_many: 429, too_large: 413 };
  const server = https.createServer({
    cert, key, minVersion: 'TLSv1.2', honorCipherOrder: true,
    maxHeaderSize: 8 * 1024, headersTimeout: 10_000, requestTimeout: 15_000,
    keepAliveTimeout: 20_000, handshakeTimeout: 10_000,
  }, (req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      if (err instanceof UserError) return fail(res, STATUS[err.code] || 400, err.message, err.code);
      // Details stay in the computer's log; phones only learn that it failed.
      if (err.code !== 'ECONNRESET') console.error('Request failed:', err);
      return fail(res, 500, 'Došlo je do pogreške na računalu bara. Pokušajte ponovno.', 'server');
    });
  });
  server.maxConnections = MAX_SOCKETS;
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const ip = socket.remoteAddress;
    if (!ip || isLoopback(ip)) return;
    const count = (socketsByAddress.get(ip) || 0) + 1;
    socketsByAddress.set(ip, count);
    socket.on('close', () => {
      const left = socketsByAddress.get(ip) - 1;
      if (left) socketsByAddress.set(ip, left); else socketsByAddress.delete(ip);
    });
    if (count > MAX_SOCKETS_PER_PHONE) socket.destroy();
  });
  server.on('clientError', (err, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); });
  server.on('tlsClientError', () => {}); // expected: phones that have not accepted the certificate yet

  function onChange(kind, result) {
    if (kind === 'orders' || kind === 'placed') {
      // Only a nudge: each phone then asks about its own requests.
      const table = result && store.data.tables.find((t) => t.id === result.tableId);
      for (const stream of streams) if (!result || table?.token === stream.token) push(stream, 'progress', {});
      return;
    }
    for (const stream of streams) {
      const table = store.tableByToken(stream.token);
      if (table) push(stream, 'menu', menuFor(table));
      else { push(stream, 'gone', {}); stream.res.end(); }
    }
  }
  store.on('change', onChange);

  const timer = setInterval(() => {
    for (const limit of [requests, ordersByAddress, ordersByTable, callsByTable]) limit.sweep();
    for (const { res } of streams) {
      // Drop phones that stopped reading instead of letting data pile up.
      if (res.writableLength > 1_000_000) res.destroy(); else res.write(': still here\n\n');
    }
  }, 20_000);
  timer.unref();

  return {
    instanceId,
    server,
    phones: () => streams.size,
    renewCertificate: (next) => server.setSecureContext({ ...next, minVersion: 'TLSv1.2' }),
    listen: (port, host) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        server.on('error', (err) => console.error('Server error:', err));
        resolve(server.address().port);
      });
    }),
    close: () => new Promise((resolve) => {
      clearInterval(timer);
      store.off('change', onChange);
      server.close(resolve);
      for (const socket of sockets) socket.destroy(); // closeAllConnections is missing on Windows 7
    }),
  };
}

module.exports = { createCustomerServer };
