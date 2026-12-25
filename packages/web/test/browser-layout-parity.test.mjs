// The shared layout reference (adapters/flutter/test/fixtures/dimensions.json) holds the place and size of every component of
// 39 layouts. Here the web renderer has to give them in a real browser; the Flutter widgets are checked against the same file.
// After a layout was added or changed on purpose, `node scripts/layout-reference.mjs --write` records the browser's rectangles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserBinary, layoutDifferences, measureLayouts, readReference } from '../../../scripts/layout-reference.mjs';

const enabled = process.env.APP_MIXER_TEST_BROWSER === '1';

test(
  'the web renderer lays out the shared layout reference as recorded in a real browser',
  { skip: !enabled ? 'set APP_MIXER_TEST_BROWSER=1 to run in a real browser' : browserBinary ? false : 'no Chrome or Edge found; set CHROME_BIN', timeout: 120000 },
  async () => {
    const reference = readReference();
    assert.deepEqual(layoutDifferences(reference, await measureLayouts(reference)), []);
  }
);

test('the layout reference records every component of every layout, and a component that moves is noticed', () => {
  const { cases } = readReference();
  assert.ok(cases.length >= 39, `${cases.length} layouts`);
  for (const { name, components, rects } of cases) assert.deepEqual(Object.keys(rects).sort(), components.map(item => item.id).sort(), name);
  const recorded = { cases: [{ name: 'pair', rects: { a: [0, 0, 48, 24], b: [48, 0, 48, 24] } }] };
  assert.deepEqual(layoutDifferences(recorded, { pair: { a: [0, 0, 48.02, 24], b: [48.02, 0, 48, 24] } }), []);
  assert.deepEqual(layoutDifferences(recorded, { pair: { a: [0, 0, 160, 24], c: [160, 0, 48, 24] } }), [
    'pair: a is recorded at [0,0,48,24] and is at [0,0,160,24]',
    'pair: b is recorded at [48,0,48,24] and is at [undefined]',
    'pair: c is recorded at [undefined] and is at [160,0,48,24]'
  ]);
});
