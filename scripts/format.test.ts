// Unit checks for the document formatter (src/language/format.ts). Run: npm run test:unit
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { FormatOptions, formatLines, structureProblem } from '../src/language/format';

const root = path.join(__dirname, '..');
const O: FormatOptions = { tabSize: 2, insertSpaces: true };
let count = 0;

/** Format `input` (lines, indentation stripped first unless `keep`) and compare with `expected`. */
function check(name: string, expected: string[], opts: Partial<FormatOptions> = {}, input?: string[]): void {
  const src = input ?? expected.map(l => l.trimStart());
  const o = { ...O, ...opts };
  const got = formatLines(src, o);
  assert.deepStrictEqual(got, expected, `${name}:\n${got.join('\n')}`);
  assert.deepStrictEqual(formatLines(got, o), got, `${name}: not idempotent`);
  count++;
}

check('nested blocks', [
  'for i = 1:3',
  '  if i > 1',
  '    while true',
  '      break;',
  '    end',
  '  elseif i == 0',
  '    x = 2;',
  '  else',
  '    do',
  '      i++;',
  '    until i > 5',
  '  endif',
  'end',
]);

check('comments above else take its level; a comment at the end of a body does not', [
  'if a',
  '  b = 1;',
  '% about the else branch',
  '% (two lines)',
  'else',
  '  b = 2;',
  '  % last line of the body',
  'end',
]);

check('Octave continues parentheses without ...', [
  'if (a',
  '    || b)',
  '  x = max (1,',
  '    2);',
  'end',
  'y = 1;',
], {}, [
  'if (a',
  '    || b)',
  'x = max (1,',
  '2);',
  'end',
  'y = 1;',
]);

check('unbalanced bracket recovers at the next block keyword', [
  'x = foo(1,',
  '  2;',
  'if a',
  '  y = 1;',
  'end',
]);

check('switch/case', [
  'switch lower(s)',
  '  case {\'a\', \'b\'}',
  '    disp(1);',
  '  % comment above a case',
  '  case \'c\'',
  '    disp(2);',
  '  otherwise',
  '    disp(3);',
  'endswitch',
]);

check('try/catch and unwind_protect', [
  'try',
  '  error(\'x\');',
  'catch err',
  '  disp(err.message);',
  'end_try_catch',
  'unwind_protect',
  '  a = 1;',
  'unwind_protect_cleanup',
  '  a = 2;',
  'end_unwind_protect',
]);

// Functions without end: top-level bodies not indented ("auto"), indented with "always".
const noEnd = [
  'x = helper(1);',
  '',
  'function out = helper(v)',
  '% help text',
  'if v',
  '  out = v * 2;',
  'end',
  '',
  'function other()',
  'disp(1);',
];
check('functions without end', noEnd);
check('functions without end, always', [
  'x = helper(1);',
  '',
  'function out = helper(v)',
  '  % help text',
  '  if v',
  '    out = v * 2;',
  '  end',
  '',
  'function other()',
  '  disp(1);',
], { functionIndent: 'always' });

check('functions with end and nested functions', [
  'function r = outer(a)',
  '  r = inner(a);',
  '  function y = inner(b)',
  '    y = b + 1;',
  '  end',
  'end',
  'function r = second(a)',
  '  r = a;',
  'endfunction',
]);
check('functionIndent never', [
  'function r = outer(a)',
  'r = a;',
  'if r',
  '  r = 2;',
  'end',
  'end',
], { functionIndent: 'never' });

check('classdef', [
  'classdef Point2D < handle',
  '  properties (Access = private)',
  '    x = 0;',
  '    y = 0;',
  '  end',
  '  methods',
  '    function obj = Point2D(x, y)',
  '      obj.x = x;',
  '      obj.y = y;',
  '    end',
  '    function d = norm(obj)',
  '      d = sqrt(obj.x^2 + obj.y^2);',
  '    end',
  '  end',
  '  events',
  '    Moved',
  '  end',
  'end',
]);

check('end as an index, keywords in strings, transpose, %', [
  'if true',
  '  y = x(end);',
  '  c{end+1} = \'if % not a comment\';',
  '  s = "for end % \\" while";',
  '  t = x\';  % if (comment)',
  '  u = [x\' y\'];',
  'end',
]);

check('comments and sections', [
  '%% First section',
  '% top comment',
  'if a',
  '  % inside',
  '  %% nested section',
  '  b = 1;',
  '  # hash comment',
  'end',
]);

check('block comments: markers indented, content untouched', [
  'if a',
  '  %{',
  'any text   ',
  '      if x  (not code)',
  '  %}',
  '  b = 1;',
  'end',
], {}, [
  'if a',
  '%{',
  'any text   ',
  '      if x  (not code)',
  '    %}',
  'b = 1;',
  'end',
]);

