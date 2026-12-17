// The Command Window's output area (DOM). Built to stay responsive when code prints a lot:
//  - output messages are queued and drawn once per frame (the first one at once), so keys and Stop are handled
//    however fast Octave prints;
//  - a command's output is split into chunks of CHUNK_LINES lines; full chunks use content-visibility: auto, so
//    the browser skips laying out and painting the ones out of view;
//  - one command keeps its last MAX_BLOCK_LINES lines (a note says how many earlier lines are not shown);
//  - Stop drops what is still queued and says how many lines it skipped.
import type { InputMode, Tail, WebviewSettings } from '../protocol';
import { afterNthNewline, ChunkLedger, classifyErrLines, countNewlines, ErrClass, MAX_BLOCK_LINES, newErrState,
  startOfLastLines } from './outputText';

/** Output blocks longer than this many lines are collapsed once their command finishes (collapseLongOutput). */
const COLLAPSE_LINES = 40;
/** Oldest blocks are dropped beyond this many. */
const MAX_BLOCKS = 1000;
/** Lines per chunk element: adding text only lays out the last chunk again. Matches contain-intrinsic-size (CSS). */
const CHUNK_LINES = 200;
/** "called from" frames of the extension's own helpers. */
const HELPER_FRAME = /^\s+__vsc_\w+__ at line \d+(?: column \d+)?\r?\n?/gm;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const CLEAR_SCREEN = /\x1b\[2J|\x1bc|\f/;
const fmt = (n: number) => n.toLocaleString('en-US');

export interface OutputHost {
  settings(): WebviewSettings;
  mode(): InputMode;
  /** Highlighted DOM for an echoed command. */
  highlight(code: string): DocumentFragment;
}

interface Block {
  el: HTMLElement; out: HTMLElement; done: boolean;
  ledger: ChunkLedger;
  chunk?: HTMLElement; chunkOpen: boolean;   // the chunk being filled; whether its last line is unfinished
  markerEl?: HTMLElement;                    // "… N earlier lines not shown"
}

export function createOutput(outputEl: HTMLElement, host: OutputHost) {
  let current: Block | undefined;
  const blockOf = new WeakMap<Element, Block>();   // for the test hook
  let errState = newErrState();
  let queue: { text: string; stream: 'out' | 'err' }[] = [];
  let queuedChars = 0;
  let scheduled = false;
  let lastDraw = -Infinity;
  const stats = { draws: 0, ms: 0, max: 0 };
  // Stop during a flood: stdout is dropped until the prompt returns, and counted.
  let stopping = false;
  let skippedHere = 0;
  let skippedThere = 0;
  let lastSkippedNote = '';

  // ---- scrolling ----
  const atBottom = () => outputEl.scrollHeight - outputEl.scrollTop - outputEl.clientHeight < 40;
  const scrollDown = (stick: boolean) => { if (stick) { outputEl.scrollTop = outputEl.scrollHeight; } };
  // The panel got smaller (restored from maximized, dragged): the browser keeps the distance from the top, which
  // would show older output. Stay at the bottom when the output was scrolled to the bottom before.
  let pinned = true;
  outputEl.addEventListener('scroll', () => { pinned = atBottom(); });
  new ResizeObserver(() => { if (pinned) { outputEl.scrollTop = outputEl.scrollHeight; } }).observe(outputEl);

  // ---- blocks and chunks ----
  function newBlock(): Block {
    finishBlock();
    const el = document.createElement('div');
    el.className = 'block';
    const out = document.createElement('pre');
    out.className = 'out';
    el.append(out);
    outputEl.append(el);
    while (outputEl.childElementCount > MAX_BLOCKS) { outputEl.firstElementChild!.remove(); }
    current = { el, out, done: false, ledger: new ChunkLedger(), chunkOpen: false };
    blockOf.set(el, current);
    return current;
  }

  const block = (): Block => current && !current.done ? current : newBlock();

  /** Where the next output goes: the current chunk, or a new one once it is full (only after a finished line). */
  function target(b: Block): HTMLElement {
    if (!b.chunk || (b.ledger.lastChunkLines >= CHUNK_LINES && !b.chunkOpen)) {
      if (b.chunk) {
        // Chunks are block elements: the line end before the next chunk is the block break itself (a "\n" left
        // at the end would add an empty line, also when the text is copied).
        dropTrailingNewline(b.chunk);
        b.chunk.classList.add('full');   // the browser may skip it while out of view (CSS content-visibility)
      }
      b.chunk = document.createElement('div');
      b.chunk.className = 'chunk';
      b.out.append(b.chunk);
      b.ledger.newChunk();
    }
    return b.chunk;
  }

  /** Count what was just added to the current chunk; beyond MAX_BLOCK_LINES drop the oldest chunks. */
  function added(b: Block, text: string): void {
    b.ledger.add(countNewlines(text));
    b.chunkOpen = !text.endsWith('\n');
    const k = b.ledger.trim(MAX_BLOCK_LINES);
    for (let i = 0; i < k; i++) { b.out.querySelector(':scope > .chunk')?.remove(); }
    if (k) { updateMarker(b); }
  }

  /** Drop every chunk of the block (its whole output so far is older than what is about to be drawn). */
  function dropAllChunks(b: Block): void {
    b.ledger.dropAll();
    b.out.querySelectorAll(':scope > .chunk').forEach(c => c.remove());
    b.chunk = undefined;
    b.chunkOpen = false;
  }

  function updateMarker(b: Block): void {
    if (!b.ledger.dropped) { return; }
    if (!b.markerEl) {
      b.markerEl = document.createElement('div');
      b.markerEl.className = 'info dropped';
      b.out.prepend(b.markerEl);
    }
    b.markerEl.textContent = `… ${fmt(b.ledger.dropped)} earlier lines not shown (a command keeps its last ${fmt(MAX_BLOCK_LINES)})`;
  }

  /** Collapse a finished block whose output is long (setting collapseLongOutput); a button shows it all again. */
  function finishBlock(): void {
    const b = current;
    if (!b || b.done) { return; }
    b.done = true;
    if (!host.settings().collapseLongOutput) { return; }
    const lines = b.ledger.lines + (b.chunkOpen ? 1 : 0);
    if (lines <= COLLAPSE_LINES) { return; }
    b.el.classList.add('collapsible', 'collapsed');
    const btn = document.createElement('button');
    btn.className = 'toggle';
    const label = () => { btn.textContent = b.el.classList.contains('collapsed') ? `▸ Show all ${fmt(lines)} lines` : '▴ Collapse output'; };
    label();
    btn.addEventListener('click', () => { b.el.classList.toggle('collapsed'); label(); });
    b.el.append(btn);
  }

  // ---- drawing ----
  function draw(text: string, stream: 'out' | 'err'): void {
    const cls = CLEAR_SCREEN.exec(text);
    if (cls) {   // clc
      clear();
      text = text.slice(cls.index + cls[0].length);
    }
    text = text.replace(ANSI, '').replace(/\r\n/g, '\n').replace(/\r/g, '');
    if (stream === 'err') { text = text.replace(HELPER_FRAME, ''); }
    if (!text) { return; }
    const b = block();
    // More than a whole block's worth at once (a burst, or a replay): only its last lines would survive the
    // cap, so the earlier ones are never put in the page.
    const n = countNewlines(text);
    if (n >= MAX_BLOCK_LINES) {
      const start = startOfLastLines(text, MAX_BLOCK_LINES);
      dropAllChunks(b);
      b.ledger.dropped += countNewlines(text.slice(0, start));
      text = text.slice(start);
      updateMarker(b);
    }
    if (stream === 'err') {
      for (const seg of classifyErrLines(text, errState)) { append(b, seg.text, seg.cls); }
    } else {
      errState.lineOpen = false;
      append(b, text);
    }
  }

  /** Append text to the block, filling the current chunk up to CHUNK_LINES lines, then the next. */
  function append(b: Block, text: string, cls?: ErrClass): void {
    let rest = text;
    while (rest) {
      const t = target(b);
      const cut = afterNthNewline(rest, Math.max(1, CHUNK_LINES - b.ledger.lastChunkLines));
      const piece = cut < 0 ? rest : rest.slice(0, cut);
      rest = cut < 0 ? '' : rest.slice(cut);
      const content = linkify(piece, !!cls);
      if (cls) {
        // One span per run of lines with the same colour (not one per line).
        const last = t.lastChild as HTMLElement | null;
        if (last instanceof HTMLSpanElement && last.className === cls) { appendTo(last, content); }
        else { const span = document.createElement('span'); span.className = cls; span.append(content); t.append(span); }
      } else {
        appendTo(t, content);
      }
      added(b, piece);
    }
  }

  function queueOutput(text: string, stream: 'out' | 'err'): void {
    if (stopping && stream === 'out') { skippedHere += countNewlines(text); return; }
    const last = queue[queue.length - 1];
    if (last?.stream === stream) { last.text += text; } else { queue.push({ text, stream }); }
    queuedChars += text.length;
    if (scheduled) { return; }
    if (performance.now() - lastDraw > 16) { flush(); return; }
    scheduled = true;
    requestAnimationFrame(flush);
    setTimeout(flush, 100);   // requestAnimationFrame does not run while the panel is hidden
  }

  /** Draw what is queued (also before any other message, which keeps the order). */
  function flush(): void {
    scheduled = false;
    if (!queue.length) { return; }
    const t0 = performance.now();
    const stick = atBottom();
    const q = queue;
    queue = [];
    queuedChars = 0;
    for (const o of q) { draw(o.text, o.stream); }
    scrollDown(stick);
    lastDraw = performance.now();
    const ms = lastDraw - t0;
    stats.draws++;
    stats.ms += ms;
    stats.max = Math.max(stats.max, ms);
  }

  // ---- other content ----
  function echo(text: string, prompt: string): void {
    flush();
    const b = newBlock();
    errState = newErrState();   // the colour of a warning ends with its command
    const cmd = document.createElement('div');
    cmd.className = 'cmd';
    const p = document.createElement('span');
    p.className = 'cmd-prompt';
    p.textContent = prompt ? prompt + ' ' : '';
    const code = document.createElement('span');
    code.className = 'cmd-code';
    code.append(host.highlight(text));
    cmd.append(p, code);
    b.el.insertBefore(cmd, b.out);
    scrollDown(true);
  }

  function stdinEcho(text: string): void {
    flush();
    const b = block();
    const span = document.createElement('span');
    span.className = 'stdin';
    span.textContent = text + '\n';
    target(b).append(span);
    added(b, text + '\n');
    scrollDown(true);
  }

  function info(text: string, cls = ''): HTMLElement {
    flush();
    finishBlock();
    const div = document.createElement('div');
    div.className = cls ? `info ${cls}` : 'info';
    div.textContent = text;
    outputEl.append(div);
    current = undefined;
    scrollDown(true);
    return div;
  }

  /** Replay: the extension dropped this many earlier lines of the current command's output. */
  function trimmed(lines: number): void {
    flush();
    const b = block();
    b.ledger.dropped += lines;
    updateMarker(b);
  }

  function clear(): void {
    queue = [];
    queuedChars = 0;
    lastSkippedNote = '';
    outputEl.textContent = '';
    current = undefined;
  }

  // ---- Stop ----
  /** Stop was pressed: while a command runs, drop the output still queued and skip stdout until the prompt. */
  function stop(): void {
    if (host.mode() !== 'busy') { return; }
    stopping = true;
    queue = queue.filter(o => o.stream === 'err' || ((skippedHere += countNewlines(o.text)), false));
    queuedChars = queue.reduce((s, o) => s + o.text.length, 0);
  }

  /** The extension skipped this many lines after Stop (sent before the prompt; also replayed). */
  function skipped(lines: number): void {
    if (stopping) { skippedThere += lines; return; }
    if (lines) { skippedNote(lines); }
  }

  function skippedNote(lines: number): void {
    lastSkippedNote = `… ${fmt(lines)} lines of output skipped after Stop`;
    info(lastSkippedNote, 'skipped');
  }

  /** The input mode changed: a prompt ends a block, and ends skipping after Stop. */
  function modeChanged(m: InputMode): void {
    flush();
    if (stopping && m !== 'busy') {
      stopping = false;
      const n = skippedHere + skippedThere;
      skippedHere = skippedThere = 0;
      if (n) { skippedNote(n); }
    }
    if (m === 'ready' || m === 'debug' || m === 'exited') { finishBlock(); }
  }

  /** Test hook: a cheap look at the end of the output. */
  function tail(chars: number, mode: InputMode, input: string): Tail {
    const blocks = outputEl.querySelectorAll<HTMLElement>(':scope > .block');
    const b = blocks[blocks.length - 1];
    const chunks = b?.querySelectorAll(':scope pre.out > .chunk');
    let text = '';
    for (let i = (chunks?.length ?? 0) - 1; i >= 0 && text.length < chars; i--) {
      text = chunks![i].textContent + (text && !chunks![i].textContent!.endsWith('\n') ? '\n' : '') + text;
    }
    const errs = outputEl.querySelectorAll('.err');
    const r: Tail = {
      tail: text.slice(-chars), marker: b?.querySelector('.dropped')?.textContent ?? '', skipped: lastSkippedNote,
      head: (chunks?.[0]?.textContent ?? '').slice(0, chars), blockLines: (b && blockOf.get(b)?.ledger.lines) ?? -1,
      collapsed: !!b?.classList.contains('collapsed'),
      mode, input, nodes: outputEl.getElementsByTagName('*').length, heap: (performance as any).memory?.usedJSHeapSize,
      queued: queuedChars, errorTail: (errs[errs.length - 1]?.textContent ?? '').slice(-chars),
      draws: stats.draws, drawMs: Math.round(stats.ms), drawMax: Math.round(stats.max),
    };
    stats.draws = stats.ms = stats.max = 0;
    return r;
  }

  /** Test hooks: innerText leaves out chunks that content-visibility skips (out of view), so they are shown first. */
  function fullText(): string {
    outputEl.classList.add('show-all');
    try { return outputEl.innerText; } finally { outputEl.classList.remove('show-all'); }
  }

  /** Test hook: what copying the whole output would put on the clipboard (selection serialization). */
  function copyText(): string {
    const sel = window.getSelection()!;
    sel.selectAllChildren(outputEl);
    const text = sel.toString();
    sel.removeAllRanges();
    return text;
  }

  return { queueOutput, flush, echo, stdinEcho, info: (t: string) => { info(t); }, trimmed, clear, stop, skipped, modeChanged, tail,
    fullText, copyText };
}

function appendTo(el: HTMLElement, content: DocumentFragment | string): void {
  // Plain text joins the last text node: a flood of small draws does not leave thousands of nodes behind.
  if (typeof content === 'string') {
    const last = el.lastChild;
    if (last instanceof Text) { last.appendData(content); } else { el.append(content); }
  } else {
    el.append(content);
  }
}

function dropTrailingNewline(el: Node): void {
  let n: Node | null = el.lastChild;
  while (n && n.nodeType !== Node.TEXT_NODE) { n = n.lastChild; }
  if (n?.textContent?.endsWith('\n')) { n.textContent = n.textContent.slice(0, -1); }
}

// ---- file:line links ----

type Hit = { file?: string; func?: string; line?: number; start: number; end: number };
const WIN_PATH = String.raw`[A-Za-z]:[\\/][^\s"'<>|*?\[\]]*?\.m`;
const WIN_PATH_SPACES = String.raw`[A-Za-z]:[\\/][^"'<>|*?\[\]\n]*?\.m`;
const LINK_PATTERNS: { re: RegExp; make: (m: RegExpExecArray) => Hit }[] = [
  // parse error near line 3 of file C:\x\y.m
  { re: new RegExp(String.raw`line (\d+)(?:, column \d+)? of file (${WIN_PATH_SPACES})`, 'g'),
    make: m => ({ file: m[2], line: +m[1], start: m.index, end: m.index + m[0].length }) },
  // stopped in f at line 3 [C:\x\y.m]
  { re: new RegExp(String.raw`at line (\d+) \[(${WIN_PATH_SPACES})\s*\]`, 'g'),
    make: m => ({ file: m[2], line: +m[1], start: m.index, end: m.index + m[0].length }) },
  // 'f' is a function from the file C:\Program Files\...\f.m
  { re: new RegExp(String.raw`from the file (${WIN_PATH_SPACES})$`, 'gm'),
    make: m => ({ file: m[1], start: m.index + m[0].length - m[1].length, end: m.index + m[0].length }) },
  // any C:\path\file.m (optionally :line)
  { re: new RegExp(String.raw`(${WIN_PATH})(?::(\d+))?`, 'g'),
    make: m => ({ file: m[1], line: m[2] ? +m[2] : undefined, start: m.index, end: m.index + m[0].length }) },
  // /unix/path/file.m (optionally :line)
  { re: /(?<![\w.])(\/[^\s"'<>|*?:]+\.m)(?::(\d+))?/g,
    make: m => ({ file: m[1], line: m[2] ? +m[2] : undefined, start: m.index, end: m.index + m[0].length }) },
];
// "called from" frame of an error:   myfun at line 12 column 5
const FRAME = /^(\s+)([A-Za-z_][\w.>@\/-]*) at line (\d+)(?: column \d+)?$/gm;

/** Text with file:line links; plain text (no regex work) when it cannot contain one, as for most floods. */
function linkify(text: string, isErr: boolean): DocumentFragment | string {
  const paths = text.includes('.m');
  const frames = isErr && text.includes(' at line ');
  if (!paths && !frames) { return text; }
  const hits: Hit[] = [];
  const add = (h: Hit) => { if (!hits.some(o => h.start < o.end && o.start < h.end)) { hits.push(h); } };
  if (paths) {
    for (const p of LINK_PATTERNS) {
      p.re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = p.re.exec(text))) { add(p.make(m)); }
    }
  }
  if (frames) {
    FRAME.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FRAME.exec(text))) {
      const start = m.index + m[1].length;
      add({ func: m[2], line: +m[3], start, end: m.index + m[0].length });
    }
  }
  if (!hits.length) { return text; }
  hits.sort((a, b) => a.start - b.start);
  const frag = document.createDocumentFragment();
  let pos = 0;
  for (const h of hits) {
    if (h.start > pos) { frag.append(text.slice(pos, h.start)); }
    const a = document.createElement('a');
    a.className = 'link';
    a.textContent = text.slice(h.start, h.end);
    a.title = h.file ? `Open ${h.file}${h.line ? ` at line ${h.line}` : ''}` : `Open ${h.func}${h.line ? ` at line ${h.line}` : ''}`;
    if (h.file) { a.dataset.file = h.file; }
    if (h.func) { a.dataset.func = h.func; }
    if (h.line) { a.dataset.line = String(h.line); }
    frag.append(a);
    pos = h.end;
  }
  if (pos < text.length) { frag.append(text.slice(pos)); }
  return frag;
}
