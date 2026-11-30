// Unit checks for the Workspace view's rename / edit-value / sort logic. Run: npm run test:unit
import * as assert from 'assert';
import { renameError, sortVars, valueToExpression, varNameError } from '../src/workspaceEdit';

// Identifier rules
for (const ok of ['a', 'x1', '_t', 'A_b_9']) { assert.strictEqual(varNameError(ok), undefined, ok); }
for (const bad of ['', '1a', 'a b', 'a-b', 'for', 'end', 'endif', 'function', 'ä', 'x'.repeat(64)]) {
  assert.ok(varNameError(bad), `rejects ${JSON.stringify(bad)}`);
}
assert.strictEqual(varNameError('x'.repeat(63)), undefined);
assert.strictEqual(renameError('a', 'a', ['a', 'b']), undefined);   // unchanged name is not a clash
assert.strictEqual(renameError('a', 'c', ['a', 'b']), undefined);
assert.match(renameError('a', 'b', ['a', 'b'])!, /already exists/);
assert.ok(renameError('a', 'if', ['a']));

// Prefill
const v = (value: string, size: string, cls: string) => valueToExpression({ value, size, cls });
assert.strictEqual(v('42', '1x1', 'double'), '42');
assert.strictEqual(v('[1 2 3]', '1x3', 'double'), '[1 2 3]');
assert.strictEqual(v('true', '1x1', 'logical'), 'true');
assert.strictEqual(v('int8([1 2])', '1x2', 'int8'), 'int8([1 2])');
assert.strictEqual(v('"hi"', '1x2', 'char'), '"hi"');
assert.strictEqual(v('""', '0x0', 'char'), '""');
assert.strictEqual(v('"a\\nb"', '1x4', 'char'), '');             // backslash would change meaning
assert.strictEqual(v('"say "x""', '1x7', 'char'), '');
assert.strictEqual(v('"abc"', '2x3', 'char'), '');               // not shown as a row
assert.strictEqual(v('[](0x0)', '0x0', 'double'), '[]');
assert.strictEqual(v('[](0x3)', '0x3', 'double'), '');
assert.strictEqual(v('10x10x2 double', '10x10x2', 'double'), '');
assert.strictEqual(v('@(x) x + 1', '1x1', 'function_handle'), '@(x) x + 1');
assert.strictEqual(v('sin', '1x1', 'function_handle'), '');
assert.strictEqual(v('1x1 struct', '1x1', 'struct'), '');
assert.strictEqual(v('[' + '1 '.repeat(150) + ']', '1x150', 'double'), '');  // too long

// Sort
const vars = [
  { name: 'b', size: '1x1', cls: 'double' }, { name: 'A', size: '3x3', cls: 'double' },
  { name: 'c', size: '1x5', cls: 'char' }, { name: 'd', size: '5x1', cls: 'cell' }, { name: 'e', size: '1x1', cls: 'cell' },
];
const names = (k: any, d = false) => sortVars(vars, k, d).map(x => x.name).join('');
assert.strictEqual(names('none'), 'bAcde');
assert.strictEqual(names('none', true), 'bAcde');
assert.strictEqual(names('name'), 'Abcde');
assert.strictEqual(names('name', true), 'edcbA');
assert.strictEqual(names('class'), 'decAb');       // cell (d, e), char, double (A, b)
assert.strictEqual(names('size'), 'becdA');        // 1 element, then 1x5 before 5x1, then 9 elements
assert.strictEqual(names('size', true), 'Adceb');
assert.deepStrictEqual(vars.map(x => x.name), ['b', 'A', 'c', 'd', 'e']);  // input untouched
console.log('workspaceEdit.test: ok');
