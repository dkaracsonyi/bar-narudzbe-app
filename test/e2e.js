'use strict';
/* Drives the real desktop app and a real phone-sized browser together.
   Needs Playwright: `npm i --no-save playwright@1.63.0` first (later ones cannot drive Electron 22). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { _electron, chromium, devices } = require('playwright');
const { tempDir, fakeTailscale } = require('./helpers');

const shots = process.env.SHOTS;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

// Needs a real desktop: the screen must take the colour of the flash, with the programs below still visible.
async function watchScreen(color = 'amber') {
  if (process.platform !== 'win32') return async () => {};
  const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'flash.ps1'), color], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  const finished = new Promise((resolve) => ps.on('close', resolve));
  await Promise.race([finished, new Promise((resolve) => ps.stdout.on('data', (d) => { out += d; if (out.includes('ready')) resolve(); }))]);
  return async (what) => {
    await finished;
    console.log(`Flash on screen, ${what}:`, out.replace('ready', '').trim());
    const seen = JSON.parse(out.slice(out.indexOf('{')));
    assert.ok(seen.tint > 40 && seen.shades > 8, `the ${what} is visible and lets the screen show through`);
  };
}

(async () => {
  const data = tempDir();
  const ts = fakeTailscale(data, { state: 'NeedsLogin' });
  const launch = () => _electron.launch({
    executablePath: process.env.BAR_ORDERS_ELECTRON || require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'],
    env: { ...process.env, BAR_ORDERS_DATA: data, BAR_ORDERS_TAILSCALE: ts.script, BAR_ORDERS_NODE: process.execPath },
  });
  let app = await launch();
  const win = await app.firstWindow();
  const browser = await chromium.launch();
  win.setDefaultTimeout(8000);
  const problems = [];
  // A phone that lost its connection asks again every 8 seconds, which may fall into a planned interruption.
  const forgive = (from, expected) => { problems.push(...problems.splice(from).filter((p) => !expected.test(p))); };
  win.on('pageerror', (e) => problems.push(`window: ${e.message}`));
  win.on('console', (m) => { if (m.type() === 'error') problems.push(`window: ${m.text()}`); });
  try {
    // One button signs in, asks for approval and picks up the address
    const links = [];
    app.process().stdout.on('data', (d) => links.push(...String(d).split('\n').filter((l) => l.startsWith('OPEN'))));
    await win.click('#notice button');
    await shot(win, '00-online-start');
    await win.click('#connection button.main');
    await win.waitForSelector('.address:text-is("https://bar-pc.tail1.ts.net")', { timeout: 20000 });
    await shot(win, '00-online-done');
    assert.deepEqual(links, ['OPEN https://login.tailscale.com/a/abc123', 'OPEN https://login.tailscale.com/f/funnel?node=xyz']);
    assert.equal(ts.read().target, 'https+insecure://127.0.0.1:8443');
    await win.click('#tab-floor');

    // Floor plan
    await win.waitForSelector('#floor .floor-bg');
    await shot(win, '01-empty-floor');
    const canvas = await win.locator('#floor').boundingBox();
    for (const [shape, name, x, y] of [['fixture', 'Šank', 0.35, 0.12], ['round', 'Prozor 1', 0.2, 0.4], ['round', 'Prozor 2', 0.2, 0.7],
      ['square', 'Kut', 0.5, 0.45], ['long', 'Dugi stol', 0.72, 0.72]]) {
      await win.click(`[data-add=${shape}]`);
      await win.waitForSelector('.t.selected');
      await win.fill('#table-name', name);
      await win.keyboard.press('Enter');
      await win.waitForSelector(`.t[aria-label="${name}"]`);
      const box = await win.locator('.t.selected .body').boundingBox();
      await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await win.mouse.down();
      await win.mouse.move(canvas.x + canvas.width * x, canvas.y + canvas.height * y, { steps: 5 });
      await win.mouse.up();
      await win.waitForTimeout(100);
    }
    await win.waitForSelector('#table-panel img[src^="data:image/svg"]');
    // One table moves upstairs, one is drawn there; the plan follows, and each floor shows only its own
    const shown = () => win.locator('#tables .t text').allTextContents();
    await win.locator('.t[aria-label="Prozor 2"]').click();
    await win.selectOption('#table-panel select', { label: '1. kat' });
    await win.waitForSelector('#floors button[aria-pressed=true]:has-text("1. kat")');
    await win.waitForFunction(() => document.querySelectorAll('#tables .t').length === 1);
    assert.deepEqual(await shown(), ['Prozor 2']);
    await win.click('[data-add=long]');
    await win.waitForSelector('#tables .t >> nth=1');
    await win.fill('#table-name', 'Galerija');
    await win.keyboard.press('Enter');
    await win.waitForSelector('.t[aria-label="Galerija"]');
    await shot(win, '02-first-floor');
    // A floor with tables on it can't be deleted; an empty one can
    await win.click('#floors button:has-text("Uredi kat")');
    await win.click('#dialog button:has-text("Izbriši kat")');
    await win.click('#dialog button[type=submit]');
    await win.waitForSelector('#dialog .error:has-text("nije prazan")');
    await win.click('#dialog button:has-text("Odustani")');
    await win.click('#floors button:has-text("Dodaj kat")');
    await win.fill('#dialog input', 'Terasa');
    await win.click('#dialog button[type=submit]');
    await win.waitForSelector('#floors button[aria-pressed=true]:has-text("Terasa")');
    assert.ok(await win.isVisible('#floor-empty'));
    await win.click('#floors button:has-text("Uredi kat")');
    await win.click('#dialog button:has-text("Izbriši kat")');
    await win.click('#dialog button[type=submit]');
    await win.waitForFunction(() => document.querySelectorAll('#floors [data-floor]').length === 2);
    await win.click('#floors button:has-text("Prizemlje")');
    assert.equal((await shown()).length, 4);
    await shot(win, '02-floor');
    const saved = () => JSON.parse(fs.readFileSync(path.join(data, 'bar.json'), 'utf8'));
    const corner = saved().tables.find((t) => t.name === 'Kut');
    assert.ok(corner.x > 400 && corner.y > 200, 'dragging moved the table');

    // Menu
    await win.click('#tab-menu');
    const menu = {
      'Topli napitci': [['Espresso', 'Kratki ili produženi', '2.20'], ['Cappuccino', '', '3,40'], ['Čaj', 'Crni, zeleni ili od mente', '2.80']],
      Piva: [['Pale ale', '0,5 l, točeno', '4.50'], ['Pilsner', '0,5 l, točeno', '4.20'], ['Stout', '0,4 l', '5.20']],
      Vina: [['Plavac mali', '0,15 l', '4.00']],
    };
    for (const [type, items] of Object.entries(menu)) {
      await win.click(`#types button:has-text("${type}")`);
      for (const [name, description, price] of items) {
        await win.click('.items-head button.main');
        const inputs = win.locator('#dialog input');
        await inputs.nth(0).fill(name);
        await win.fill('#dialog textarea', description);
        await inputs.nth(1).fill(price);
        await win.click('#dialog button[type=submit]');
        await win.waitForSelector(`.item h3:text-is("${name}")`);
      }
    }
    assert.equal(saved().items.find((i) => i.name === 'Cappuccino').price, 340);
    await win.click('#types button:has-text("Piva")');
    await shot(win, '03-menu');

    // Phone
    const port = saved().settings.port;
    const url = (name) => `https://127.0.0.1:${port}/t/${saved().tables.find((t) => t.name === name).token}`;
    const phoneAt = async (name) => {
      const context = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined, ignoreHTTPSErrors: true, locale: 'en-IE' });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => problems.push(`phone: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error') problems.push(`phone: ${m.text()}`); });
      await page.goto(url(name));
      await page.waitForSelector('.item');
      return page;
    };
    const phone = await phoneAt('Kut');
    assert.equal(await phone.textContent('#table'), 'Kut');
    await phone.click('#types button:has-text("Piva")');
    assert.equal(await phone.locator('.item').count(), 3);
    await phone.click('[aria-label="Dodaj: Pale ale"]');
    await phone.click('[aria-label="Dodaj jedan: Pale ale"]');
    await phone.click('[aria-label="Dodaj: Stout"]');
    await phone.click('#types button:has-text("Sve")');
    await phone.click('[aria-label="Dodaj: Espresso"]');
    await shot(phone, '04-phone-menu');

    // Live menu update reaches the open phone and its basket
    await win.click('[aria-label="Dostupno: Stout"] + i');
    await phone.waitForSelector('.sold');
    assert.match(await phone.textContent('#banner'), /Stout više nije u ponudi/);

    await phone.click('#open-review');
    await phone.click('[aria-label="Ukloni iz narudžbe: Espresso"]');
    assert.equal(await phone.locator('#lines li').count(), 1);
    await phone.click('#send');
    assert.match(await phone.textContent('#error'), /ime/);
    await phone.fill('#name', '<img src=x onerror=alert(1)>');
    await phone.fill('#note', 'bez leda');
    await phone.click('input[name=payment][value=card]');
    assert.ok(await phone.locator('#error').isHidden(), 'the message goes away once fixed');
    await shot(phone, '05-phone-review');
    // Away from the orders, a new one flashes the screen and shows a notification that stays
    const flashed = app.waitForEvent('window', { predicate: async (w) => (await w.title()) === 'Bljesak' });
    const popped = app.waitForEvent('window', { predicate: async (w) => (await w.title()) === 'Nova narudžba' });
    const watch = await watchScreen();
    await phone.click('#send');
    await phone.waitForSelector('#sent[open]');
    const [flash, card] = await Promise.all([flashed, popped]);
    const closed = flash.waitForEvent('close');
    await closed;
    await watch('see-through flash');
    const placed = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'Nova narudžba');
      return [w.isVisible(), w.isAlwaysOnTop()];
    });
    assert.deepEqual(placed, [true, true]);
    await card.waitForTimeout(500);
    assert.equal(await card.textContent('#table'), 'Kut');
    assert.equal(await card.textContent('#floor'), 'Prizemlje');
    assert.equal(await card.textContent('#items'), '2× Pale ale (bez leda)');
    await shot(card, '11-notification');
    await Promise.all([card.waitForEvent('close'), card.click('#open').catch(() => {})]);
    await win.waitForSelector('#tab-orders[aria-selected=true]');
    await phone.waitForTimeout(500);
    await shot(phone, '06-phone-sent');
    await win.waitForSelector('.ticket');
    assert.equal(await win.textContent('.ticket .who'), '<img src=x onerror=alert(1)>');
    assert.match(await win.textContent('.ticket .pay'), /karticom.*9,00/);

    assert.match(await win.textContent('.ticket .note'), /bez leda/);
    // The guest follows the order, and calls the waiter
    await phone.click('#again');
    await phone.waitForSelector('#mine li.received');
    await win.click('.ticket .coming');
    await phone.waitForSelector('#mine li.coming');
    await phone.click('#call-bill');
    await phone.click('#call-send');
    assert.match(await phone.textContent('#call-error'), /gotovinu ili karticu/);
    await phone.click('input[name=bill][value=card]');
    await shot(phone, '13-phone-bill');
    await phone.click('#call-send');
    await win.waitForSelector('.ticket .call:has-text("Želi platiti")');
    await phone.waitForSelector('#mine li >> nth=1');
    await phone.evaluate(() => scrollTo(0, 0));
    await phone.waitForTimeout(300);
    await shot(phone, '14-phone-progress');
    await win.waitForTimeout(500);
    await shot(win, '15-orders-call');
    await win.click('.ticket:nth-child(2) .actions .main');
    await phone.waitForSelector('#mine li.done');

    // Scanning again in a new tab: the last order is there, and its drinks can be added one by one
    for (const table of ['Kut', 'Galerija']) {
      const rescan = await phone.context().newPage();
      await rescan.goto(url(table));
      await rescan.waitForSelector('#last li');
      assert.match(await rescan.textContent('#last-list'), /^2× Pale ale4,50/);
      assert.ok(await rescan.isHidden('#basket'), 'nothing is added by itself');
      await rescan.click('[aria-label="Dodaj ponovno: Pale ale"]');
      await rescan.click('#last [aria-label="Dodaj jedan: Pale ale"]');
      assert.match(await rescan.textContent('#open-review'), /2 artikla.*9,00/);
      await rescan.waitForTimeout(300);
      await shot(rescan, `25-rescan-${table}`);
      await win.click('#tab-menu');
      await win.click('[aria-label="Dostupno: Pale ale"] + i');
      await rescan.waitForSelector('#last .sold');
      assert.ok(await rescan.isHidden('#basket'));
      await win.click('[aria-label="Dostupno: Pale ale"] + i');
      await rescan.click('[aria-label="Dodaj ponovno: Pale ale"]');
      await rescan.click('#open-review');
      assert.equal(await rescan.inputValue('#name'), '<img src=x onerror=alert(1)>');
      assert.equal(await rescan.locator('#form input:checked').count(), 0);
      await rescan.close();
    }
    // Another phone at the same table sees nothing of it, and yesterday's order is forgotten
    const stranger = await phoneAt('Kut');
    assert.ok(await stranger.isHidden('#last'));
    await stranger.evaluate((id) => localStorage.setItem('last-order', JSON.stringify({ at: Date.now() - 13 * 3600_000, name: 'X', items: [{ id, quantity: 1 }] })), saved().items[0].id);
    await stranger.reload();
    await stranger.waitForSelector('.item');
    assert.ok(await stranger.isHidden('#last'));
    // A long one is shortened
    await stranger.evaluate((ids) => localStorage.setItem('last-order', JSON.stringify({ at: Date.now(), name: 'X', items: [...ids, 'deleted'].map((id) => ({ id, quantity: 1 })) })), saved().items.map((i) => i.id));
    await stranger.reload();
    await stranger.waitForSelector('#last li');
    assert.equal(await stranger.locator('#last li').count(), 4);
    await stranger.click('#last-more');
    assert.equal(await stranger.locator('#last li').count(), 7);
    await stranger.close();
    await win.click('#tab-orders');

    // More orders: oldest stays leftmost
    for (const [table, name, drink] of [['Prozor 1', 'Marta', 'Cappuccino'], ['Dugi stol', 'Hrvoje', 'Pilsner'], ['Prozor 2', 'Željka', 'Plavac mali']]) {
      const other = await phoneAt(table);
      await other.click(`[aria-label="Dodaj: ${drink}"]`);
      await other.click('#open-review');
      await other.fill('#name', name);
      await other.click('input[name=payment][value=cash]');
      await other.click('#send');
      await other.waitForSelector('#sent[open]');
    }
    await win.waitForFunction(() => document.querySelectorAll('.ticket').length === 4);
    await win.waitForTimeout(500);
    await shot(win, '07-orders');
    const titles = () => win.locator('.ticket h2').allTextContents();
    assert.deepEqual(await titles(), ['Kut', 'Prozor 1', 'Dugi stol', 'Prozor 2']);
    // Every ticket names its floor, and leads to the table on the right plan
    assert.deepEqual(await win.locator('.ticket .floor:visible').allTextContents(), ['Prizemlje', 'Prizemlje', 'Prizemlje', '1. kat']);
    await win.click('.ticket .floor:has-text("1. kat")');
    await win.waitForSelector('.t.selected.waiting[aria-label^="Prozor 2"]');
    assert.deepEqual(await win.locator('#floors [data-floor]').allTextContents(), ['Prizemlje3', '1. kat1']);
    await shot(win, '08-upstairs-waiting');
    await win.click('#tab-orders');
    await win.click('.ticket:first-child .actions .main');
    await win.waitForFunction(() => document.querySelectorAll('.ticket').length === 3);
    assert.deepEqual(await titles(), ['Prozor 1', 'Dugi stol', 'Prozor 2']);
    await win.click('#toast button');
    await win.waitForFunction(() => document.querySelectorAll('.ticket').length === 4);
    assert.equal((await titles())[0], 'Kut', 'undo puts it back in its place');
    // Daily totals: done counts, cancelled doesn't
    await win.click('.ticket:nth-child(1) .actions .main');
    await win.waitForFunction(() => document.querySelectorAll('.ticket').length === 3);
    await win.click('.ticket:nth-child(1) .cancel');
    await win.waitForFunction(() => document.querySelectorAll('.ticket').length === 2);
    await win.click('#tab-summary');
    await win.waitForSelector('#summary tbody tr');
    assert.match(await win.textContent('#summary dl'), /Ukupno9,00.*Gotovina0,00.*Kartica9,00.*Narudžbe1/);
    await shot(win, '16-summary');

    // Import a register's list: a new price, a new item and a new type
    await win.click('#tab-menu');
    await win.click('.import.add');
    await win.fill('#dialog textarea', 'Šifra;Naziv artikla;Grupa;MPC\n1;Pilsner;Piva;4,60\n2;Mojito;Kokteli;8,00\n3;Bez cijene;Kokteli;\n');
    await win.waitForSelector('#dialog table');
    await shot(win, '17-import');
    await win.click('#dialog button[type=submit]');
    await win.waitForSelector('#types button:has-text("Kokteli")');
    assert.equal(saved().items.find((i) => i.name === 'Pilsner').price, 460);
    await phone.waitForSelector('#menu h2:has-text("Kokteli")');

    // A file from an older program, in the Windows-1250 code page
    const csv = path.join(data, 'blagajna.csv');
    fs.writeFileSync(csv, Buffer.from('Naziv;Grupa;Cijena\r\nKava sa \x9Alagom;Topli napitci;2,70\r\n', 'latin1'));
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, csv);
    await win.click('.import.add');
    await win.click('button:has-text("Odaberi datoteku")');
    await win.waitForSelector('#dialog td:has-text("Kava sa šlagom")');
    await win.click('#dialog button[type=submit]');
    await phone.waitForSelector('.item:has-text("Kava sa šlagom")');

    // Backup, a mistake, and back again
    const copy = path.join(data, 'kopija.json');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, copy);
    await win.click('#tab-settings');
    await win.click('button:has-text("Spremi kopiju")');
    await win.waitForSelector('#toast:has-text("kopija je spremljena")');
    const beforeRemoval = problems.length;
    await win.evaluate((id) => window.bar.call('removeTable', { id }), saved().tables.find((t) => t.name === 'Kut').id);
    await phone.waitForSelector('text=Ovaj QR kod više ne vrijedi');
    await win.click('button:has-text("Vrati iz kopije")');
    await win.click('#dialog button[type=submit]');
    await win.waitForSelector('#toast:has-text("Vraćeno iz kopije")');
    await phone.reload();
    await phone.waitForSelector('.item');
    forgive(beforeRemoval, /^phone: .*404/);
    assert.equal(await phone.textContent('#table'), 'Kut');

    await win.click('#tab-floor');
    await shot(win, '08-floor-waiting');

    // QR sheet (skip the system save dialog)
    const pdf = path.join(data, 'codes.pdf');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, pdf);
    await win.click('#print-all');
    await win.selectOption('#slip-paper', 'a4');
    assert.ok(await win.locator('#slip-printer').isHidden());
    await win.click('#dialog button[type=submit]');
    await win.waitForFunction(() => /QR kodovi su spremljeni/.test(document.querySelector('#toast').textContent), null, { timeout: 20000 });
    assert.equal(fs.readFileSync(pdf).subarray(0, 5).toString(), '%PDF-');
    if (shots) fs.copyFileSync(pdf, path.join(shots, 'codes.pdf'));

    // Slips for the small receipt printer: as a file, and on Windows also on a (pretend) printer
    const slips = path.join(data, 'slips.pdf');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, slips);
    await win.click('#print-all');
    await win.selectOption('#slip-printer', '');
    await win.selectOption('#slip-paper', '58');
    await shot(win, '24-slips');
    await win.click('#dialog button[type=submit]');
    await win.waitForSelector('#toast:has-text("PDF je spremljen")', { timeout: 20000 });
    await shot(win, '25-toolbar');
    assert.equal(saved().settings.paper, 58);
    const slipText = fs.readFileSync(slips).toString('latin1');
    assert.equal(slipText.slice(0, 5), '%PDF-');
    assert.equal((slipText.match(/\/Type \/Page\b/g) || []).length, saved().tables.filter((t) => t.token).length, 'one page per table');
    if (shots) fs.copyFileSync(slips, path.join(shots, 'slips.pdf'));
    if (process.env.BAR_TEST_PRINTER) {
      await win.click('#print-all');
      await win.selectOption('#slip-printer', process.env.BAR_TEST_PRINTER);
      await win.selectOption('#slip-paper', '80');
      await win.click('#slip-names');
      await win.click('#dialog button[type=submit]');
      await win.waitForSelector('#toast:has-text("Poslano na printer")', { timeout: 40000 });
      console.log('Printed on', process.env.BAR_TEST_PRINTER);
    }

    // Pausing stops ordering; online, nothing else on the network can reach the computer
    await win.click('.bar .switch');
    await phone.waitForSelector('.add:disabled');
    await shot(phone, '10-phone-paused');
    const lan = require('../src/main/network').lanAddresses()[0]?.address;
    if (lan) await assert.rejects(fetch(`https://${lan}:${port}/ping`), (e) => ['ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(e.cause.code));
    await win.click('#tab-settings');
    await shot(win, '12-settings');

    // Colours: shown while choosing, kept after, and the text stays readable on light ones
    const look = () => win.evaluate(() => {
      const css = (el) => getComputedStyle(document.querySelector(el));
      return { text: css('body').color, button: css('#colors button').color, page: document.documentElement.style.getPropertyValue('--page') };
    });
    const pick = (key, value) => win.locator(`[data-color=${key}]`).evaluate((el, v) => {
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    for (const [key, value] of [['background', '#e9dfcf'], ['accent', '#7a1f3d'], ['flash', '#2060ff'], ['waiting', '#e0482f']]) {
      await pick(key, value);
      await win.waitForSelector(`#colors div:has(> label > [data-color=${key}]) .reset`);
    }
    assert.deepEqual(saved().settings.colors, { background: '#e9dfcf', accent: '#7a1f3d', flash: '#2060ff', waiting: '#e0482f' });
    assert.equal((await look()).text, 'rgb(16, 32, 31)');
    await win.locator('#colors').scrollIntoViewIfNeeded();
    await shot(win, '18-colours');
    await win.click('#tab-orders');
    await win.waitForTimeout(500);
    await shot(win, '19-light-orders');
    await win.click('#tab-floor');
    await shot(win, '20-light-floor');
    await win.click('#tab-menu');
    await shot(win, '21-light-menu');

    // The flash uses its colour, and with the switch off there is none
    await win.click('#tab-settings');
    const again = app.waitForEvent('window', { predicate: async (w) => (await w.title()) === 'Bljesak' });
    await win.click('button:has-text("Isprobaj")');
    const blue = await again;
    await win.waitForTimeout(600);
    assert.match(await app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'Bljesak');
      const [b, g, r] = (await w.webContents.capturePage({ x: 4, y: 4, width: 4, height: 4 })).toBitmap();
      return b > r + 40 && b > g ? 'blue' : `not blue: ${r} ${g} ${b}`;
    }), /^blue$/);
    const paleCard = app.windows().find((w) => w.url().endsWith('card.html'));
    await shot(paleCard, '22-light-card');
    await blue.waitForEvent('close');
    // On Windows 7 without Aero, a plain window fades in and out instead
    await app.evaluate(({ systemPreferences }) => { systemPreferences.isAeroGlassEnabled = () => false; });
    const watchPlain = await watchScreen('blue');
    const plain = app.waitForEvent('window', { predicate: (w) => w.url() === 'about:blank' || w.url() === '' });
    await win.click('button:has-text("Isprobaj")');
    await (await plain).waitForEvent('close');
    await watchPlain('plain flash');
    await app.evaluate(({ systemPreferences }) => { delete systemPreferences.isAeroGlassEnabled; });
    await win.click('[aria-label="Bljesak zaslona"][role=switch] + i');
    await win.click('button:has-text("Isprobaj")');
    await win.waitForTimeout(700);
    assert.ok(!(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.getTitle() === 'Bljesak'))), 'switched off means no flash');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Nova narudžba')?.destroy());

    await pick('panels', '#24304f');
    await win.waitForSelector('#colors div:has(> label > [data-color=panels]) .reset');
    await shot(win, '23-dark-panels');
    await win.click('#tab-orders');
    await win.waitForTimeout(500);
    await shot(win, '24-dark-panels-orders');
    await win.click('#tab-settings');
    await win.click('button:has-text("Vrati sve početne boje")');
    await win.waitForFunction(() => !document.documentElement.dataset.tone && !document.documentElement.getAttribute('style'));
    assert.deepEqual(saved().settings.colors, {});
    const beforeMove = problems.length;
    await win.selectOption('#settings select >> nth=0', 'wifi');
    await win.click('button:has-text("Spremi mrežu")');
    await win.waitForSelector('h1:has-text("Naručivanje preko Wi-Fija")');
    await win.waitForSelector('#toast:has-text("Mreža je spremljena")', { timeout: 30000 });
    assert.match(await win.textContent('#notice'), /Adresa se promijenila/);
    await shot(win, '09-settings');
    assert.equal(ts.read().target, undefined, 'the internet address is switched off');

    // No English left on either screen
    const words = /\b(the|order|orders|table|menu|save|add|delete|edit|name|price|phone|guest|settings|done|cancel)\b/i;
    for (const page of [win, phone]) {
      const text = await page.evaluate(() => document.body.textContent + [...document.querySelectorAll('[aria-label]')].map((e) => ` ${e.getAttribute('aria-label')}`).join(''));
      assert.doesNotMatch(text.replace(/<img.*?>/g, ''), words);
    }

    // The window itself can't leave the app or call anything unlisted
    assert.deepEqual(await win.evaluate(() => window.bar.call('constructor')), { error: 'Nije dopušteno.' });
    assert.equal(await win.evaluate(() => typeof window.require), 'undefined');
    // Phones lose their live connection when the server moves to another address; that is expected.
    // After a shutdown and restart, the very same QR codes still open the menu
    const before = saved().tables.map((t) => t.token);
    const cornerUrl = url('Kut');
    await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
    app = await launch();
    await (await app.firstWindow()).waitForSelector('.ticket');
    assert.deepEqual(saved().tables.map((t) => t.token), before);
    const back = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    await back.goto(cornerUrl);
    await back.waitForSelector('.item');
    assert.equal(await back.textContent('#table'), 'Kut');

    forgive(beforeMove, /^phone: .*ERR_(INCOMPLETE_CHUNKED_ENCODING|CONNECTION_REFUSED|CONNECTION_RESET)/);
    assert.deepEqual(problems, []);
    console.log('End-to-end run passed');
  } catch (err) {
    console.error(err, problems);
    await shot(win, 'failure').catch(() => {}); // the window may be gone by now
    process.exitCode = 1;
  } finally {
    const program = app.process();
    const gone = new Promise((resolve) => { if (program.exitCode !== null) resolve(true); else program.once('exit', () => resolve(true)); });
    app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
    const closedItself = await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, 10000, false))]);
    if (!closedItself) {
      console.error('The app did not close by itself');
      process.exitCode = 1;
      program.kill('SIGKILL');
    }
    await Promise.race([browser.close(), new Promise((resolve) => setTimeout(resolve, 10000))]);
    process.exit();
  }
})();
