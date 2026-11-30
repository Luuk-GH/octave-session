// Unit checks for the variable viewer's pure logic (decoding, number formats, pages, blocks, records).
// Run: npm run test:unit
import * as assert from 'assert';
import { chooseFormat, decodeBase64, decodeDoubles, formatComplex, formatNumber, fullValue, newStats, addToStats, charCell } from '../src/variableViewer/format';
import {
  blockKey, blockQuery, blocksCovering, childBase, elementExpr, firstVisible, gridShape, metaQuery, pageCount,
  pageFromSubs, pageLabel, pageSubs, parseBlock, parseMeta, scrollFor,
} from '../src/variableViewer/model';
import { VarMeta } from '../src/variableViewer/protocol';

// ---------- base64 / float64 decoding (strings as written by Octave's base64_encode) ----------
assert.deepStrictEqual([...decodeDoubles('AAAAAAAA8D8AAAAAAAD4fwAAAAAAAPD/AAAAAAAA4D8=')].map(String), ['1', 'NaN', '-Infinity', '0.5']);
const xs = [0, -0, 1 / 3, -2.5e-300, 1.7976931348623157e308, 5e-324, Math.PI * 1e9];
assert.deepStrictEqual([...decodeDoubles(Buffer.from(new Float64Array(xs).buffer).toString('base64'))], xs);
assert.ok(Object.is(decodeDoubles(Buffer.from(new Float64Array([-0]).buffer).toString('base64'))[0], -0));
assert.deepStrictEqual([...decodeBase64('aGk=')], [104, 105]);
assert.deepStrictEqual([...decodeBase64('aGVsbG8')], [...Buffer.from('hello')]);  // missing padding
assert.strictEqual(decodeDoubles('').length, 0);
// Large blocks decode quickly (100x40 doubles per block).
{
  const big = new Float64Array(200_000).map((_, i) => Math.sin(i) * 1e3);
  const b64 = Buffer.from(big.buffer).toString('base64');
  const t = Date.now();
  const back = decodeDoubles(b64);
  const ms = Date.now() - t;
  assert.strictEqual(back[12345], big[12345]);
  assert.ok(ms < 500, `decoding 200k doubles took ${ms} ms`);
}

// ---------- number formats ----------
const fmt = (vals: number[], intClass = false) => {
  const s = newStats();
  vals.forEach(v => addToStats(s, v));
  const f = chooseFormat(s, intClass);
  return vals.map(v => formatNumber(v, f));
};
assert.deepStrictEqual(fmt([1, 2, -30]), ['1', '2', '-30']);
assert.deepStrictEqual(fmt([Math.PI, 2]), ['3.1416', '2.0000']);
assert.deepStrictEqual(fmt([12.3456, 1]), ['12.346', '1.000']);
assert.deepStrictEqual(fmt([1234.5678]), ['1234.6']);
assert.deepStrictEqual(fmt([12345.678]), ['12345.7']);
assert.deepStrictEqual(fmt([123456.7, 1.5]), ['1.2346e+05', '1.5000e+00']);
assert.deepStrictEqual(fmt([0.5, 0.25]), ['0.5000', '0.2500']);
assert.deepStrictEqual(fmt([1e-7]), ['1.0000e-07']);
assert.deepStrictEqual(fmt([1, 1e-6 + 1e-9]), ['1.0000e+00', '1.0010e-06']);  // widely spread: exponent form
assert.deepStrictEqual(fmt([NaN, Infinity, -Infinity, 1.5]), ['NaN', 'Inf', '-Inf', '1.5000']);
assert.deepStrictEqual(fmt([NaN, 3]), ['NaN', '3']);
assert.deepStrictEqual(fmt([1e12, 3]), ['1.0000e+12', '3.0000e+00']);  // big whole numbers
assert.deepStrictEqual(fmt([127, -128], true), ['127', '-128']);
assert.deepStrictEqual(fmt([0, 0]), ['0', '0']);
assert.strictEqual(formatNumber(1e300, { kind: 'exp' }), '1.0000e+300');
const cf = chooseFormat((() => { const s = newStats(); [1, 2, 3, -4].forEach(v => addToStats(s, v)); return s; })());
assert.strictEqual(formatComplex(1, 2, cf), '1 + 2i');
assert.strictEqual(formatComplex(3, -4, cf), '3 - 4i');
assert.strictEqual(formatComplex(0.5, -0.25, { kind: 'fixed', decimals: 4 }), '0.5000 - 0.2500i');
assert.strictEqual(formatComplex(NaN, Infinity, cf), 'NaN + Infi');
assert.strictEqual(fullValue(0.1), '0.1');
assert.strictEqual(fullValue(1 / 3), '0.3333333333333333');
assert.strictEqual(fullValue(-Infinity), '-Inf');
assert.strictEqual(fullValue(3, -4), '3-4i');
assert.strictEqual(charCell(65), 'A');
assert.strictEqual(charCell(10), '\\n');
assert.strictEqual(charCell(1), '\\x01');

