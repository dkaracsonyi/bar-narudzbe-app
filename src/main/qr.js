'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const QRCode = require('qrcode');

const svg = (url) => QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
const dataUrl = async (url) => `data:image/svg+xml;base64,${Buffer.from(await svg(url)).toString('base64')}`;
const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function sheetHtml(barName, cards) {
  const font = (name) => pathToFileURL(path.join(__dirname, '..', 'shared', name)).href;
  const parts = await Promise.all(cards.map(async ({ name, url }) => `
    <section><p>${escape(barName)}</p><h1>${escape(name)}</h1>${await svg(url)}<p>Skenirajte za cjenik i narudžbu</p></section>`));
  return `<!doctype html><html lang="hr"><meta charset="utf-8"><title>QR kodovi</title><style>
    @font-face{font-family:F;src:url("${font('font-latin-ext.woff2')}");font-weight:400 700;unicode-range:U+0100-02FF,U+1E00-1EFF}
    @font-face{font-family:F;src:url("${font('font-latin.woff2')}");font-weight:400 700;unicode-range:U+0000-00FF,U+2000-206F,U+20AC}
    @page{size:A4;margin:12mm}*{margin:0;box-sizing:border-box}
    body{font-family:F,system-ui,sans-serif;color:#10231d;display:grid;grid-template-columns:1fr 1fr}
    section{height:90mm;padding:5mm;text-align:center;border:.3mm dashed #a9b5af;break-inside:avoid;overflow:hidden}
    h1{font-size:20pt;line-height:1.15;overflow-wrap:anywhere}svg{width:54mm;height:54mm}p{font-size:10.5pt}</style>${parts.join('')}`;
}

// Lay the cards out in a hidden window (scripts off) and return them as a PDF.
async function sheetPdf(BrowserWindow, tmpFile, barName, cards) {
  await fs.writeFile(tmpFile, await sheetHtml(barName, cards), { mode: 0o600 });
  const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, spellcheck: false } });
  try {
    await page.loadFile(tmpFile);
    return await page.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true });
  } finally {
    page.destroy();
    await fs.rm(tmpFile, { force: true });
  }
}

module.exports = { dataUrl, sheetPdf };
