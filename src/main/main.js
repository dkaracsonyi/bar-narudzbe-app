'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { TextDecoder } = require('node:util');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, dialog, ipcMain, net, powerSaveBlocker, safeStorage, session, shell, Menu } = require('electron');
const { Alerts } = require('./alerts');
const { Store, FLOOR } = require('./store');
const { UserError } = require('./validate');
const { getCertificate } = require('./cert');
const { createCustomerServer } = require('./server');
const { lanAddresses } = require('./network');
const { dataUrl, sheetPdf, slipsPdf, printSlips } = require('./qr');
const { Tunnel, reaches, DOWNLOAD_PAGE, DOWNLOAD_WINDOWS_7 } = require('./tunnel');

const testing = !app.isPackaged && process.env.BAR_ORDERS_DATA;
// The version without an installer comes with a “Podaci” folder next to the program and keeps everything there,
// so it needs nothing on a full system disk. Otherwise the folder keeps the first version's name, so its data is still found.
const beside = path.join(path.dirname(app.getPath('exe')), 'Podaci');
const portable = app.isPackaged && fsSync.existsSync(beside);
app.setPath('userData', testing || (portable ? beside : path.join(app.getPath('appData'), 'Bar Orders')));
if (!app.requestSingleInstanceLock()) app.exit(0);

const ADMIN_PAGE = path.join(__dirname, '..', 'admin', 'index.html');
const ADMIN_URL = pathToFileURL(ADMIN_PAGE).href;
const vault = {
  available: () => safeStorage.isEncryptionAvailable(),
  seal: (value) => safeStorage.encryptString(value).toString('base64'),
  open: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
};

// The version for Windows 7 is built on Electron 22, the last one that runs there.
const lightDuty = Number(process.versions.electron.split('.')[0]) < 23;

let win = null;
let alerts = null;
let visibleTab = '';
let store = null;
let running = null; // { api, port, host, certAddresses }
let connection = { status: 'starting', base: null, error: '', addresses: [] };

// ---------- Customer server ----------

function currentBase(addresses) {
  const { mode, publicUrl, lanAddress, port } = store.data.settings;
  if (mode === 'online') return publicUrl || null;
  const chosen = addresses.find((a) => a.address === lanAddress) || addresses[0];
  return chosen ? `https://${chosen.address}:${port}` : null;
}

async function syncServer() {
  const { port, mode } = store.data.settings;
  // Online, only the tunnel on this computer needs to reach the server (and Windows has no firewall question to ask).
  const host = mode === 'online' ? '127.0.0.1' : '0.0.0.0';
  const addresses = lanAddresses();
  const ips = addresses.map((a) => a.address);
  try {
    const certFile = path.join(app.getPath('userData'), 'certificate.json');
    if (running && (running.port !== port || running.host !== host)) {
      const old = running;
      running = null;
      await old.api.close();
    }
    if (!running) {
      const api = createCustomerServer({ store, ...(await getCertificate(certFile, ips, vault)) });
      try {
        await api.listen(port, host);
      } catch (err) {
        await api.close();
        throw err;
      }
      running = { api, port, host, checkedAt: Date.now(), ips: ips.join() };
    } else if (running.ips !== ips.join() || Date.now() - running.checkedAt > 12 * 3600_000) {
      running.api.renewCertificate(await getCertificate(certFile, ips, vault));
      Object.assign(running, { ips: ips.join(), checkedAt: Date.now() });
    }
    const base = currentBase(addresses);
    connection = { status: base ? 'ok' : mode === 'online' ? 'setup' : 'offline', base, error: '', addresses };
  } catch (err) {
    console.error('Could not start the server:', err);
    const error = err.code === 'EADDRINUSE'
      ? `Drugi program već koristi port ${port}. Odaberite drugi u Postavkama.`
      : `Gosti se ne mogu povezati: ${err.message}`;
    connection = { status: 'error', base: null, error, addresses };
  }
  pushState();
}

// One at a time, so a settings change can't collide with the regular check.
let queue = Promise.resolve();
const requestSync = () => { queue = queue.then(syncServer); return queue; };

// ---------- Internet address ----------

const tunnel = new Tunnel({
  openUrl: (url) => { if (testing) console.log('OPEN', url); else shell.openExternal(url); },
  ...(testing && process.env.BAR_ORDERS_TAILSCALE ? { locate: () => process.env.BAR_ORDERS_NODE, before: [process.env.BAR_ORDERS_TAILSCALE], retryMs: 300 } : {}),
});
// step: what "turn on" is waiting for. reach: whether the public address answered from outside.
let online = { step: '', reach: 'unknown', problem: '', expires: null };
let turningOn = null;
let failures = 0;
let checking = null;

