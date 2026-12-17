// Unit checks for the Command Window's flood handling: line cutting, chunk/cap bookkeeping, stderr colouring
// across chunks, output batching with Stop, and the bounded replay log. Run: npm run test:unit
import * as assert from 'assert';
import { OutputBatcher, OutputPiece, ReplayLog } from '../src/commandWindow/outputBatcher';
import type { ToWebview } from '../src/commandWindow/protocol';
import { afterNthNewline, ChunkLedger, classifyErrLines, countNewlines, newErrState, startOfLastLines } from '../src/commandWindow/webview/outputText';

// ---- line cutting ----
assert.strictEqual(countNewlines(''), 0);
assert.strictEqual(countNewlines('a\nb\n\n'), 3);
assert.strictEqual(afterNthNewline('a\nb\nc', 1), 2);
assert.strictEqual(afterNthNewline('a\nb\nc', 2), 4);
assert.strictEqual(afterNthNewline('a\nb\nc', 3), -1);
// Last n lines; a trailing unfinished line counts as one.
assert.strictEqual('1\n2\n3\n'.slice(startOfLastLines('1\n2\n3\n', 2)), '2\n3\n');
assert.strictEqual('1\n2\n3'.slice(startOfLastLines('1\n2\n3', 2)), '2\n3');
assert.strictEqual(startOfLastLines('1\n2\n', 5), 0);
assert.strictEqual('\n\nx\n'.slice(startOfLastLines('\n\nx\n', 2)), '\nx\n');

// ---- chunk ledger: lines per chunk, cap drops whole chunks from the front, never the last ----
let l = new ChunkLedger();
l.newChunk(); l.add(200);
l.newChunk(); l.add(200);
l.newChunk(); l.add(50);
assert.strictEqual(l.lines, 450);
assert.strictEqual(l.trim(300), 1);
assert.deepStrictEqual([l.chunks, l.lines, l.dropped], [[200, 50], 250, 200]);
assert.strictEqual(l.trim(10), 1);   // the last chunk stays even when it alone is over the cap
assert.deepStrictEqual([l.chunks, l.lines, l.dropped], [[50], 50, 400]);
assert.strictEqual(l.trim(10), 0);
l.dropAll();
assert.deepStrictEqual([l.chunks, l.lines, l.dropped], [[], 0, 450]);
l = new ChunkLedger();
l.add(3);   // adding before any chunk opens one
assert.deepStrictEqual(l.chunks, [3]);

// ---- stderr colouring across chunk boundaries ----
let st = newErrState();
assert.deepStrictEqual(classifyErrLines('warning: some', st), [{ text: 'warning: some', cls: 'warn' }]);
// The rest of the split warning line stays yellow, the next line is an error.
assert.deepStrictEqual(classifyErrLines('thing\nerror: boom\n', st),
  [{ text: 'thing\n', cls: 'warn' }, { text: 'error: boom\n', cls: 'err' }]);
// A split error line whose second half looks like a warning stays red.
st = newErrState();
classifyErrLines('error: x ', st);
assert.deepStrictEqual(classifyErrLines('warning: y\n', st), [{ text: 'warning: y\n', cls: 'err' }]);
// All lines of a warning and its stack are yellow, until another message starts.
st = newErrState();
assert.deepStrictEqual(classifyErrLines('warning: one\ntwo\nwarning: called from\n    f at line 3 column 1\n', st).map(s => s.cls), ['warn', 'warn', 'warn', 'warn']);
assert.deepStrictEqual(classifyErrLines('error: x\nerror: called from\n    f at line 3 column 1\n', st).map(s => s.cls), ['err', 'err', 'err']);
// The debugger location and its code line are dim, also when the code line comes in the next chunk.
st = newErrState();
assert.deepStrictEqual(classifyErrLines('stopped in f at line 3 [C:\\f.m]\n', st).map(s => s.cls), ['dbg']);
assert.deepStrictEqual(classifyErrLines('3: x = 1\n4: not after a stop\n', st).map(s => s.cls), ['dbg', 'err']);

