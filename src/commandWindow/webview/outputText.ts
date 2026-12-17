// Text bookkeeping for the Command Window output: line counting, cutting text at line ends, per-command line caps
// and stderr colouring across chunks. Pure (no DOM, no VS Code), shared by the webview and the extension; unit-tested.

/** One command's output keeps its last this many lines; earlier lines are dropped (with a note). */
export const MAX_BLOCK_LINES = 10000;

export function countNewlines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) { n++; }
  return n;
}

/** Index just after the n-th line end of text, or -1 when it has fewer. */
export function afterNthNewline(text: string, n: number): number {
  let i = -1;
  for (let k = 0; k < n; k++) { i = text.indexOf('\n', i + 1); if (i < 0) { return -1; } }
  return i + 1;
}

/** Index where the last `n` lines of text start (a trailing unfinished line counts as one), 0 if it has no more. */
export function startOfLastLines(text: string, n: number): number {
  let i = text.endsWith('\n') ? text.length - 1 : text.length;
  for (let k = 0; k < n; k++) {
    i = text.lastIndexOf('\n', i - 1);
    if (i < 0) { return 0; }
  }
  return i + 1;
}

/**
 * Lines per DOM chunk of one command's output, oldest first, mirrored by the webview's chunk elements. Keeps the
 * count of lines dropped from the front when the output grows beyond `max` lines.
 */
export class ChunkLedger {
  readonly chunks: number[] = [];
  lines = 0;
  dropped = 0;

  newChunk(): void { this.chunks.push(0); }

  /** `n` line ends were added to the last chunk. */
  add(n: number): void {
    if (!this.chunks.length) { this.newChunk(); }
    this.chunks[this.chunks.length - 1] += n;
    this.lines += n;
  }

  get lastChunkLines(): number { return this.chunks[this.chunks.length - 1] ?? 0; }

  /** Drop whole chunks from the front (never the last one) until at most `max` lines are left: how many. */
  trim(max: number): number {
    let k = 0;
    while (this.lines > max && this.chunks.length - k > 1) {
      this.lines -= this.chunks[k];
      this.dropped += this.chunks[k];
      k++;
    }
    this.chunks.splice(0, k);
    return k;
  }

  /** Forget all chunks (they are all removed), counting their lines as dropped. */
  dropAll(): void {
    this.dropped += this.lines;
    this.lines = 0;
    this.chunks.length = 0;
  }
}

export type ErrClass = 'err' | 'warn' | 'dbg';
/** Colouring state of the error stream, kept across output chunks (a line may be split between two). */
export interface ErrState { lineOpen: boolean; cls: ErrClass; afterStop: boolean }
export const newErrState = (): ErrState => ({ lineOpen: false, cls: 'err', afterStop: false });

/**
 * Split error-stream text into lines (each keeps its \n) with their colour: warnings yellow (every line of the message
 * and their "called from" frames), errors red, the debugger's location ("stopped in ..." and the "N: code" line after it) dim. A line that a chunk boundary cut in
 * two keeps the colour of its first part.
 */
export function classifyErrLines(text: string, st: ErrState): { text: string; cls: ErrClass }[] {
  const out: { text: string; cls: ErrClass }[] = [];
  for (const seg of text.split(/(?<=\n)/)) {
    if (!seg) { continue; }
    let cls: ErrClass;
    if (st.lineOpen) {
      cls = st.cls;
    } else {
      const isStop = /^stopped in /.test(seg);
      const isCodeLine = st.afterStop && /^\d+: /.test(seg);
      st.afterStop = isStop;
      // Lines without a heading of their own belong to the message before them, until another one starts.
      const inWarning = st.cls === 'warn' && !/^(error|parse error|syntax error)\b/.test(seg);
      cls = isStop || isCodeLine ? 'dbg' : /^\s*warning:/.test(seg) || inWarning ? 'warn' : 'err';
    }
    st.cls = cls;
    st.lineOpen = !seg.endsWith('\n');
    out.push({ text: seg, cls });
  }
  return out;
}