function setOnline(patch) {
  online = { ...online, ...patch };
  pushState();
}

async function goOnline() {
  if (turningOn) return;
  turningOn = new AbortController();
  try {
    const { url, expires } = await tunnel.turnOn(store.data.settings.port, {
      signal: turningOn.signal, onStep: (step) => setOnline({ step }),
    });
    store.updateSettings({ mode: 'online', publicUrl: url });
    failures = 0;
    setOnline({ reach: 'unknown', problem: '', expires });
    await requestSync();
  } finally {
    turningOn = null;
    setOnline({ step: '' });
  }
  checkOnline();
}

// Notices when guests can't get in, and quietly restores the address if only its setting was lost.
function checkOnline() {
  checking ??= checkOnce().finally(() => { checking = null; });
  return checking;
}

// Call after the setting is changed: a check that is still running could otherwise publish the address again.
async function unpublish() {
  turningOn?.abort();
  await checking;
  await tunnel.turnOff();
}

async function checkOnce() {
  const { mode, publicUrl, port } = store.data.settings;
  if (mode !== 'online' || !publicUrl || turningOn || !running) return;
  try {
    const ok = await reaches(publicUrl, running.api.instanceId);
    if (ok) {
      failures = 0;
      if (online.reach !== 'ok' || online.problem) setOnline({ reach: 'ok', problem: '' });
      if (!online.expires) setOnline({ expires: (await tunnel.status()).expires });
      return;
    }
    failures += 1;
    const info = tunnel.installed() ? await tunnel.status() : { state: 'NotRunning' };
    if (turningOn) return;
    if (info.state === 'Running' && `https://${info.host}` === publicUrl && !(await tunnel.isPublished(info.host, port))) {
      await tunnel.publish(port);
    }
    const problem = info.state === 'NeedsLogin' ? 'Prijava u Tailscale je istekla pa gosti ne mogu naručivati.'
      : info.state !== 'Running' ? 'Tailscale nije uključen pa gosti ne mogu naručivati.'
        : `https://${info.host}` !== publicUrl ? 'Internetska adresa ovog računala se promijenila.'
          // A new address needs up to ten minutes to become known, so don't alarm anyone before it first worked.
          : online.reach !== 'unknown' && failures >= 3 ? 'Gosti trenutačno ne mogu otvoriti cjenik. Provjerite internetsku vezu računala.' : '';
    if (!turningOn) setOnline({ problem, reach: problem ? 'failed' : online.reach });
  } catch (err) {
    console.error('Online check failed:', err);
  }
}

// ---------- Waiter window ----------

function state() {
  const { floors, tables, categories, items, settings } = store.data;
  return {
    online: { ...online, installed: tunnel.installed() },
    lightDuty, floor: FLOOR, floors, categories, items, settings, connection,
    // The secret codes stay out of the window; it asks for a QR picture when it needs one.
    tables: tables.map(({ token, ...table }) => table),
    orders: store.openOrders().map(({ requestId, fingerprint, ...order }) => order)
      .sort((a, b) => a.createdAt - b.createdAt || a.number - b.number),
  };
}

function pushState() {
  if (win && !win.isDestroyed()) win.webContents.send('bar:state', state());
}

function tableUrl(id) {
  const table = store.data.tables.find((t) => t.id === id && t.token);
  if (!table) throw new UserError('Taj stol više ne postoji.');
  if (!connection.base) throw new UserError('QR kod bit će spreman kad u Postavkama uključite internetsko naručivanje.');
  return { name: table.name, url: `${connection.base}/t/${table.token}` };
}

const codesPage = () => path.join(app.getPath('userData'), 'qr-sheet.html');
let printing = false;

// One table, or all of them floor by floor, so the printed codes are easy to hand out.
function cardsFor(id) {
  const ids = id ? [id] : store.data.floors.flatMap((f) => store.data.tables.filter((t) => t.token && t.floorId === f.id).map((t) => t.id));
  if (!ids.length) throw new UserError('Najprije dodajte stol.');
  return ids.map(tableUrl);
}

async function savePdf(id, cards, title, make) {
  const base = connection.base;
  const name = id ? cards[0].name.replace(/[^\p{L}\p{N} _-]/gu, '') : 'svi stolovi';
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Spremi QR kodove', defaultPath: path.join(app.getPath('documents'), `${title} - ${name}.pdf`),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (canceled) return false;
  await fs.writeFile(filePath, await make());
  store.updateSettings({ printedBase: base });
  if (!testing) shell.openPath(filePath);
  return true;
}

