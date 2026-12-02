// Unit checks for the identifier scanner behind Go to Definition, Find References and Rename. Run: npm run test:unit
import * as assert from 'assert';
import { analyze, Analysis, functionOccurrences, isValidName, roleOf, symbolAt, tokenize, variableOccurrences } from '../src/language/symbols';

let count = 0;
function eq<T>(actual: T, expected: T, msg: string): void {
  count++;
  assert.deepStrictEqual(actual, expected, msg);
}

/** "name:role" for every identifier-like token (idents, fields, command words) in order. */
const roles = (a: Analysis, line?: number) => a.tokens
  .filter(t => (t.kind === 'ident' || t.kind === 'field' || t.kind === 'command') && (line === undefined || t.line === line))
  .map(t => `${t.text}:${roleOf(a, t)}`);
const where = (occs: { line: number; col: number }[]) => occs.map(o => `${o.line}:${o.col}`);
/** Variable occurrences of the variable at (line, col). */
const varAt = (a: Analysis, line: number, col: number) => {
  const s = symbolAt(a, line, col)!;
  assert.strictEqual(s.role, 'variable', `variable at ${line}:${col} (got ${s.role} ${s.token.text})`);
  return where(variableOccurrences(a, s.token.scope, s.token.text));
};

// ---- transpose vs string ----
{
  const t = tokenize(["a = b' + c'';", "d = [x' 'str' y.'];", "e = f(1)' * g{2}' + 3';", "s = 'it''s'; q = \"a\\\"b\" + h;"]);
  const kinds = (ln: number) => t.filter(x => x.line === ln).map(x => `${x.kind}:${x.text}`).join(' ');
  eq(kinds(0), "ident:a punct:= ident:b punct:' punct:+ ident:c punct:' punct:' punct:;", 'transpose after identifier and quote');
  eq(kinds(1), "ident:d punct:= punct:[ ident:x punct:' string:'str' ident:y punct:.' punct:] punct:;", 'string in a matrix after a space');
  eq(kinds(2), "ident:e punct:= ident:f punct:( number:1 punct:) punct:' punct:* ident:g punct:{ number:2 punct:} punct:' punct:+ number:3 punct:' punct:;",
    'transpose after ) } and number');
  eq(t.filter(x => x.kind === 'string').map(x => x.value), ['str', "it's", 'a\\"b'], 'string contents: doubled quote and escapes');
  eq(t.some(x => x.text === 'h' && x.kind === 'ident'), true, 'identifier after a string with an escaped quote');
}

// ---- comments and block comments ----
{
  const a = analyze([
    'x = 1; % y = 2',           // 0
    '# z = 3',                  // 1
    '%{',                       // 2
    'w = 4;',                   // 3
    '  %{',                     // 4  nested
    'w2 = 5;',                  // 5
    '  %}',                     // 6
    'w3 = 6;',                  // 7
    '%}',                       // 8
    "v = 'a % not a comment';", // 9
    '#{',                       // 10
    'u = 7;',                   // 11
    '#}',                       // 12
    'disp(x) # end',            // 13
  ]);
  eq(roles(a), ['x:variable', 'v:variable', 'disp:function', 'x:variable'], 'comments, nested block comments and # comments skipped');
}

// ---- command syntax ----
{
  const a = analyze([
    'hold on',                      // 0
    'format long; x = 1, warning off all',  // 1
    'pkg load -forge statistics',   // 2
    'y = x + 1',                    // 3
    'a - b',                        // 4  expression, not command syntax
    'z (1) = 3',                    // 5  not command syntax
    "warning off 'Octave:some-id' % comment", // 6
    'if x, close all, end',         // 7
  ]);
  eq(roles(a, 0), ['hold:function', 'on:command'], 'hold on');
  eq(roles(a, 1), ['format:function', 'long:command', 'x:variable', 'warning:function', 'off:command', 'all:command'], 'command syntax after ; and ,');
  eq(roles(a, 2), ['pkg:function', 'load:command', '-forge:command', 'statistics:command'], 'pkg load with an option');
  eq(roles(a, 4), ['a:function', 'b:function'], 'a - b is an expression');
  eq(roles(a, 5), ['z:variable'], 'z (1) = 3 is an assignment');
  eq(roles(a, 6), ['warning:function', 'off:command', "'Octave:some-id':command"], 'quoted command word, comment dropped');
  eq(roles(a, 7), ['x:variable', 'close:function', 'all:command'], 'command syntax inside a one-line if');
}

