// Output coalescing and the replay log of the Command Window (extension side). No VS Code imports: unit-tested.
import type { ToWebview } from './protocol';
import { countNewlines, MAX_BLOCK_LINES, startOfLastLines } from './webview/outputText';

export type Stream = 'out' | 'err';
export interface OutputPiece { text: string; stream: Stream }

/**
 * Octave's output arrives in many small pipe chunks while code prints a lot. Posting each one to the webview costs
 * a message (and a structured clone) per chunk, so they are collected and sent together at most every `ms`
 * (the first chunk after a quiet spell goes at once: no delay for ordinary output).
 * After Stop, stdout is dropped (and counted) until the prompt returns; stderr is kept.
 */
export class OutputBatcher {
  private pending: OutputPiece[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastFlush = -Infinity;
  private skipping = false;
  private skipped = 0;

  constructor(private readonly send: (piece: OutputPiece) => void, private readonly ms = 16,
              private readonly now: () => number = Date.now) {}

  push(text: string, stream: Stream): void {
    if (!text) { return; }
    if (this.skipping && stream === 'out') { this.skipped += countNewlines(text); return; }
    const last = this.pending[this.pending.length - 1];
    if (last?.stream === stream) { last.text += text; } else { this.pending.push({ text, stream }); }
    if (this.timer) { return; }
    const wait = this.ms - (this.now() - this.lastFlush);
    if (wait <= 0) { this.flush(); } else { this.timer = setTimeout(() => this.flush(), wait); }
  }

  /** Send what is collected (also before any other message, which keeps the order). */
  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (!this.pending.length) { return; }
    this.lastFlush = this.now();
    for (const p of this.pending.splice(0)) { this.send(p); }
  }

  /** Stop: drop stdout not sent yet, and what arrives until endSkip(). */
  skipUntilPrompt(): void {
    this.skipping = true;
    this.pending = this.pending.filter(p => p.stream === 'err' || ((this.skipped += countNewlines(p.text)), false));
  }

  get isSkipping(): boolean { return this.skipping; }

  /** The prompt is back: show output again. Returns how many lines were skipped. */
  endSkip(): number {
    const n = this.skipped;
    this.skipping = false;
    this.skipped = 0;
    return n;
  }

  /** clc / Clear: drop everything pending. */
  clear(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    this.pending = [];
  }

  dispose(): void { this.clear(); }
}

/** Messages that start a new output block in the webview (its output belongs to the command echoed before it). */
const BLOCK_START = new Set<ToWebview['type']>(['echo', 'info', 'skipped']);
/** Consecutive outputs of one stream are merged up to this size: keeps the list short. */
const MERGE_CHARS = 65536;

/**
 * What the Command Window has shown, kept so a webview created later (or re-created) can replay it. Bounded twice:
 * about `maxChars` characters in all (oldest messages go first), and one command's output keeps its last
 * `maxBlockLines` lines like the webview does; the lines dropped are announced by a `trimmed` message right after
 * the command, so the replayed block shows the same "earlier lines not shown" note.
 */
export class ReplayLog {
  private list: ToWebview[] = [];
  private chars = 0;
  private blockFirst = 0;   // index of the current block's first message after its start (its trimmed note, if any)
  private blockLines = 0;   // lines of output in the current block

  constructor(private readonly maxChars = 2_000_000, private readonly maxBlockLines = MAX_BLOCK_LINES) {}

  get messages(): readonly ToWebview[] { return this.list; }
  get size(): number { return this.chars; }

  push(msg: ToWebview): void {
    if (msg.type === 'clear') { this.reset(); return; }
    const prev = this.list[this.list.length - 1];
    if (msg.type === 'output' && prev?.type === 'output' && prev.stream === msg.stream && prev.text.length < MERGE_CHARS
        && this.list.length - 1 >= this.blockFirst) {
      this.list[this.list.length - 1] = { ...prev, text: prev.text + msg.text };
    } else {
      this.list.push(msg);
    }
    this.chars += textOf(msg).length;
    if (BLOCK_START.has(msg.type)) {
      this.blockFirst = this.list.length;
      this.blockLines = 0;
    } else if (msg.type === 'output' || msg.type === 'echoInput') {
      this.blockLines += msg.type === 'output' ? countNewlines(msg.text) : 1;
      // Trim in steps (at 110 % of the cap), not on every message.
      if (this.blockLines > this.maxBlockLines * 1.1) { this.trimBlock(); }
    }
    while (this.chars > this.maxChars && this.list.length > 1) {
      this.chars -= textOf(this.list.shift()!).length;
      this.blockFirst = Math.max(0, this.blockFirst - 1);
    }
  }

  reset(): void {
    this.list = [];
    this.chars = 0;
    this.blockFirst = 0;
    this.blockLines = 0;
  }

  /** Drop the oldest output lines of the current block down to the cap; count them in its trimmed note. */
  private trimBlock(): void {
    let excess = this.blockLines - this.maxBlockLines;
    let note = this.list[this.blockFirst];
    if (note?.type !== 'trimmed') {
      note = { type: 'trimmed', lines: 0 };
      this.list.splice(this.blockFirst, 0, note);
    }
    let i = this.blockFirst + 1;
    while (excess > 0 && i < this.list.length) {
      const m = this.list[i];
      if (m.type !== 'output') { i++; continue; }
      const n = countNewlines(m.text);
      if (n <= excess) {
        this.list.splice(i, 1);
        this.chars -= m.text.length;
        excess -= n;
        note.lines += n;
      } else {
        const keep = m.text.slice(startOfLastLines(m.text, m.text.endsWith('\n') ? n - excess : n - excess + 1));
        this.chars -= m.text.length - keep.length;
        this.list[i] = { ...m, text: keep };
        note.lines += excess;
        excess = 0;
      }
    }
    this.blockLines = this.maxBlockLines + excess;
  }
}

function textOf(m: ToWebview): string { return 'text' in m ? m.text : ''; }