// Which floor an order came from; null while the whole bar is on one floor.
function floorOf(floorId) {
  const { floors, tables } = store.data;
  if (new Set(tables.filter((t) => t.token).map((t) => t.floorId)).size < 2) return null;
  const floor = floors.find((f) => f.id === floorId);
  return floor ? { name: floor.name, color: floor.color } : null;
}

const isSeen = () => Boolean(win && !win.isDestroyed() && win.isFocused() && visibleTab === 'orders');

function openOrders() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.webContents.send('bar:open-orders');
}

async function openFile(title, filters) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title, filters, properties: ['openFile'] });
  if (canceled || !filePaths[0]) return null;
  if ((await fs.stat(filePaths[0])).size > 10_000_000) throw new UserError('Datoteka je prevelika.');
  const file = await fs.readFile(filePaths[0]);
  if (file.length < 2) throw new UserError('Datoteka je prazna.');
  return file;
}

const ACTIONS = {
  viewing({ tab }) {
    visibleTab = tab;
    if (isSeen()) alerts.dismiss();
  },
  testAlert: () => alerts.notify({
    test: true, tableName: 'Stol 1', floor: floorOf(store.data.floors.at(-1).id), customer: 'Proba', payment: 'card', items: [{ quantity: 2, name: 'Kava' }],
  }, { test: true }),
  ready: () => state(),
  saveFloor: (p) => store.saveFloor(p).id,
  removeFloor: (p) => store.removeFloor(p),
  addTable: (p) => store.addTable(p).id,
  updateTable: (p) => { store.updateTable(p); },
  removeTable: (p) => store.removeTable(p),
  renewTableCode: (p) => { store.renewTableCode(p); },
  saveCategory: (p) => store.saveCategory(p).id,
  removeCategory: (p) => store.removeCategory(p),
  saveItem: (p) => store.saveItem(p).id,
  setAvailable: (p) => store.setAvailable(p),
  removeItem: (p) => store.removeItem(p),
  move: (p) => store.move(p),
  setDone: (p) => { store.setDone(p); },
  setComing: (p) => { store.setComing(p); },
  summary: (p) => store.summary(p),
  importItems: (p) => store.importItems(p),
  async readPriceList() {
    const file = await openFile('Odaberite popis artikala', [{ name: 'CSV ili tekst', extensions: ['csv', 'txt', 'tsv'] }, { name: 'Sve datoteke', extensions: ['*'] }]);
    if (!file) return null;
    if (file.subarray(0, 2).toString('latin1') === 'PK' || file.readUInt16BE(0) === 0xd0cf) {
      throw new UserError('To je Excel datoteka. Otvorite je, označite i kopirajte ćelije pa ih zalijepite ovdje.');
    }
    if (file.readUInt16BE(0) === 0xfffe) return new TextDecoder('utf-16le').decode(file);
    // Older Croatian programs save č, ć, š, ž and đ in the Windows-1250 code page.
    try { return new TextDecoder('utf-8', { fatal: true }).decode(file); } catch { return new TextDecoder('windows-1250').decode(file); }
  },
  async saveBackup() {
    const copy = store.backup();
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Spremi sigurnosnu kopiju', filters: [{ name: 'Sigurnosna kopija', extensions: ['json'] }],
      defaultPath: path.join(app.getPath('documents'), `Bar Narudzbe - kopija ${copy.savedAt.slice(0, 10)}.json`),
    });
    if (canceled) return false;
    await fs.writeFile(filePath, JSON.stringify(copy, null, 1), { mode: 0o600 });
    return true;
  },
  async restoreBackup() {
    const file = await openFile('Odaberite sigurnosnu kopiju', [{ name: 'Sigurnosna kopija', extensions: ['json'] }]);
    if (!file) return null;
    let copy;
    try { copy = JSON.parse(file.toString('utf8')); } catch { throw new UserError('Ova datoteka nije ispravna sigurnosna kopija.'); }
    return store.restore(copy);
  },
  async updateSettings(p) {
    const changed = store.updateSettings(p);
    if (changed.mode === 'wifi' && store.data.settings.publicUrl) await unpublish().catch(console.error);
    if ('port' in changed || 'mode' in changed || 'lanAddress' in changed) await requestSync();
    if ('port' in changed || 'mode' in changed) checkOnline();
    return state();
  },
  qr: (p) => dataUrl(tableUrl(p.id).url),
  openGuestPage: (p) => shell.openExternal(tableUrl(p.id).url),
  acceptAddress: () => { store.updateSettings({ printedBase: '' }); },
  saveCodes: ({ id }) => {
    const cards = cardsFor(id);
    return savePdf(id, cards, 'QR kodovi', () => sheetPdf(BrowserWindow, codesPage(), store.data.settings.barName, cards));
  },
  async printers() {
    return (await win.webContents.getPrintersAsync()).map(({ name, displayName }) => ({ name, label: displayName || name }));
  },
  // For the bar's small receipt printer. Without a printer it saves a file to print from another computer.
  async printSlips({ id, printer, paper, slipNames }) {
    const cards = cardsFor(id);
    store.updateSettings({ printer, paper, slipNames });
    const options = { printer, paper, names: slipNames };
    if (!printer) return savePdf(id, cards, 'QR listići', () => slipsPdf(BrowserWindow, codesPage(), cards, options));
    if (!(await win.webContents.getPrintersAsync()).some((p) => p.name === printer)) throw new UserError('Taj printer više nije dostupan.');
    if (printing) throw new UserError('Ispis je već u tijeku.');
    const base = connection.base;
    printing = true;
    try { await printSlips(BrowserWindow, codesPage(), cards, options); } finally { printing = false; }
    store.updateSettings({ printedBase: base });
    return true;
  },
  goOnline,
  cancelOnline: () => { turningOn?.abort(); },
  async goOffline() {
    const { publicUrl } = store.data.settings;
    store.updateSettings({ publicUrl: '' });
    try { await unpublish(); } catch (err) {
      store.updateSettings({ publicUrl }); // still reachable, so keep saying so
      throw err;
    }
    setOnline({ reach: 'unknown', problem: '', expires: null });
    await requestSync();
  },
  downloadTailscale: () => shell.openExternal(lightDuty ? DOWNLOAD_WINDOWS_7 : DOWNLOAD_PAGE),
};

