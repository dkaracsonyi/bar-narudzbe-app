'use strict';
/*
 * Gets the waiter's attention for a new order, whatever program is on screen.
 * The notification is our own window: Windows can silence its built-in ones without telling anyone.
 */
const path = require('node:path');
const { BrowserWindow, ipcMain, screen, systemPreferences } = require('electron');

const PAGES = path.join(__dirname, '..', 'alerts');
const CARD = { width: 400, height: 250, margin: 18 };
const FLASH_MS = 3300;
const locked = { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false };

class Alerts {
  // isSeen: whether the waiter is already looking at the orders.
  constructor({ settings, isSeen, openOrders }) {
    Object.assign(this, { settings, isSeen, openOrders, card: null, waiting: [], flashes: [] });
    ipcMain.handle('alert:open', (event) => {
      if (event.sender !== this.card?.webContents) return;
      this.dismiss();
      this.openOrders();
    });
    ipcMain.handle('alert:ready', (event) => (event.sender === this.card?.webContents ? this.#summary() : null));
  }

  notify(order, { test = false } = {}) {
    const { flash, popup } = this.settings();
    if (flash) this.flash();
    if (popup && (test || !this.isSeen())) {
      this.waiting.push(order);
      this.#showCard();
    }
  }

  // Orders finished elsewhere no longer need attention.
  keepOnly(openIds) {
    if (!this.waiting.length) return;
    const left = this.waiting.filter((o) => o.test || openIds.has(o.id));
    if (left.length === this.waiting.length) return;
    this.waiting = left;
    if (left.length) this.card?.webContents.send('alert:show', this.#summary()); else this.dismiss();
  }

  dismiss() {
    this.waiting = [];
    this.card?.destroy();
    this.card = null;
  }

  #summary() {
    const latest = this.waiting.at(-1);
    return latest && {
      count: this.waiting.length, table: latest.tableName, customer: latest.customer, payment: latest.payment,
      floor: latest.floor || null, colors: this.settings().colors,
      kind: latest.kind || 'order', note: latest.note || '',
      items: latest.items.map(({ quantity, name }) => ({ quantity, name })),
    };
  }

  #showCard() {
    if (this.card) {
      this.card.webContents.send('alert:show', this.#summary());
      this.card.moveTop();
      return;
    }
    const area = screen.getPrimaryDisplay().workArea;
    const card = new BrowserWindow({
      width: CARD.width, height: CARD.height,
      x: area.x + area.width - CARD.width - CARD.margin, y: area.y + area.height - CARD.height - CARD.margin,
      frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, show: false, backgroundColor: this.settings().colors.background || '#16303f', title: 'Nova narudžba',
      webPreferences: { ...locked, preload: path.join(PAGES, 'preload.js'), backgroundThrottling: false },
    });
    this.card = card;
    card.setAlwaysOnTop(true, 'screen-saver');
    // Shown without taking over the keyboard from whatever the waiter is typing in.
    card.once('ready-to-show', () => { if (!card.isDestroyed()) card.showInactive(); });
    card.on('closed', () => { if (this.card === card) { this.card = null; this.waiting = []; } });
    card.loadFile(path.join(PAGES, 'card.html'));
  }

  // Three slow pulses on every screen. Clicks pass straight through to the program below.
  flash() {
    if (this.flashes.length) return;
    const { flash: color } = this.settings().colors;
    // Windows 7 can only show a see-through page while Aero is on; without it, fade a plain window instead.
    if (systemPreferences.isAeroGlassEnabled?.() === false) { this.#plainFlash(color || '#f2b632'); return; }
    this.flashes = screen.getAllDisplays().map(({ bounds }) => {
      const win = new BrowserWindow({
        ...bounds, frame: false, transparent: true, hasShadow: false, resizable: false, focusable: false,
        skipTaskbar: true, show: false, title: 'Bljesak', webPreferences: { ...locked, javascript: false },
      });
      win.setIgnoreMouseEvents(true);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
      if (color) win.webContents.once('dom-ready', () => { win.webContents.insertCSS(`:root { --flash: ${color} !important; --flash-rgb: ${[1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).join(' ')} !important; }`).catch(console.error); });
      win.loadFile(path.join(PAGES, 'flash.html'));
      return win;
    });
    setTimeout(() => this.#endFlash(), FLASH_MS);
  }

  #plainFlash(color) {
    this.flashes = screen.getAllDisplays().map(({ bounds }) => {
      const win = new BrowserWindow({
        ...bounds, frame: false, hasShadow: false, resizable: false, focusable: false, skipTaskbar: true, show: false,
        title: 'Bljesak', backgroundColor: color, opacity: 0, webPreferences: { ...locked, javascript: false },
      });
      win.setIgnoreMouseEvents(true);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.showInactive();
      return win;
    });
    const start = Date.now();
    const timer = setInterval(() => {
      const t = (Date.now() - start) / 1000;
      if (t >= 3 || !this.flashes.length) { clearInterval(timer); this.#endFlash(); return; }
      for (const win of this.flashes) if (!win.isDestroyed()) win.setOpacity(0.6 * Math.sin((t % 1) * Math.PI));
    }, 40);
  }

  #endFlash() {
    for (const win of this.flashes) if (!win.isDestroyed()) win.destroy();
    this.flashes = [];
  }

  closeAll() {
    this.dismiss();
    this.#endFlash();
  }
}

module.exports = { Alerts };