// ---- fields ----
{
  const a = analyze(['s.name = 1;', 'n = s.name + s.(key).inner;', "x = 1.5; y = x.^2 + x.';", 's.end = 2;']);
  eq(roles(a), ['s:variable', 'name:field', 'n:variable', 's:variable', 'name:field', 's:variable', 'key:function', 'inner:field',
    'x:variable', 'y:variable', 'x:variable', 'x:variable', 's:variable', 'end:field'], 'fields, dynamic fields, .^ and .\'');
  eq(symbolAt(a, 0, 3)?.role, 'field', 'symbolAt on a field');
  eq(functionOccurrences(a, 'name').length, 0, 'fields are not function references');
}

// ---- scopes: same name in two functions, parameters, script code ----
{
  const a = analyze([
    'function r = main_fn(x, y)',   // 0
    '  total = x + y;',             // 1
    '  r = helper(total);',         // 2
    'end',                          // 3
    'function out = helper(v)',     // 4
    '  total = v * 2;',             // 5
    '  out = total;',               // 6
    '  q = x;',                     // 7  x is not a variable here
    'end',                          // 8
  ]);
  eq(varAt(a, 1, 3), ['1:2', '2:13'], 'total in main_fn');
  eq(varAt(a, 5, 3), ['5:2', '6:8'], 'total in helper');
  eq(varAt(a, 1, 10), ['0:21', '1:10'], 'input parameter x');
  eq(varAt(a, 2, 2), ['0:9', '2:2'], 'output parameter r');
  eq(symbolAt(a, 7, 6)?.role, 'function', 'x in another function is a function candidate');
  eq(a.scopes[a.tokens.find(t => t.text === 'total')!.scope].vars.get('total')?.line, 1, 'first assignment is the definition');
  eq(where(functionOccurrences(a, 'helper')), ['2:6', '4:15'], 'helper: call and definition');
  eq(where(functionOccurrences(a, 'helper', false)), ['2:6'], 'helper without the declaration');
  eq(a.parsed.functionsUseEnd, true, 'functions use end');
}

// ---- functions without end, multiple assignment, for, global/persistent, catch ----
{
  const a = analyze([
    'function [a, b] = f(varargin)',  // 0
    '  global G1 G2',                 // 1
    '  persistent count',             // 2
    '  [m, ~, idx(2)] = size(G1);',   // 3
    '  for k = 1:3',                  // 4
    '    c.f(k) = k;',                // 5
    '  end',                          // 6
    '  try',                          // 7
    '    error("x");',                // 8
    '  catch err',                    // 9
    '    disp(err.message);',         // 10
    '  end',                          // 11
    '  a = m; b = count + G2 + idx;', // 12
    'function g()',                   // 13
    '  disp(G1);',                    // 14
  ]);
  eq(a.parsed.functionsUseEnd, false, 'functions without end');
  const vars = (scope: number) => [...a.scopes[scope].vars.keys()].sort();
  eq(vars(1), ['G1', 'G2', 'a', 'b', 'c', 'count', 'err', 'idx', 'k', 'm', 'varargin'], 'variables of f');
  eq(vars(2), [], 'g has no variables');
  eq(symbolAt(a, 14, 8)?.role, 'function', 'G1 without a global declaration in g');
  eq(roles(a, 10), ['disp:function', 'err:variable', 'message:field'], 'catch identifier');
}

