// Unit checks for the Command Window's input helpers: history pop-up rows, path arguments and file name listing,
// the call and argument at the cursor, usage form choice, help Markdown runs. Run: npm run test:unit
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { texinfoToMarkdown } from '../src/language/signatures';
import { listPathChoices, resolveTypedDir } from '../src/commandWindow/pathCompletion';
import { activeCall, activeParam, parseForm, pickForm } from '../src/commandWindow/webview/callForms';
import { historyRows, rowLabel } from '../src/commandWindow/webview/historyRows';
import { markdownRuns } from '../src/commandWindow/webview/markdownInline';
import { folderSeparator, pathArgument, splitTypedPath } from '../src/commandWindow/webview/pathArgs';

async function main(): Promise<void> {
  // ---- history rows ----
  const hist = ['a = 1', 'plot(x)', 'plot(x)', 'plot(x)', 'b = 2', 'plot(y)', 'plot(x)', '', 'for k = 1:3\n  k\nend'];
  assert.deepStrictEqual(historyRows(hist, 'plot'), [
    { text: 'plot(x)', count: 3 }, { text: 'plot(y)', count: 1 }, { text: 'plot(x)', count: 1 },
  ]);
  assert.deepStrictEqual(historyRows(hist, '').map(r => r.text), ['a = 1', 'plot(x)', 'b = 2', 'plot(y)', 'plot(x)', 'for k = 1:3\n  k\nend']);
  // A repeat separated by a non-matching command is a new row (MATLAB counts only direct repeats).
  assert.deepStrictEqual(historyRows(['x', 'y', 'x'], 'x'), [{ text: 'x', count: 1 }, { text: 'x', count: 1 }]);
  assert.deepStrictEqual(historyRows(hist, 'zzz'), []);
  assert.strictEqual(historyRows(Array.from({ length: 900 }, (_, i) => `c${i}`), 'c', 500).length, 500);
  assert.strictEqual(historyRows(Array.from({ length: 900 }, (_, i) => `c${i}`), 'c', 500)[499].text, 'c899');
  assert.strictEqual(rowLabel('for k = 1:3\n  k\nend'), 'for k = 1:3 …');
  assert.strictEqual(rowLabel('\nx = 1\n'), 'x = 1');
  assert.strictEqual(rowLabel('disp(1)'), 'disp(1)');

  // ---- path arguments ----
  assert.deepStrictEqual(pathArgument("load('da"), { func: 'load', start: 6, typed: 'da', quote: "'" });
  assert.deepStrictEqual(pathArgument('x = load("sub/f'), { func: 'load', start: 10, typed: 'sub/f', quote: '"' });
  assert.deepStrictEqual(pathArgument("copyfile('a.m', '..\\"), { func: 'copyfile', start: 17, typed: '..\\', quote: "'" });
  assert.deepStrictEqual(pathArgument("addpath(genpath('src"), { func: 'genpath', start: 17, typed: 'src', quote: "'" });
  assert.deepStrictEqual(pathArgument('cd '), { func: 'cd', start: 3, typed: '', quote: '' });
  assert.deepStrictEqual(pathArgument('cd ..\\da'), { func: 'cd', start: 3, typed: '..\\da', quote: '' });
  assert.deepStrictEqual(pathArgument('load -ascii da'), { func: 'load', start: 12, typed: 'da', quote: '' });
  assert.deepStrictEqual(pathArgument("edit 'my fi"), { func: 'edit', start: 6, typed: 'my fi', quote: "'" });
  assert.deepStrictEqual(pathArgument('  run scr'), { func: 'run', start: 6, typed: 'scr', quote: '' });
  assert.strictEqual(pathArgument('load -asc'), undefined);         // an option, not a file
  assert.strictEqual(pathArgument("disp('da"), undefined);          // not a path function
  assert.strictEqual(pathArgument('load(da'), undefined);           // not in a string
  assert.strictEqual(pathArgument("load('a.mat') % 'x"), undefined); // in a comment
  assert.strictEqual(pathArgument("load('a.mat'); x = '"), undefined);
  assert.strictEqual(pathArgument('cd = 3'), undefined);
  assert.strictEqual(pathArgument('cd x; y'), undefined);
  assert.deepStrictEqual(pathArgument("x = [load('a"), { func: 'load', start: 11, typed: 'a', quote: "'" });
  assert.deepStrictEqual(splitTypedPath('..\\data\\x'), { dir: '..\\data\\', base: 'x' });
  assert.deepStrictEqual(splitTypedPath('a/b'), { dir: 'a/', base: 'b' });
  assert.deepStrictEqual(splitTypedPath('abc'), { dir: '', base: 'abc' });
  assert.strictEqual(folderSeparator('', '"'), '/');
  assert.strictEqual(folderSeparator('a/', "'"), '/');
  assert.strictEqual(folderSeparator('a', "'"), '\\');
  assert.strictEqual(folderSeparator('', ''), '\\');

  // ---- file name listing ----
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'octave-cw-paths-'));
  try {
    fs.mkdirSync(path.join(root, 'data'));
    fs.mkdirSync(path.join(root, 'Docs'));
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, 'data', 'm1.mat'), '');
    fs.writeFileSync(path.join(root, 'demo.m'), '');
    fs.writeFileSync(path.join(root, 'data.csv'), '');
    fs.writeFileSync(path.join(root, 'zeta.txt'), '');
    const labels = async (typed: string, quote: '' | "'" | '"' = "'") => (await listPathChoices(root, typed, quote, root)).map(c => c.label);
    assert.deepStrictEqual(await labels(''), ['data\\', 'Docs\\', 'data.csv', 'demo.m', 'zeta.txt']);   // folders first
    assert.deepStrictEqual(await labels('d'), ['data\\', 'Docs\\', 'data.csv', 'demo.m']);
    assert.deepStrictEqual(await labels('DA'), ['data\\', 'data.csv']);   // case-insensitive, like Windows
    assert.deepStrictEqual(await labels('d', '"'), ['data/', 'Docs/', 'data.csv', 'demo.m']);
    assert.deepStrictEqual(await labels('.'), ['..\\', '.git\\']);
    assert.deepStrictEqual(await labels('data\\'), ['m1.mat']);
    assert.deepStrictEqual(await labels('data/m'), ['m1.mat']);
    assert.deepStrictEqual(await labels('data\\..\\z'), ['zeta.txt']);
    assert.deepStrictEqual(await labels('~/data/'), ['m1.mat']);   // ~ is the home folder (here: root)
    assert.deepStrictEqual(await labels(path.join(root, 'data') + '\\'), ['m1.mat']);   // absolute
    assert.deepStrictEqual(await labels('nope\\'), []);
    const choices = await listPathChoices(root, 'da', "'", root);
    assert.deepStrictEqual(choices[0], { label: 'data\\', insert: 'data\\', folder: true });
    assert.deepStrictEqual(choices[1], { label: 'data.csv', insert: 'data.csv', folder: false });
    assert.strictEqual(resolveTypedDir('C:\\w', ''), 'C:\\w');
    assert.strictEqual(resolveTypedDir('C:\\w', '..\\'), 'C:\\');
    assert.strictEqual(resolveTypedDir('C:\\w', 'D:'), 'D:\\');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // ---- the call at the cursor ----
  assert.deepStrictEqual(activeCall('linspace('), { name: 'linspace', nameStart: 0, param: 0 });
  assert.deepStrictEqual(activeCall('y = linspace(0, 1, '), { name: 'linspace', nameStart: 4, param: 2 });
  assert.deepStrictEqual(activeCall('linspace(0, max(a, b), '), { name: 'linspace', nameStart: 0, param: 2 });   // nested call
  assert.deepStrictEqual(activeCall('linspace(0, max(a, '), { name: 'max', nameStart: 12, param: 1 });
  assert.deepStrictEqual(activeCall("strsplit('a,b,c', "), { name: 'strsplit', nameStart: 0, param: 1 });   // commas in strings
  assert.deepStrictEqual(activeCall("strsplit('a,b"), { name: 'strsplit', nameStart: 0, param: 0 });       // cursor in a string
  assert.deepStrictEqual(activeCall('zeros([2, 3], '), { name: 'zeros', nameStart: 0, param: 1 });        // commas in brackets
  assert.deepStrictEqual(activeCall('zeros([2, 3'), { name: 'zeros', nameStart: 0, param: 0 });           // cursor in brackets
  assert.deepStrictEqual(activeCall('f(x, (1 + 2'), { name: 'f', nameStart: 0, param: 1 });               // grouping parentheses
  assert.deepStrictEqual(activeCall("x = a'; f(b, "), { name: 'f', nameStart: 8, param: 1 });            // transpose, not a string
  assert.strictEqual(activeCall('linspace(0, 1)'), undefined);
  assert.strictEqual(activeCall('if (x'), undefined);
  assert.strictEqual(activeCall('f(1) % g('), undefined);
  assert.strictEqual(activeCall('x = 1'), undefined);
  assert.strictEqual(activeCall('s.f('), undefined);   // a field, not a function

  // ---- usage forms ----
  const forms = ['y = linspace (start, end)', 'y = linspace (start, end, n)'].map(parseForm);
  assert.deepStrictEqual(forms[1].params.map(([a, b]) => forms[1].label.slice(a, b)), ['start', 'end', 'n']);
  assert.strictEqual(pickForm(forms, 0), 0);
  assert.strictEqual(pickForm(forms, 1), 0);
  assert.strictEqual(pickForm(forms, 2), 1);   // three arguments typed: the form that takes three
  assert.strictEqual(pickForm(forms, 5), 1);   // more than any form takes: the longest
  assert.strictEqual(activeParam(forms[1], 2), 2);
  assert.strictEqual(activeParam(forms[0], 2), -1);
  const zeros = ['val = zeros (n)', 'val = zeros (m, n, k, ...)', 'val = zeros (..., "like", var)'].map(parseForm);
  assert.strictEqual(zeros[1].rest, 3);
  assert.strictEqual(pickForm(zeros, 1), 1);
  assert.strictEqual(pickForm(zeros, 7), 1);   // "..." takes any number
  assert.strictEqual(activeParam(zeros[1], 2), 2);
  assert.strictEqual(activeParam(zeros[1], 6), 3);
  assert.strictEqual(activeParam(zeros[2], 0), 0);
  assert.deepStrictEqual(parseForm('format long').params, []);
  assert.strictEqual(pickForm([parseForm('[q, r] = deconv (y, a)')], 1), 0);
  assert.deepStrictEqual(parseForm('[q, r] = deconv (y, a)').params.length, 2);

  // ---- help Markdown as text runs (never HTML) ----
  assert.deepStrictEqual(markdownRuns('Split *str* at `sep`\\. **Note**: <b>x</b>'), [
    { text: 'Split ', style: 'text' }, { text: 'str', style: 'em' }, { text: ' at ', style: 'text' }, { text: 'sep', style: 'code' },
    { text: '. ', style: 'text' }, { text: 'Note', style: 'strong' }, { text: ': <b>x</b>', style: 'text' },
  ]);
  assert.deepStrictEqual(markdownRuns('a \\* b \\` c'), [{ text: 'a * b ` c', style: 'text' }]);
  assert.deepStrictEqual(markdownRuns('unclosed *star and `tick'), [{ text: 'unclosed *star and `tick', style: 'text' }]);
  assert.deepStrictEqual(markdownRuns('*x **y** z*').map(r => r.style), ['em']);
  // The Texinfo the old plain-text cleanup showed raw (nested braces in @code):
  const md = texinfoToMarkdown('The default is @code{@{" ", "\\t"@}} for @var{sep}.');
  const runs = markdownRuns(md);
  assert.ok(runs.some(r => r.style === 'code' && r.text === '{" ", "\\t"}'), JSON.stringify(runs));
  assert.ok(runs.some(r => r.style === 'em' && r.text === 'sep'), JSON.stringify(runs));
  assert.ok(!runs.map(r => r.text).join('').includes('@'), JSON.stringify(runs));
  const raw = markdownRuns(texinfoToMarkdown('Default @code{{" ", ...}}.'));
  assert.deepStrictEqual(raw.find(r => r.style === 'code'), { text: '{" ", ...}', style: 'code' });

  console.log('commandWindowInput: all assertions passed');
}

main().catch(err => { console.error(err); process.exit(1); });