ipcMain.handle('bar:call', async (event, action, payload) => {
  const trusted = win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
    && event.senderFrame.url.split(/[?#]/)[0] === ADMIN_URL;
  if (!trusted || !Object.hasOwn(ACTIONS, action)) return { error: 'Nije dopušteno.' };
  try {
    return { value: await ACTIONS[action](payload ?? {}) };
  } catch (err) {
    if (err instanceof UserError) return { error: err.message };
    console.error(`${action} failed:`, err);
    return { error: `Nije uspjelo: ${err.message}` };
  }
});

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 960, minHeight: 640,
    backgroundColor: store.data.settings.colors.background || '#0a1a20', title: 'Bar Narudžbe',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,
      spellcheck: false, devTools: !app.isPackaged, backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.maximize();
  win.loadFile(ADMIN_PAGE);
  win.on('focus', () => {
    win.flashFrame(false);
    if (isSeen()) alerts.dismiss();
  });
  win.on('closed', () => alerts.closeAll()); // or the app would stay open behind them
  win.on('close', (event) => {
    const open = store.openOrders().length;
    if (!open) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Ostavi otvoreno', 'Ipak zatvori'], defaultId: 0, cancelId: 0,
      message: `Narudžbe na čekanju: ${open}`,
      detail: 'Dok je aplikacija zatvorena, gosti ne mogu naručivati. Narudžbe na čekanju ostaju spremljene.',
    });
    if (choice === 0) event.preventDefault();
  });
}

// As early as possible: otherwise a spelling dictionary is downloaded from Google at every start.
app.on('session-created', (created) => {
  created.setSpellCheckerLanguages([]);
  created.setSpellCheckerEnabled(false);
});
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  if (app.isPackaged && process.platform !== 'darwin') Menu.setApplicationMenu(null);
  store = new Store(path.join(app.getPath('userData'), 'bar.json'));
  alerts = new Alerts({ settings: () => store.data.settings, isSeen, openOrders });
  createWindow();
  if (store.startedFresh) {
    dialog.showMessageBox(win, {
      type: 'warning', message: 'Spremljene podatke nije moguće pročitati.',
      detail: `Aplikacija je pokrenuta bez podataka. Oštećene datoteke sačuvane su u mapi ${app.getPath('userData')}.`,
    });
  }
  store.on('change', (kind, result) => {
    pushState();
    if (kind !== 'orders' && kind !== 'placed') return;
    alerts.keepOnly(new Set(store.openOrders().map((o) => o.id)));
    if (kind !== 'placed') return;
    alerts.notify({ ...result, floor: floorOf(result.floorId) });
    if (!win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
  });
  powerSaveBlocker.start('prevent-app-suspension'); // a sleeping computer can't take orders
  await requestSync();
  setInterval(requestSync, 15_000);
  checkOnline();
  setInterval(checkOnline, 20_000);
  setInterval(() => store.purge(), 3600_000);
}).catch((err) => {
  dialog.showErrorBox('Bar Narudžbe nije moguće pokrenuti', String(err && err.message));
  app.exit(1);
});