// ---- end inside indexing, nested functions, @handles, anonymous functions ----
{
  const a = analyze([
    'function outer()',                       // 0
    '  data = [1 2 3];',                      // 1
    '  last = data(end) + data(end-1);',      // 2
    '  h = @inner;',                          // 3
    '  sq = @(data) data.^2 + last;',         // 4
    '  cellfun(@(z) z + 1, {data});',         // 5
    '  disp(feval("inner", 2), str2func(\'inner\'), \'inner\');', // 6
    '  function y = inner(x)',                // 7
    '    y = x + 1;',                         // 8
    '    data = 0;',                          // 9
    '  end',                                  // 10
    '  inner(1);',                            // 11
    'end',                                    // 12
  ]);
  eq(a.scopes.length, 5, 'script, outer, inner and two anonymous scopes');
  eq(a.parsed.functions.map(f => `${f.name} ${f.block.start}-${f.block.end}`), ['outer 0-12', 'inner 7-10'], 'nested function block');
  eq(varAt(a, 1, 3), ['1:2', '2:9', '2:21', '5:23'], 'data in outer (not end, not the anonymous parameter, not inner)');
  eq(varAt(a, 4, 15), ['4:9', '4:15'], 'anonymous function parameter');
  eq(varAt(a, 9, 5), ['9:4'], 'data in the nested function is its own');
  eq(varAt(a, 4, 27), ['2:2', '4:25'], 'captured variable in an anonymous function is the outer one');
  eq(where(functionOccurrences(a, 'inner')), ['3:7', '6:14', '6:36', '7:15', '11:2'],
    '@handle, feval/str2func strings (not other strings), definition and call');
  eq(functionOccurrences(a, 'inner').map(o => o.kind), ['ident', 'string', 'string', 'definition', 'ident'], 'occurrence kinds');
  eq(a.tokens.filter(t => t.text === 'end').every(t => t.kind === 'keyword'), true, 'end is a keyword, never a name');
}

// ---- continuation lines ----
{
  const a = analyze([
    'result = compute(alpha, ...  comment with x = 5',   // 0
    '                 beta);',                           // 1
    'm = [1 2', '     3 4];',                            // 2-3
    'hold on',                                           // 4
    'function out = ...',                                // 5
    '    compute(p, ...',                                // 6
    '            q)',                                    // 7
    '  out = p + q;',                                    // 8
    'end',                                               // 9
  ]);
  eq(roles(a, 0), ['result:variable', 'compute:function', 'alpha:function'], 'text after ... is a comment');
  eq(roles(a, 1), ['beta:function'], 'continued line is not a new statement');
  eq(a.tokens.find(t => t.line === 3)?.stmtStart, false, 'matrix rows continue the statement');
  eq(roles(a, 4), ['hold:function', 'on:command'], 'new statement after the matrix');
  eq(varAt(a, 8, 8), ['6:12', '8:8'], 'parameter on a continued function line');
  eq(where(functionOccurrences(a, 'compute')), ['0:9', '6:4'], 'function name on a continued line');
}

// ---- script files with local functions ----
{
  const a = analyze([
    '1;',                        // 0
    'x = 3;',                    // 1
    'y = twice(x);',             // 2
    'function r = twice(x)',     // 3
    '  r = 2 * x;',              // 4
    'end',                       // 5
    'z = twice(y) + x;',         // 6  script code after a function
  ]);
  eq(varAt(a, 1, 0), ['1:0', '2:10', '6:15'], 'script variable (not the parameter of the same name)');
  eq(varAt(a, 4, 10), ['3:19', '4:10'], 'parameter shadows the script variable');
  eq(where(functionOccurrences(a, 'twice')), ['2:4', '3:13', '6:4'], 'local function in a script');
  eq(symbolAt(a, 2, 9)?.token.text, 'twice', 'cursor right after a word');
}

// ---- names ----
{
  eq(['abc', 'a1_b', 'X'].every(isValidName), true, 'valid names');
  eq(['1a', '_a', 'a-b', 'end', 'endfunction', 'unwind_protect', 'do', 'until', 'methods', '', 'a'.repeat(64)].some(isValidName),
    false, 'invalid names and keywords');
  eq(symbolAt(analyze(['x = 12;']), 0, 5)?.role, 'number', 'numbers');
  eq(symbolAt(analyze(['if x, end']), 0, 1)?.role, 'keyword', 'keywords');
  eq(symbolAt(analyze(["x = 'abc';"]), 0, 6)?.role, 'string', 'strings');
  eq(symbolAt(analyze(['x = 1; % note']), 0, 10), undefined, 'comments');
}

console.log(`symbols: ${count} assertions passed`);