// ---------- pages ----------
assert.strictEqual(pageCount([2, 3]), 1);
assert.strictEqual(pageCount([2, 3, 4, 5]), 20);
assert.deepStrictEqual(pageSubs([2, 3, 4, 5], 1), [1, 1]);
assert.deepStrictEqual(pageSubs([2, 3, 4, 5], 7), [3, 2]);  // Octave: A(:,:,7) == A(:,:,3,2)
assert.deepStrictEqual(pageSubs([2, 3, 4, 5], 20), [4, 5]);
for (let p = 1; p <= 20; p++) { assert.strictEqual(pageFromSubs([2, 3, 4, 5], pageSubs([2, 3, 4, 5], p)), p); }
assert.strictEqual(pageFromSubs([2, 3, 4], [99]), 4);  // clamped
assert.strictEqual(pageFromSubs([2, 3, 4], [0]), 1);
assert.strictEqual(pageLabel([2, 3, 4], 3), '(:,:,3)');
assert.strictEqual(pageLabel([2, 3, 4, 5], 7), '(:,:,3,2)');
assert.strictEqual(pageLabel([2, 3], 1), '');

// ---------- blocks ----------
const NB = { rows: 100, cols: 40 };
assert.deepStrictEqual(blocksCovering(1, 30, 1, 10, 3, 4, NB), [{ r0: 1, c0: 1, nr: 3, nc: 4 }]);
assert.deepStrictEqual(blocksCovering(95, 105, 39, 41, 2000, 2000, NB), [
  { r0: 1, c0: 1, nr: 100, nc: 40 }, { r0: 1, c0: 41, nr: 100, nc: 40 },
  { r0: 101, c0: 1, nr: 100, nc: 40 }, { r0: 101, c0: 41, nr: 100, nc: 40 }]);
assert.deepStrictEqual(blocksCovering(1990, 2100, 1990, 2100, 2000, 2000, NB), [{ r0: 1901, c0: 1961, nr: 100, nc: 40 }]);
assert.deepStrictEqual(blocksCovering(-5, 0, 1, 5, 10, 10, NB), []);
assert.deepStrictEqual(blocksCovering(1, 5, 1, 5, 0, 3, NB), []);
assert.strictEqual(blockKey(1, 1, 1, NB), '1:0:0');
assert.strictEqual(blockKey(2, 101, 40, NB), '2:1:0');
assert.strictEqual(blockKey(2, 100, 41, NB), '2:0:1');
assert.strictEqual(blockQuery("a'b", 3, [{ r0: 1, c0: 41, nr: 100, nc: 40 }, { r0: 101, c0: 1, nr: 7, nc: 2 }]),
  `__vsc_view__('a''b', "block", 3, [1 100 41 80;101 107 1 2]);`);
assert.strictEqual(metaQuery('s.x', NB, { rows: 40, cols: 10 }), `__vsc_view__('s.x', "meta", [100 40], [40 10]);`);

// ---------- scrolling (scaled when the content would be taller than browsers allow) ----------
assert.strictEqual(firstVisible(0, 1000, 100, 10), 0);
assert.strictEqual(firstVisible(1000, 1000, 100, 10), 90);
assert.strictEqual(firstVisible(500, 1000, 100, 10), 45);
assert.strictEqual(firstVisible(10, 1000, 5, 10), 0);   // everything fits
assert.strictEqual(scrollFor(45, 1000, 100, 10), 500);
assert.strictEqual(scrollFor(1e9, 1000, 100, 10), 1000);
// Unscaled: one row per ROW_H pixels (maxScroll = rows*h + head - view, visible = (view - head)/h).
{
  const h = 22, head = 24, view = 600, rows = 2000;
  const maxScroll = rows * h + head - view, vis = (view - head) / h;
  assert.ok(Math.abs(firstVisible(22 * 1500, maxScroll, rows, vis) - 1500) < 1e-9);
}

