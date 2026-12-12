'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const H1_DIR = path.resolve(__dirname, '../.cache/quiet-anchor/h1/aligned-v1');

function readAlignedH1(pair, loadFrom, directory = H1_DIR) {
  if (!/^[A-Z]{6}$/.test(pair)) throw Error('Invalid currency pair');
  const start = Date.parse(loadFrom + 'T00:00:00Z') / 1000;
  if (!Number.isFinite(start)) throw Error('Invalid start date');
  const file = path.join(directory, pair + '-20140101-20261106.csv.gz');
  if (!fs.existsSync(file)) {
    throw Error('Missing aligned H1 for ' + pair + '. Run python scripts/aatas_histdata_h1.py');
  }
  const data = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
  const bars = [];
  let last = -Infinity;
  for (const line of data.split(/\r?\n/)) {
    if (!line) continue;
    const [iso, ...fields] = line.split(',');
    const t = Date.parse(iso) / 1000;
    const [o, h, l, c] = fields.map(Number);
    if (!iso.endsWith('+00:00') || !Number.isFinite(t) || t % 3600 || t <= last ||
        fields.length !== 4 || ![o, h, l, c].every(Number.isFinite) ||
        !(l > 0 && l <= Math.min(o, c) && Math.max(o, c) <= h)) {
      throw Error('Invalid H1 candle for ' + pair + ' at ' + iso);
    }
    last = t;
    if (t >= start) bars.push({ t, o, h, l, c });
  }
  if (!bars.length) throw Error('No aligned H1 data for ' + pair + ' from ' + loadFrom);
  return bars;
}

module.exports = { readAlignedH1 };
