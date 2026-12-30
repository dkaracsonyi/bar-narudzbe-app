'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const QRCode = require('qrcode');
const { UserError } = require('./validate');

const svg = (url) => QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
const dataUrl = async (url) => `data:image/svg+xml;base64,${Buffer.from(await svg(url)).toString('base64')}`;
const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const font = (name) => pathToFileURL(path.join(__dirname, '..', 'shared', name)).href;
const FONTS = `
    @font-face{font-family:F;src:url("${font('font-latin-ext.woff2')}");font-weight:400 700;unicode-range:U+0100-02FF,U+1E00-1EFF}
    @font-face{font-family:F;src:url("${font('font-latin.woff2')}");font-weight:400 700;unicode-range:U+0000-00FF,U+2000-206F,U+20AC}`;

async function sheetHtml(barName, cards) {
  const parts = await Promise.all(cards.map(async ({ name, url }) => `
    <section><p>${escape(barName)}</p><h1>${escape(name)}</h1>${await svg(url)}<p>Skenirajte za cjenik i narudžbu</p></section>`));
  return `<!doctype html><html lang="hr"><meta charset="utf-8"><title>QR kodovi</title><style>${FONTS}
    @page{size:A4;margin:12mm}*{margin:0;box-sizing:border-box}
    body{font-family:F,system-ui,sans-serif;color:#10231d;display:grid;grid-template-columns:1fr 1fr}
    section{height:90mm;padding:5mm;text-align:center;border:.3mm dashed #a9b5af;break-inside:avoid;overflow:hidden}
    h1{font-size:20pt;line-height:1.15;overflow-wrap:anywhere}svg{width:54mm;height:54mm}p{font-size:10.5pt}</style>${parts.join('')}`;
}

// Rolls for receipt printers, in millimetres. The print head is narrower than the paper (72 and 48 mm), so the
// code stays well inside. Slips are taller than wide, or some drivers would turn them on their side.
const PAPERS = { 80: { height: 84, code: 60, text: 23, name: 12 }, 58: { height: 61, code: 42, text: 16, name: 10 } };

// One slip per table: only the code and “Naruči online”, plus the table's name when asked for.
async function slipsHtml(cards, paper, names) {
  const p = PAPERS[paper];
  const parts = await Promise.all(cards.map(async ({ name, url }) => `<section>${await svg(url)}<h1>Naruči online</h1>${names ? `<p>${escape(name)}</p>` : ''}</section>`));
  return `<!doctype html><html lang="hr"><meta charset="utf-8"><title>QR kodovi</title><style>${FONTS}
    @page{size:${paper}mm ${p.height}mm;margin:0}*{margin:0;box-sizing:border-box}
    body{font-family:F,system-ui,sans-serif;color:#000;width:${paper}mm}
    section{height:${p.height - 0.5}mm;padding-top:1mm;text-align:center;overflow:hidden;break-inside:avoid}section+section{break-before:page}
    svg{display:block;margin:auto;width:${p.code}mm;height:${p.code}mm}h1{font-size:${p.text}pt;font-weight:700;line-height:1.1}
    p{font-size:${p.name}pt;line-height:1.3;padding:0 6mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style>${parts.join('')}`;
}

// Lays a page out in a hidden window (scripts off) and hands it to `use`.
async function withPage(BrowserWindow, tmpFile, html, use) {
  await fs.writeFile(tmpFile, html, { mode: 0o600 });
  const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, spellcheck: false } });
  try {
    await page.loadFile(tmpFile);
    return await use(page.webContents);
  } finally {
    page.destroy();
    await fs.rm(tmpFile, { force: true });
  }
}

const toPdf = (contents) => contents.printToPDF({ preferCSSPageSize: true, printBackground: true });
const sheetPdf = async (BrowserWindow, tmpFile, barName, cards) => withPage(BrowserWindow, tmpFile, await sheetHtml(barName, cards), toPdf);
const slipsPdf = async (BrowserWindow, tmpFile, cards, { paper, names }) => withPage(BrowserWindow, tmpFile, await slipsHtml(cards, paper, names), toPdf);

// Every slip is its own print job, so that a printer with a cutter cuts after each one.
async function printSlips(BrowserWindow, tmpFile, cards, { printer, paper, names }) {
  for (const [i, card] of cards.entries()) {
    const problem = await withPage(BrowserWindow, tmpFile, await slipsHtml([card], paper, names), (contents) => new Promise((resolve) => {
      const timer = setTimeout(resolve, 60_000, 'no answer');
      contents.print({
        silent: true, deviceName: printer, color: false, printBackground: true, margins: { marginType: 'none' },
        pageSize: { width: paper * 1000, height: PAPERS[paper].height * 1000 },
      }, (ok, reason) => { clearTimeout(timer); resolve(ok ? '' : reason || 'failed'); });
    }));
    if (problem) {
      console.error('print:', problem);
      throw new UserError(`Ispis nije uspio${i ? ` nakon ${i}. listića (zadnji je „${cards[i - 1].name}“)` : ''}. Provjerite je li printer uključen i ima li papira.`);
    }
  }
}

module.exports = { dataUrl, sheetPdf, slipsPdf, printSlips, slipsHtml };
