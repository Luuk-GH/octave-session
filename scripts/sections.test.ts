// Unit checks for section detection. Run: npm run test:unit
import * as assert from 'assert';
import { nextSectionLine, previousSectionLine, sectionAt } from '../src/sections';
import { functionsFor, lateFunctionHint, scriptFunctions, scriptStem, sectionCode, TEMP_SCRIPT, TEMP_SCRIPT_PATH } from '../src/sectionCode';

const doc = [
  'a = 1;',          // 0  leading implicit section
  '',                // 1
  '%% Second',       // 2
  'b = 2;',          // 3
  '%%% not a marker',// 4
  '## Third',        // 5
  'c = 3;',          // 6
];

assert.deepStrictEqual(sectionAt(doc, 0), { start: 0, end: 1, title: '', index: 1 });
assert.deepStrictEqual(sectionAt(doc, 2), { start: 2, end: 4, title: 'Second', index: 2 });
assert.deepStrictEqual(sectionAt(doc, 4), { start: 2, end: 4, title: 'Second', index: 2 });
assert.deepStrictEqual(sectionAt(doc, 6), { start: 5, end: 6, title: 'Third', index: 3 });

const startsWithMarker = ['%% First', 'x = 1;', '  %% Second', 'y = 2;'];
assert.deepStrictEqual(sectionAt(startsWithMarker, 1), { start: 0, end: 1, title: 'First', index: 1 });
assert.deepStrictEqual(sectionAt(startsWithMarker, 3), { start: 2, end: 3, title: 'Second', index: 2 });

assert.deepStrictEqual(sectionAt(['x = 1;'], 0), { start: 0, end: 0, title: '', index: 1 });
assert.deepStrictEqual(sectionAt([''], 5), { start: 0, end: 0, title: '', index: 1 });

// Navigation: next/previous section start; undefined at the ends.
assert.strictEqual(nextSectionLine(doc, 0), 2);
assert.strictEqual(nextSectionLine(doc, 1), 2);
assert.strictEqual(nextSectionLine(doc, 2), 5);
assert.strictEqual(nextSectionLine(doc, 4), 5);
assert.strictEqual(nextSectionLine(doc, 6), undefined);
assert.strictEqual(previousSectionLine(doc, 6), 2);
assert.strictEqual(previousSectionLine(doc, 5), 2);
assert.strictEqual(previousSectionLine(doc, 3), 0);
assert.strictEqual(previousSectionLine(doc, 2), 0);
assert.strictEqual(previousSectionLine(doc, 0), undefined);
assert.strictEqual(nextSectionLine(startsWithMarker, 1), 2);
assert.strictEqual(previousSectionLine(startsWithMarker, 1), undefined);
assert.strictEqual(nextSectionLine(['x = 1;'], 0), undefined);

// ---- the temporary scripts of Run Section (sectionCode.ts) ----
const script = [
  '% demo',                  // 0
  'a = 1;',                  // 1
  '%% Two',                  // 2
  'b = twice(a)',            // 3
  'c = 2;',                  // 4
  '%% Functions',            // 5
  'function y = twice(x)',   // 6
  '  y = helper(x) * 2;',    // 7
  'end',                     // 8
  'function y = helper(x)',  // 9
  '  y = x;',                // 10
  'endfunction',             // 11
  'function unused()',       // 12
  'end',                     // 13
];
const part = (line: number, n = 1) => ({ line, text: script.slice(line, line + n).join('\n') });
assert.deepStrictEqual(scriptFunctions(script).map(f => [f.name, f.start, f.end]), [['twice', 6, 8], ['helper', 9, 11], ['unused', 12, 13]]);
const two = sectionCode(script, [part(2, 3)])!;
assert.deepStrictEqual(two.code.split('\n'), ['', '', ...script.slice(2, 5), '']);   // own line numbers
assert.deepStrictEqual(two.codeRanges, [{ start: 2, end: 4 }]);
// Also the function that the called one calls, each on its own lines; the guard makes the file a script.
assert.deepStrictEqual(two.functions!.split('\n'), ['', '', '', '', '', 'if false, end', ...script.slice(6, 12), '']);
assert.deepStrictEqual(two.functionRanges, [{ start: 6, end: 8 }, { start: 9, end: 11 }]);
assert.strictEqual(sectionCode(script, [part(4)]), undefined);             // one line that needs nothing: as text
assert.strictEqual(sectionCode(script, [part(3)])!.functions !== undefined, true);
assert.strictEqual(sectionCode(script, [part(1), part(4)])!.code, '\na = 1;\n\n\nc = 2;\n');   // two selections
assert.strictEqual(sectionCode(script, [part(1), part(1)]), undefined);    // on the same line: no line numbers
assert.strictEqual(sectionCode(script, [part(5, 4)])!.code.split('\n')[4], 'if false, end');   // starts with a function
assert.deepStrictEqual(functionsFor(script, [{ line: 7, text: 'twice(3)' }]).map(f => f.name), []);   // inside twice itself
// A function file: its functions are not defined as command-line functions.
assert.deepStrictEqual(scriptFunctions(['% help', 'function f()', '  g();', 'end', 'function g()', 'end']), []);
assert.strictEqual(sectionCode(['function f()', '  x = 1;', 'end'], [{ line: 0, text: 'function f()\n  x = 1;\nend' }]), undefined);
assert.strictEqual(scriptStem('C:\\a b\\1 my-script.m'), 'my_script');
assert.ok(TEMP_SCRIPT.test('my_script_section_12') && !TEMP_SCRIPT.test('my_section'));
const msg = 'stopped in d_section_3 at line 4 [C:\\Users\\a b\\Temp\\octave-vscode-12\\helpers\\d_section_3.m]';
assert.strictEqual(msg.replace(TEMP_SCRIPT_PATH, (_a, n) => `<${n}>`), 'stopped in d_section_3 at line 4 [<d_section_3>]');
assert.match(lateFunctionHint(script, "error: 'twice' undefined\nerror: called from\n", 'demo.m')!, /^twice is defined further down in demo\.m \(line 7\)/);
assert.strictEqual(lateFunctionHint(script, "error: 'other' undefined\n", 'demo.m'), undefined);

console.log('sections: all assertions passed');