// ---------- expressions for elements ----------
assert.strictEqual(childBase('a'), 'a');
assert.strictEqual(childBase('s.data{2}(1,:)'), 's.data{2}(1,:)');
assert.strictEqual(childBase('a + 1'), '(a + 1)');
const cellMeta = (dims: number[], cls = 'cell'): VarMeta => ({ kind: 'cells', cls, dims, complex: false, sparse: false, nnz: 0 });
assert.strictEqual(elementExpr('c', cellMeta([2, 3]), 2, 3, 1), 'c{2,3}');
assert.strictEqual(elementExpr('c', cellMeta([1, 5]), 1, 4, 1), 'c{4}');
assert.strictEqual(elementExpr('c', cellMeta([5, 1]), 4, 1, 1), 'c{4}');
assert.strictEqual(elementExpr('s.c', cellMeta([2, 2, 3]), 1, 2, 3), 's.c{1,2,3}');
assert.strictEqual(elementExpr('st', cellMeta([2, 2, 2, 2], 'struct'), 2, 1, 4), 'st(2,1,2,2)');
assert.strictEqual(elementExpr('st', cellMeta([1, 3], 'struct'), 1, 2, 1), 'st(2)');

// ---------- helper records ----------
const R = (...f: string[]) => f;
let m = parseMeta([R('META', 'grid', 'double', '3x4', '0', '0', '0'),
  R('B', '1', '1', '1', '3', '4', 'AAAAAAAA8D8=', '')], 'A');
assert.strictEqual(m.state, 'ok');
assert.deepStrictEqual(m.meta, { kind: 'grid', cls: 'double', dims: [3, 4], complex: false, sparse: false, nnz: 0 });
assert.deepStrictEqual(m.blocks, [{ page: 1, r0: 1, c0: 1, nr: 3, nc: 4, enc: 'f', re: 'AAAAAAAA8D8=', im: undefined }]);
assert.deepStrictEqual(gridShape(m.meta!), { rows: 3, cols: 4, pages: 1 });
m = parseMeta([R('META', 'struct', 'struct', '1x1', '0', '0', '0'), R('F', 'alpha', '1x1', 'double', '1'),
  R('F', 'data', '3x3', 'double', '3x3 double')], 's');
assert.deepStrictEqual(m.meta?.fields?.map(f => `${f.name}|${f.size}|${f.cls}|${f.value}|${f.expr}`),
  ['alpha|1x1|double|1|s.alpha', 'data|3x3|double|3x3 double|s.data']);
m = parseMeta([R('META', 'text', 'function_handle', '1x1', '0', '0', '0'), R('TEXT', '@(x) x .^ 2\n')], 'f');
assert.strictEqual(m.meta?.text, '@(x) x .^ 2\n');
m = parseMeta([R('META', 'list', 'double', '100000x100000', '0', '1', '12')], 'S');
assert.deepStrictEqual(gridShape(m.meta!), { rows: 12, cols: 3, pages: 1, colLabels: ['Row', 'Column', 'Value'] });
m = parseMeta([R('META', 'grid', 'double', '2x3x4', '1', '0', '0')], 'T');
assert.deepStrictEqual(gridShape(m.meta!), { rows: 2, cols: 3, pages: 4 });
assert.strictEqual(m.meta?.complex, true);
assert.deepStrictEqual(parseMeta([R('MISSING', '')], 'A'), { state: 'missing', blocks: [] });
assert.deepStrictEqual(parseMeta([R('ERR', 'index (5,_): out of bound 3')], 'A(5,:)'),
  { state: 'error', message: 'index (5,_): out of bound 3', blocks: [] });
assert.strictEqual(parseMeta([], 'A').state, 'error');
assert.deepStrictEqual(parseBlock(R('D', '1', '1', '1', '1', '2', '9223372036854775807,-5,')),
  { page: 1, r0: 1, c0: 1, nr: 1, nc: 2, enc: 'd', re: '9223372036854775807,-5,' });
assert.deepStrictEqual(parseBlock(R('S', '1', '1', '1', '2', '1', '1', '"two"')),
  { page: 1, r0: 1, c0: 1, nr: 2, nc: 1, enc: 's', strs: ['1', '"two"'] });
assert.deepStrictEqual(parseBlock(R('S', '1', '1', '1', '1', '2', '')),   // empty summaries keep their slots
  { page: 1, r0: 1, c0: 1, nr: 1, nc: 2, enc: 's', strs: ['', ''] });
assert.strictEqual(parseBlock(R('F', 'x')), undefined);

console.log('variable viewer unit tests passed');
