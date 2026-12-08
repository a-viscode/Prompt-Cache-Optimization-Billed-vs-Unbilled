#!/usr/bin/env node
/**
 * Reconcile billed cost against a no-cache counterfactual.
 *
 * Reads a billing export and reports, per currency:
 *   billed   — what the provider actually charged
 *   no-cache — the same tokens if every cache-hit token had been a miss
 *   saved    — the difference, and the ratio
 *
 * Totals are kept per currency and never added together. Adding 0.0188 USD to
 * 0.8269 CNY produces a number that is not money.
 *
 * Usage: node reconcile.mjs <file.csv>
 *
 * Expected columns (extra columns are ignored):
 *   currency, hit_tokens, miss_tokens, cost, hit_price, miss_price
 * `cost`, `hit_price` and `miss_price` are per-unit money; prices are per token,
 * matching provider exports that quote a price per token.
 */

import fs from 'node:fs';

const file = process.argv[2];
if (file === undefined) {
  console.error('usage: node reconcile.mjs <file.csv>');
  process.exit(2);
}

const required = ['currency', 'hit_tokens', 'miss_tokens', 'cost', 'hit_price', 'miss_price'];

const text = fs.readFileSync(file, 'utf8');
const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0);
if (lines.length < 2) {
  console.error('no data rows in ' + file);
  process.exit(1);
}

const header = parseLine(lines[0]).map(cell => cell.trim());
for (const column of required) {
  if (!header.includes(column)) {
    console.error(`missing column "${column}"; need ${required.join(', ')}`);
    process.exit(1);
  }
}
const at = (row, column) => row[header.indexOf(column)] ?? '';

/** Split one CSV line, honouring double-quoted cells. */
function parseLine(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (quoted) {
      if (ch === '"' && line[index + 1] === '"') { cell += '"'; index += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { cells.push(cell); cell = ''; continue; }
    cell += ch;
  }
  cells.push(cell);
  return cells;
}

const totals = new Map();
let skipped = 0;

for (let index = 1; index < lines.length; index += 1) {
  const row = parseLine(lines[index]);
  const currency = at(row, 'currency').trim();
  const cost = Number(at(row, 'cost'));
  const hit = Number(at(row, 'hit_tokens'));
  const missRate = Number(at(row, 'miss_price'));
  const hitRate = Number(at(row, 'hit_price'));

  const usable = currency.length > 0
    && Number.isFinite(cost) && cost >= 0
    && Number.isFinite(hit) && hit >= 0
    && Number.isFinite(missRate) && missRate >= 0
    && Number.isFinite(hitRate) && hitRate >= 0;

  if (!usable) { skipped += 1; continue; }

  let entry = totals.get(currency);
  if (entry === undefined) {
    entry = { currency, billed: 0, hitTokens: 0, noCache: 0, rows: 0 };
    totals.set(currency, entry);
  }

  // The counterfactual is the billed figure plus the discount that each cached
  // token received. Only the two cache rates are needed, so the arithmetic
  // cannot drift from the provider's own number.
  const discountPerHit = missRate - hitRate;
  entry.billed += cost;
  entry.hitTokens += hit;
  entry.noCache += cost + hit * discountPerHit;
  entry.rows += 1;
}

if (totals.size === 0) {
  console.error('no usable rows');
  process.exit(1);
}

const pad = (value, width) => String(value).padStart(width);
console.log('currency   rows        billed       no-cache        saved   ratio');
console.log('─'.repeat(66));
for (const entry of [...totals.values()].sort((a, b) => b.billed - a.billed)) {
  const saved = entry.noCache - entry.billed;
  const ratio = entry.noCache > 0 ? (saved / entry.noCache) * 100 : 0;
  console.log(
    pad(entry.currency, 8)
    + pad(entry.rows, 7)
    + pad(entry.billed.toFixed(6), 13)
    + pad(entry.noCache.toFixed(6), 14)
    + pad(saved.toFixed(6), 13)
    + pad(`${ratio.toFixed(1)}%`, 8),
  );
}
if (skipped > 0) console.log(`\n${skipped} row(s) skipped as unusable`);
console.log('\nEach currency is a separate wallet. Do not add the rows together.');