check('continuation lines: one level, aligned ones kept', [
  'if a',
  '  x = foo(1, ...',
  '    2, ...',
  '    3);',
  '  A = [1 2 3',
  '       4 5 6',
  '       7 8 9];',
  '  c = {\'a\', ...',
  '       \'b\'};',
  'end',
], {}, [
  'if a',
  '      x = foo(1, ...',
  '2, ...',
  '  3);',
  'A = [1 2 3',
  '     4 5 6',
  '     7 8 9];',
  '  c = {\'a\', ...',
  '       \'b\'};',
  'end',
]);

check('one-line blocks and mids on one line', [
  'if a, b = 1; else, b = 2; end',
  'for k = 1:3, x(k) = k; end',
  'y = 1;',
]);

check('spaces around =', [
  'x = 1;',
  'y = -1; z = \'a=b\';',
  's.a(2).b{3} = [1 -2];',
  '[m, i] = max(v);',
  'if a == b, c = d ~= e; end',
  'q = f(\'Name\', 1, \'k\', x==y);',
  'p(x>=1) = 0;',
  'for k = 1:n',
  'end',
  'r = ...',
  '  2;',
  'function [a, b] = f(x)',
  'end',
], {}, [
  'x=1;',
  'y=-1; z=\'a=b\';',
  's.a(2).b{3}=[1 -2];',
  '[m, i]=max(v);',
  'if a == b, c=d ~= e; end',
  'q=f(\'Name\', 1, \'k\', x==y);',
  'p(x>=1)=0;',
  'for k=1:n',
  'end',
  'r=...',
  '  2;',
  'function [a, b]=f(x)',
  'end',
]);

check('= spacing off; aligned = kept', [
  'x=1;',
  'long_name = 2;',
  'b         = 3;',
], { spaceAroundAssignment: false });
check('aligned = kept', ['long_name = 2;', 'b         = 3;']);

check('command syntax untouched', [
  'hold on',
  'format long',
  'pkg load signal',
  'setenv A=B',
  'warning off all',
  'global a b',
  'persistent n=0',
]);

check('trailing whitespace, blank lines, tabs', [
  'x = 1;',
  '',
  'if a',
  '\ty = 2;  % note',
  'end',
], { insertSpaces: false, tabSize: 4 }, [
  '\tx = 1;   ',
  '   ',
  'if a',
  '        y = 2;  % note   ',
  'end',
]);

check('tab size 4 with spaces', [
  'while k',
  '    k = k - 1;',
  'end',
], { tabSize: 4 });

// Unbalanced structure (syntax errors, or constructs the parser does not know): the file is left alone.
for (const bad of [
  ['if a', 'b=1;', 'for k = 1:3', '  c = 2;', 'end'],
  ['x=1;', '  end', 'y=2;'],
  ['x=1;', 'else', 'y=2;'],
]) {
  assert.ok(structureProblem(bad), bad.join('|'));
  assert.deepStrictEqual(formatLines(bad, O), bad);
  count++;
}
assert.strictEqual(structureProblem(['endpoint = 1;', 'ending(2) = 3;', 'until_x = 1;']), undefined);
count++;

// Range formatting: only lines in the range change, levels come from the whole document.
{
  const src = ['if a', 'b=1;', 'c=2;', 'end'];
  const got = formatLines(src, O, { start: 2, end: 2 });
  assert.deepStrictEqual(got, ['if a', 'b=1;', '  c = 2;', 'end']);
  // A continuation line in the range follows its statement's line as it is (outside the range, not re-indented).
  const cont = ['if a', '      x = f(1, ...', '2);', 'end'];
  assert.deepStrictEqual(formatLines(cont, O, { start: 2, end: 2 }), ['if a', '      x = f(1, ...', '        2);', 'end']);
  count += 2;
}

// Never changes the line count; the repository's test files only change in whitespace.
{
  const dir = path.join(root, 'test');
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.m'))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const lines = text.split(/\r?\n/);
    for (const opts of [O, { tabSize: 4, insertSpaces: true }, { tabSize: 4, insertSpaces: false }] as FormatOptions[]) {
      const got = formatLines(lines, opts);
      assert.strictEqual(got.length, lines.length, `${f}: line count`);
      assert.strictEqual(got.join('').replace(/\s+/g, ''), lines.join('').replace(/\s+/g, ''), `${f}: non-whitespace changed`);
      assert.deepStrictEqual(formatLines(got, opts), got, `${f}: not idempotent`);
    }
    count++;
  }
}

console.log(`format: ${count} checks passed`);
