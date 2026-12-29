'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseTable, readPrice, guessColumns, toItems } = require('../src/shared/table');
const read = (text) => { const rows = parseTable(text); const { header, columns } = guessColumns(rows); return toItems(rows, header, columns); };

test('prices are read in the usual ways of writing them', () => {
  for (const [text, value] of [['3,50', 350], ['3.5', 350], ['3,50 €', 350], ['EUR 12', 1200], ['1.234,50', 123450], ['1,234.50', 123450], ['1.000.000', 100000000], ['0', 0]]) assert.equal(readPrice(text), value, text);
  for (const text of ['', 'abc', '-3', '3,50 kom', null]) assert.equal(readPrice(text), null, String(text));
});

test('a register export: codes, two prices, groups and quotes', () => {
  const { items, skipped } = read('\uFEFF"Šifra artikla";"Naziv artikla";"Grupa";"Nabavna cijena";"Prodajna cijena"\r\n1001;"Ožujsko 0,5; točeno";Piva;1,20;3,50\r\n1002;"Kava ""Doppio""";Topli napitci;0,40;2,00\r\n;;;;\r\n1003;Bez cijene;Piva;;\r\n');
  assert.deepEqual(items.map((i) => [i.name, i.price, i.category]), [['Ožujsko 0,5; točeno', 350, 'Piva'], ['Kava "Doppio"', 200, 'Topli napitci']]);
  assert.equal(skipped, 1);
});

test('cells pasted from Excel without headings', () => {
  const { items } = read('101\tPiva\tOžujsko\t3,50\n102\tPiva\tKarlovačko\t3,60\n103\tVina\tGraševina\t4,00');
  assert.deepEqual(items.map((i) => [i.name, i.price]), [['Ožujsko', 350], ['Karlovačko', 360], ['Graševina', 400]]);
});

test('text that is not a list gives nothing instead of failing', () => {
  for (const text of ['', '\n\n', 'samo tekst', '"nezatvoren']) assert.equal(read(text).items.length, 0);
});
