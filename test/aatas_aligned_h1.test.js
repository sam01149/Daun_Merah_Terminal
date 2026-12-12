'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { readAlignedH1 } = require('../scripts/aatas_aligned_h1.cjs');

test('aligned H1 reads only the designated snapshot and rejects conflicting bars', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aatas-h1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const load = () => readAlignedH1('EURUSD', '2020-10-26', dir);
  const row = '2020-10-26T00:00:00+00:00,4,6,3,5\n';
  fs.writeFileSync(path.join(dir, 'EURUSD-old.csv.gz'), zlib.gzipSync(row));
  assert.throws(load, /Missing aligned/);
  const save = text => fs.writeFileSync(path.join(dir, 'EURUSD-20140101-20261106.csv.gz'), zlib.gzipSync(text));
  save('2020-10-25T23:00:00+00:00,3,4,2,3\n' + row);
  assert.deepEqual(load(), [{ t: Date.UTC(2020, 9, 26) / 1000, o: 4, h: 6, l: 3, c: 5 }]);
  for (const bad of [row + row, row.replace(',6,', ',1,'), row.replace('T00:00', 'T00:01')]) {
    save(bad);
    assert.throws(load, /Invalid H1/);
  }
});
