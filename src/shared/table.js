'use strict';
/* Reads a price list exported from a register or copied from Excel. Used by the waiter's window and the tests. */

// Rows of cells from text separated by tabs, semicolons or commas, with optional "quoted" cells.
function parseTable(text) {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^sep=.\n/i, '');
  const sample = clean.split('\n').slice(0, 20);
  // Quoted parts may contain separators of their own, so they don't count.
  const count = (sep) => sample.filter((line) => line.replace(/"[^"]*"/g, '').includes(sep)).length;
  const separator = ['\t', ';', ','].reduce((best, sep) => (count(sep) > count(best) ? sep : best));
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endCell = () => { row.push(cell.trim()); cell = ''; };
  const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = []; };
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (clean[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === separator) endCell();
    else if (c === '\n') endRow();
    else cell += c;
  }
  endRow();
  return rows;
}

// Hundredths, or null when the cell is not a price: "3,50 €", "1.234,50", "EUR 3.5".
function readPrice(cell) {
  let s = String(cell ?? '').replace(/€|kn|eur|hrk/gi, '').replace(/[\s\u00a0]/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const decimal = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  if (decimal >= 0) {
    const mark = s[decimal];
    const both = s.includes(',') && s.includes('.');
    const repeated = s.indexOf(mark) !== decimal;
    // 1.234 and 1.234.567 use the mark for thousands; 3.500 as a lone price stays ambiguous, read it as 3.50.
    if (repeated && !both) s = s.replaceAll(mark, '');
    else s = `${s.slice(0, decimal).replace(/[.,]/g, '')}.${s.slice(decimal + 1)}`;
  }
  const value = Math.round(Number(s) * 100);
  return Number.isSafeInteger(value) && value <= 100_000_000 ? value : null;
}

const HEADINGS = {
  // Checked in this order, so "Prodajna cijena" beats "Nabavna cijena" and "Naziv artikla" beats "Šifra artikla".
  price: [/prodajna|maloprod|\bmpc\b/, /^(?!.*(nabav|\bvpc\b|velepr)).*(cijena|price)/, /iznos/],
  category: [/grupa|kategorija|vrsta|skupina|category|group/],
  name: [/naziv|^ime|^name|product/, /^(?!.*([šs]ifra|kod|code)).*(artikl|proizvod|item)/],
  description: [/opis|napomena|description/],
};

// Which column holds what (-1: none), and whether the first row is a heading.
function guessColumns(rows) {
  const columns = { name: -1, price: -1, category: -1, description: -1 };
  if (!rows.length) return { header: false, columns };
  const first = rows[0].map((c) => c.toLowerCase());
  const taken = () => Object.values(columns);
  for (const [field, patterns] of Object.entries(HEADINGS)) {
    for (const pattern of patterns) {
      const at = first.findIndex((c, i) => pattern.test(c) && !taken().includes(i));
      if (at >= 0) { columns[field] = at; break; }
    }
  }
  const header = (columns.name >= 0 || columns.price >= 0) && !rows[0].some((c) => readPrice(c) !== null);
  if (!header) for (const field of Object.keys(columns)) columns[field] = -1;
  const body = rows.slice(header ? 1 : 0, 60);
  const width = Math.max(...rows.slice(0, 60).map((r) => r.length));
  const share = (i, test) => body.filter((r) => test(r[i] ?? '')).length / (body.length || 1);
  const all = Array.from({ length: width }, (_, i) => i);
  if (columns.price < 0) {
    const priced = all.filter((i) => !taken().includes(i) && share(i, (c) => readPrice(c) !== null) > 0.6);
    // Codes are whole numbers; prices usually have decimals.
    columns.price = priced.find((i) => share(i, (c) => /[.,]\d{1,2}\D*$/.test(c)) > 0.5) ?? priced.at(-1) ?? -1;
  }
  if (columns.name < 0) {
    const words = all.filter((i) => !taken().includes(i) && share(i, (c) => /\p{L}{2}/u.test(c)) > 0.6);
    // Names differ from row to row; groups repeat.
    const variety = (i) => new Set(body.map((r) => r[i])).size;
    columns.name = words.sort((a, b) => variety(b) - variety(a) || a - b)[0] ?? -1;
  }
  return { header, columns };
}

function toItems(rows, header, columns) {
  const at = (row, i) => (i >= 0 ? row[i] ?? '' : '');
  const items = [];
  let skipped = 0;
  for (const row of rows.slice(header ? 1 : 0)) {
    const name = at(row, columns.name).slice(0, 60).trim();
    const price = readPrice(at(row, columns.price));
    if (!name || price === null) { skipped++; continue; }
    items.push({ name, price, category: at(row, columns.category).slice(0, 30).trim(), description: at(row, columns.description).slice(0, 160).trim() });
  }
  return { items, skipped };
}

if (typeof module !== 'undefined') module.exports = { parseTable, readPrice, guessColumns, toItems };
