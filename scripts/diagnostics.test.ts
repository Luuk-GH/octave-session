// Unit checks for the parse-error message parser behind syntax diagnostics. Run: npm run test:unit
import * as assert from 'assert';
import { parseSyntaxError, syntaxErrorRange } from '../src/language/syntaxError';

let count = 0;
const eq = (a: unknown, b: unknown, msg?: string) => { assert.deepStrictEqual(a, b, msg); count++; };

// Octave 7+ (messages as Octave 11's __parse_file__ raises them).
eq(parseSyntaxError('syntax error near line 5, column 4 in file C:\\Users\\me\\dir\\bad1.m'),
   { line: 4, column: 3, message: 'syntax error' });
eq(parseSyntaxError('syntax error near line 2, column 8 in file C:\\a b\\near line 9.m'),
   { line: 1, column: 7, message: 'syntax error' });
eq(parseSyntaxError('syntax error near line 3, column 0 in file /tmp/noend.m'),
   { line: 2, column: undefined, message: 'syntax error' });

// Octave 6 and older: location line, detail, the code line and a caret under the token.
eq(parseSyntaxError('parse error near line 2 of file /home/u/f.m\n\n  syntax error\n\n>>>   r = a +;\n              ^'),
   { line: 1, column: 10, message: 'parse error: syntax error' });
eq(parseSyntaxError('parse error near line 7 of file C:\\x\\g.m\r\n\r\n  syntax error\r\n'),
   { line: 6, column: undefined, message: 'parse error: syntax error' });
eq(parseSyntaxError("parse error near line 3 of file /x/h.m\n\n  'endfunction' command matched by 'endif'\n\n>>> endif\n       ^"),
   { line: 2, column: 3, message: "parse error: 'endfunction' command matched by 'endif'" });

// Not parse errors.
eq(parseSyntaxError("'x' undefined"), undefined);
eq(parseSyntaxError(''), undefined);

// Ranges: the token at the column (Octave points at its end, or just past it), the line when unknown.
const lines = ['disp(1)', 'if true', '  y = [1 2', 'end', 'x = 1 +* 2;', ''];
eq(syntaxErrorRange(lines, { line: 3, column: 3, message: '' }), { line: 3, start: 0, end: 3 });    // past "end"
eq(syntaxErrorRange(lines, { line: 4, column: 7, message: '' }), { line: 4, start: 7, end: 8 });    // the "*"
eq(syntaxErrorRange(lines, { line: 2, column: undefined, message: '' }), { line: 2, start: 2, end: 10 });
eq(syntaxErrorRange(lines, { line: 2, column: 4, message: '' }), { line: 2, start: 4, end: 5 });    // "="
// Past the end of the file (a block without end): the last non-blank line.
eq(syntaxErrorRange(lines, { line: 9, column: 0, message: '' }), { line: 4, start: 0, end: 11 });
eq(syntaxErrorRange([], { line: 0, message: '' }), { line: 0, start: 0, end: 0 });

console.log(`diagnostics: ${count} checks passed`);