// ---- output batcher ----
const sent: OutputPiece[] = [];
let now = 0;
const b = new OutputBatcher(p => sent.push({ ...p }), 16, () => now);
b.push('first\n', 'out');                       // after a quiet spell: sent at once
assert.deepStrictEqual(sent, [{ text: 'first\n', stream: 'out' }]);
now = 5;
b.push('a\n', 'out'); b.push('b\n', 'out'); b.push('oops\n', 'err'); b.push('c\n', 'out');
assert.strictEqual(sent.length, 1);             // collected
b.flush();
assert.deepStrictEqual(sent.slice(1), [{ text: 'a\nb\n', stream: 'out' }, { text: 'oops\n', stream: 'err' }, { text: 'c\n', stream: 'out' }]);
// Stop: pending stdout is dropped and counted, stderr kept; stdout until the prompt is counted too.
sent.length = 0;
now = 10;
b.push('x\ny\n', 'out'); b.push('error: interrupted\n', 'err');
b.skipUntilPrompt();
b.push('z\nw\nv\n', 'out');
b.push('err2\n', 'err');
b.flush();
assert.deepStrictEqual(sent, [{ text: 'error: interrupted\nerr2\n', stream: 'err' }]);
assert.strictEqual(b.isSkipping, true);
assert.strictEqual(b.endSkip(), 5);
assert.strictEqual(b.isSkipping, false);
b.push('after\n', 'out'); b.flush();
assert.strictEqual(sent[sent.length - 1].text, 'after\n');
b.push('gone\n', 'out'); b.clear(); b.flush();
assert.strictEqual(sent[sent.length - 1].text, 'after\n');
b.dispose();

// ---- replay log ----
const lines = (from: number, to: number) => { let s = ''; for (let i = from; i <= to; i++) { s += `${i}\n`; } return s; };
const outputText = (msgs: readonly ToWebview[]) => msgs.filter(m => m.type === 'output').map(m => (m as { text: string }).text).join('');
let r = new ReplayLog(1e9, 100);
r.push({ type: 'echo', text: 'old', prompt: '>>' });
r.push({ type: 'output', text: 'old output\n', stream: 'out' });
r.push({ type: 'echo', text: 'for k=1:1000, disp(k), end', prompt: '>>' });
for (let i = 1; i <= 1000; i += 10) { r.push({ type: 'output', text: lines(i, i + 9), stream: 'out' }); }
let msgs = r.messages;
// Consecutive outputs are merged; the flood's block keeps its last ~100 lines (trimmed in steps of 10 %), and a
// trimmed note right after its echo counts what was dropped. The earlier block is untouched.
const t = msgs.find(m => m.type === 'trimmed') as { lines: number } | undefined;
const kept = countNewlines(outputText(msgs.slice(3)));
assert.ok(t && kept >= 100 && kept <= 110, `kept ${kept}`);
assert.strictEqual(t!.lines + kept, 1000);
assert.strictEqual(msgs[3].type, 'trimmed');
assert.ok(outputText(msgs).startsWith('old output\n'));
assert.ok(outputText(msgs).endsWith('999\n1000\n'));
assert.strictEqual(r.size, msgs.reduce((s, m) => s + ('text' in m ? m.text.length : 0), 0));
// Unfinished lines and stderr are cut correctly.
r = new ReplayLog(1e9, 10);
r.push({ type: 'echo', text: 'x', prompt: '>>' });
r.push({ type: 'output', text: lines(1, 8), stream: 'out' });
r.push({ type: 'output', text: 'error: e\n', stream: 'err' });
r.push({ type: 'output', text: lines(9, 12) + 'partial', stream: 'out' });
r.push({ type: 'output', text: ' line\n', stream: 'out' });
msgs = r.messages;
assert.strictEqual(outputText(msgs), lines(4, 8) + 'error: e\n' + lines(9, 12) + 'partial line\n');
assert.strictEqual((msgs[1] as { lines: number }).lines, 3);
// A new command starts a new count; Clear empties it; the character bound still applies.
r.push({ type: 'echo', text: 'y', prompt: '>>' });
r.push({ type: 'output', text: lines(1, 5), stream: 'out' });
assert.strictEqual(r.messages.filter(m => m.type === 'trimmed').length, 1);
r.push({ type: 'clear' });
assert.deepStrictEqual([r.messages.length, r.size], [0, 0]);
r = new ReplayLog(100, 1e9);
r.push({ type: 'info', text: 'x'.repeat(60) });
r.push({ type: 'info', text: 'y'.repeat(60) });
assert.deepStrictEqual([r.messages.length, r.size], [1, 60]);

console.log('outputFlood: all assertions passed');
