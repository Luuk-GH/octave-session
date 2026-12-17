// The Command Window webview: an HTML output area and a CodeMirror 6 input line. It only renders and
// edits; everything runs in the extension's shared Octave session (see ../provider.ts).
import { acceptCompletion, autocompletion, closeCompletion, Completion, CompletionContext, CompletionResult,
  completionStatus, currentCompletions, selectedCompletionIndex, setSelectedCompletion, startCompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history as undoHistory, historyKeymap, indentMore, insertNewlineAndIndent } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, StreamLanguage, StringStream, syntaxHighlighting } from '@codemirror/language';
import { octave } from '@codemirror/legacy-modes/mode/octave';
import { Annotation, Compartment, EditorState, Prec } from '@codemirror/state';
import { drawSelection, EditorView, hoverTooltip, keymap, placeholder, runScopeHandlers, Tooltip } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { completionPrefix, hoverWord } from '../../language/signatures';
import type { CompletionItem, FromWebview, HelpResult, InputMode, PathChoice, Snapshot, TestAction, ToWebview, WebviewSettings } from '../protocol';
import { helpDom } from './helpView';
import { createHistoryPopup } from './historyPopup';
import { createOutput } from './output';
import { pathArgument, splitTypedPath } from './pathArgs';
import { createSignatureBox } from './signatureBox';

declare function acquireVsCodeApi(): { postMessage(m: FromWebview): void };
const vscode = acquireVsCodeApi();
const post = (m: FromWebview) => vscode.postMessage(m);

const outputEl = document.getElementById('output')!;
const promptEl = document.getElementById('prompt')!;
const stopEl = document.getElementById('stop') as HTMLButtonElement;
const queueEl = document.getElementById('queue')!;
const sigEl = document.getElementById('sigbox')!;
const inputRowEl = document.getElementById('inputRow')!;
const testHooks = document.body.dataset.testHooks === 'true';

let settings: WebviewSettings = { collapseLongOutput: true, historyPopup: true };

let mode: InputMode = 'exited';
let inputSource: string | undefined;
let history: string[] = [];

// ---------------------------------------------------------------------------------------------------------
// Syntax highlighting (input line and echoed commands), with VS Code theme colours where available.

const octaveLanguage = StreamLanguage.define(octave);
const highlightStyle = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--cw-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--cw-string)' },
  { tag: t.number, color: 'var(--cw-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--cw-comment)', fontStyle: 'italic' },
  { tag: t.standard(t.variableName), color: 'var(--cw-builtin)' },
  { tag: t.operator, color: 'var(--cw-operator)' },
  { tag: t.bracket, color: 'var(--cw-bracket)' },
]);

/** Highlighted DOM for a piece of code (echoed commands in the output), using the same Octave tokenizer. */
function highlightedCode(code: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const parser = octave as unknown as { startState(): unknown; token(s: StringStream, st: unknown): string | null };
  const state = parser.startState();
  code.split('\n').forEach((line, n) => {
    if (n > 0) { frag.append('\n'); }
    const stream = new StringStream(line, 4, 2);
    while (!stream.eol()) {
      const start = stream.pos;
      const style = parser.token(stream, state);
      if (stream.pos === start) { stream.next(); }   // never loop without progress
      const text = line.slice(start, stream.pos);
      if (style && style !== 'variable') {
        const span = document.createElement('span');
        span.className = `tok-${style.split(' ')[0]}`;
        span.textContent = text;
        frag.append(span);
      } else {
        frag.append(text);
      }
      stream.start = stream.pos;
    }
  });
  return frag;
}

// ---------------------------------------------------------------------------------------------------------
// Output area (see output.ts)

const output = createOutput(outputEl, { settings: () => settings, mode: () => mode, highlight: highlightedCode });

outputEl.addEventListener('click', e => {
  const a = (e.target as HTMLElement).closest('a.link') as HTMLAnchorElement | null;
  if (a) {
    e.preventDefault();
    const line = a.dataset.line ? Number(a.dataset.line) : undefined;
    if (a.dataset.file) { post({ type: 'openFile', file: a.dataset.file, line }); }
    else if (a.dataset.func) { post({ type: 'openFunction', name: a.dataset.func, line }); }
  }
});
// A click in the output that does not select text puts the cursor back in the input line.
outputEl.addEventListener('mouseup', e => {
  if ((e.target as HTMLElement).closest('a, button')) { return; }
  if (!window.getSelection()?.toString()) { editor.focus(); }
});
// ---- commands waiting behind the running one ----
/** A command waiting behind the running one: shown dimmed under the output, with × to drop it, until it starts. */
function showQueued(id: number, text: string): void {
  const row = document.createElement('div');
  row.className = 'queued';
  row.dataset.id = String(id);
  const p = document.createElement('span');
  p.className = 'cmd-prompt';
  p.textContent = '>> ';
  const code = document.createElement('span');
  code.className = 'cmd-code';
  code.append(highlightedCode(text));
  const tag = document.createElement('span');
  tag.className = 'queued-tag';
  tag.textContent = 'queued';
  const x = document.createElement('button');
  x.className = 'queued-cancel';
  x.title = 'Remove from the queue';
  x.textContent = '×';
  x.addEventListener('click', () => { post({ type: 'cancelQueued', id }); editor.focus(); });
  row.append(p, code, tag, x);
  queueEl.append(row);
  queueEl.hidden = false;
}

function unqueue(id: number): void {
  queueEl.querySelector(`.queued[data-id="${id}"]`)?.remove();
  queueEl.hidden = !queueEl.childElementCount;
}

// ---- files dropped on the window ----
// Drop .mat files to load them, from Windows Explorer (or another app). Drags from VS Code's own Explorer never arrive
// here: VS Code blocks webviews during workbench drags (unless Shift is held), and even then the drop did not arrive
// (Chromium keeps drags between the workbench and the webview's process apart).
// The handlers run in the capture phase and stop the events there: VS Code's webview host listens on this window
// and would otherwise block the webview as soon as files are dragged over it, and CodeMirror would paste the file's
// bytes into the input line.
const DROP_TYPES = ['application/vnd.code.uri-list', 'resourceurls', 'codefiles', 'text/uri-list'];
const canDrop = (e: DragEvent) => !!e.dataTransfer && [...DROP_TYPES, 'Files'].some(t => e.dataTransfer!.types.includes(t));
for (const type of ['dragenter', 'dragover'] as const) {
  document.addEventListener(type, e => {
    if (!canDrop(e)) { return; }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = 'copy';
    document.body.classList.add('drop-target');
  }, true);
}
document.addEventListener('dragleave', e => { if (!e.relatedTarget) { document.body.classList.remove('drop-target'); } }, true);
document.addEventListener('drop', e => {
  document.body.classList.remove('drop-target');
  if (!canDrop(e)) { return; }
  e.preventDefault();
  e.stopPropagation();
  const dt = e.dataTransfer!;
  const uris = droppedUris(dt);
  if (uris.length || !dt.files.length) { post({ type: 'dropFiles', uris }); return; }
  // From outside VS Code the webview gets no path: the extension looks for the file by name, size and date and loads
  // that; only when it is not found (and the user agrees) are the bytes sent, to load a copy.
  const mats = [...dt.files].filter(f => /\.mat$/i.test(f.name));
  if (!mats.length) { post({ type: 'dropFiles', uris: [] }); return; }
  for (const f of mats) {
    const id = ++dropId;
    droppedFiles.set(id, f);
    post({ type: 'dropFileInfo', id, name: f.name, size: f.size, lastModified: f.lastModified });
  }
}, true);
let dropId = 0;
const droppedFiles = new Map<number, File>();
/** The extension found no such file and the user chose to load a copy: send its bytes. */
function sendDropBytes(id: number): void {
  const f = droppedFiles.get(id);
  droppedFiles.delete(id);
  f?.arrayBuffer().then(b => post({ type: 'dropFileData', id, name: f.name, data: new Uint8Array(b) }), () => undefined);
}

/** The file URIs in a drop: VS Code's own list (JSON array or lines), else the standard uri-list. */
function droppedUris(dt: DataTransfer): string[] {
  for (const t of DROP_TYPES) {
    const v = dt.getData(t).trim();
    if (!v) { continue; }
    if (v.startsWith('[')) { try { return (JSON.parse(v) as unknown[]).map(String); } catch { /* not JSON */ } }
    return v.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  }
  return [];
}

// The webview gets the focus (its tab clicked, the view shown, Alt+Tab back) without the input line having it,
// so CodeMirror draws no cursor: put the cursor in the input line, unless text is selected (to copy it).
window.addEventListener('focus', () => {
  if (!editor.hasFocus && !window.getSelection()?.toString()) { editor.focus(); }
});

// ---------------------------------------------------------------------------------------------------------
// Requests to the extension (completion, help)

let requestId = 0;
const waiting = new Map<number, (v: any) => void>();
function request<T>(msg: (id: number) => FromWebview, timeoutMs = 3000): Promise<T | null> {
  const id = ++requestId;
  return new Promise(res => {
    const timer = setTimeout(() => { waiting.delete(id); res(null); }, timeoutMs);
    waiting.set(id, v => { clearTimeout(timer); res(v); });
    post(msg(id));
  });
}
const canQuery = () => mode === 'ready' || mode === 'debug';

const helpCache = new Map<string, Promise<HelpResult | null>>();
function fetchHelp(name: string): Promise<HelpResult | null> {
  let p = helpCache.get(name);
  if (!p) {
    if (!canQuery()) { return Promise.resolve(null); }   // Octave is only asked when idle; known answers still show
    p = request<HelpResult>(id => ({ type: 'help', id, name }));
    helpCache.set(name, p);
    void p.then(r => { if (!r) { helpCache.delete(name); } });
  }
  return p;
}

// ---------------------------------------------------------------------------------------------------------
// Input line

const KIND_TYPE: Record<CompletionItem['kind'], string> = { v: 'variable', f: 'property', k: 'keyword', F: 'function' };

/**
 * File and folder names in a path argument (load('da, cd da; see pathArgs.ts), listed by the extension in Octave's
 * current folder or the folder typed so far. A folder ends in a separator: accepting it lists what is inside.
 */
async function pathCompletion(ctx: CompletionContext, from: number, typed: string, quote: '' | "'" | '"'): Promise<CompletionResult | null> {
  const choices = await request<PathChoice[]>(id => ({ type: 'completePaths', id, typed, quote }));
  if (!choices?.length || ctx.aborted) { return null; }
  const options: Completion[] = choices.map((c, i) => ({
    label: c.label,
    type: c.folder ? 'folder' : 'file',
    boost: -i / choices.length,   // keep the extension's order (folders first) among equally good matches
    apply: (view: EditorView, _c: Completion, a: number, b: number) => {
      view.dispatch({ changes: { from: a, to: b, insert: c.insert }, selection: { anchor: a + c.insert.length }, userEvent: 'input.complete' });
      if (c.folder) { setTimeout(() => startCompletion(view), 0); }
    },
  }));
  return { from: from + splitTypedPath(typed).dir.length, options, validFor: quote ? /^[^\\/'"]*$/ : /^[^\\/'"\s]*$/ };
}

async function completionSource(ctx: CompletionContext): Promise<CompletionResult | null> {
  // File names are listed by the extension (not Octave), so they also complete while a command runs.
  if (historyPopup.isOpen() || !(canQuery() || mode === 'busy')) { return null; }
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  const pa = pathArgument(before);
  if (pa) {
    const r = await pathCompletion(ctx, line.from + pa.start, pa.typed, pa.quote);
    if (r || ctx.aborted || pa.quote) { return r; }   // command syntax without a match: names (edit myfun)
  }
  if (!canQuery()) { return null; }
  const cp = completionPrefix(before);
  if (!cp) { return null; }
  const segment = before.slice(cp.segmentStart);
  if (!ctx.explicit && segment.length < 2 && !cp.prefix.includes('.')) { return null; }
  const items = await request<CompletionItem[]>(id => ({ type: 'complete', id, prefix: cp.prefix }));
  if (!items || ctx.aborted) { return null; }
  const seen = new Set<string>();
  const options: Completion[] = [];
  for (const it of items) {
    const label = it.label.slice(it.label.lastIndexOf('.') + 1);
    if (seen.has(label)) { continue; }
    seen.add(label);
    options.push({ label, type: KIND_TYPE[it.kind] ?? 'text', boost: it.kind === 'v' || it.kind === 'f' ? 2 : 0 });
  }
  return { from: line.from + cp.segmentStart, options, validFor: /^\w*$/ };
}

/** Hover over a name in the input line: its usage and description from Octave's help (and `which`). */
const helpHover = hoverTooltip((view, pos): Tooltip | null => {
  if (!canQuery()) { return null; }
  const line = view.state.doc.lineAt(pos);
  // Same word rules as the editor hover: not in strings or comments, not a field after a dot, not a keyword.
  const at = hoverWord(line.text, pos - line.from);
  if (!at) { return null; }
  const name = at.name;
  return {
    pos: line.from + at.start, end: line.from + at.end, above: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'help-tooltip';
      dom.textContent = '…';
      void fetchHelp(name).then(r => { dom.textContent = ''; dom.append(r ? helpDom(r, post) : document.createTextNode(`No help for ${name}`)); });
      return { dom };
    },
  };
}, { hoverTime: 400 });

// ---- history: the Command History pop-up (setting historyPopup), else Up/Down filtered by the typed prefix ----
const fromHistory = Annotation.define<boolean>();
let histIndex = -1;       // -1: editing a new line
let histDraft = '';

function setInput(view: EditorView, text: string, cursor = text.length): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    selection: { anchor: cursor },
    annotations: fromHistory.of(true),
  });
}

function historyMove(view: EditorView, delta: number): boolean {
  if (!history.length || mode === 'input') { return false; }
  const prefix = histIndex === -1 ? view.state.doc.toString() : histDraft;
  let idx = histIndex;
  if (idx === -1) { if (delta > 0) { return false; } histDraft = view.state.doc.toString(); idx = history.length; }
  for (;;) {
    idx += delta;
    if (idx < 0) { return true; }
    if (idx >= history.length) { histIndex = -1; setInput(view, histDraft); return true; }
    if (history[idx].startsWith(prefix) && history[idx] !== view.state.doc.toString()) {
      histIndex = idx;
      setInput(view, history[idx]);
      return true;
    }
  }
}

const historyPopup = createHistoryPopup({
  parent: inputRowEl,
  history: () => history,
  enabled: () => mode !== 'input' && mode !== 'more',
  highlight: highlightedCode,
  run: runCode,
  setInput,
  onOpen: v => { closeCompletion(v); signatureBox.hide('quiet'); },
  editor: () => editor,
});

/** Up on the first line: the pop-up (setting historyPopup) or the previous matching command on the line. */
function historyUp(view: EditorView): boolean {
  return settings.historyPopup ? historyPopup.open(view) : historyMove(view, -1);
}

/** Send one command, as if typed and Enter pressed (it joins the history). */
function runCode(code: string): void {
  if (!code.trim()) { return; }
  post({ type: 'submit', code });
  history.push(code);
}

function submit(view: EditorView): boolean {
  const code = view.state.doc.toString();
  if (!code.trim() && mode !== 'input' && mode !== 'more') { return true; }
  post({ type: 'submit', code });
  histIndex = -1;
  histDraft = '';
  if (mode !== 'input' && code.trim()) { history.push(code); }   // repeats too (the pop-up shows them as 2x)
  setInput(view, '');
  signatureBox.hide();
  return true;
}

const stop = () => { output.stop(); post({ type: 'stop' }); return true; };

/** Enter runs what is typed; only an entry picked in the completion list with the arrow keys goes on the line. */
function enterKey(v: EditorView): boolean {
  if (completionStatus(v.state) === 'active' && (selectedCompletionIndex(v.state) ?? -1) >= 0) { return acceptCompletion(v); }
  closeCompletion(v);
  return submit(v);
}
/** Tab: the selected entry, else the first. */
function acceptTopCompletion(v: EditorView): boolean {
  if ((selectedCompletionIndex(v.state) ?? -1) < 0) { v.dispatch({ effects: setSelectedCompletion(0) }); }
  return acceptCompletion(v);
}

/** Esc: close the completion list, else the signature box, else clear the line. */
function escapeKey(v: EditorView): boolean {
  if (completionStatus(v.state)) { return closeCompletion(v); }
  if (signatureBox.isOpen()) { signatureBox.hide('dismiss'); return true; }
  if (v.state.doc.length) { setInput(v, ''); histIndex = -1; return true; }
  return false;
}

const inputKeys = Prec.high(keymap.of([
  { key: 'Enter', run: enterKey },
  { key: 'Shift-Enter', run: insertNewlineAndIndent },
  {
    key: 'ArrowUp',
    run: v => completionStatus(v.state) === 'active' ? false
      : v.state.doc.lineAt(v.state.selection.main.head).number === 1 ? historyUp(v) : false,
  },
  {
    key: 'ArrowDown',
    run: v => completionStatus(v.state) === 'active' ? false
      : v.state.doc.lineAt(v.state.selection.main.head).number === v.state.doc.lines ? historyMove(v, 1) : false,
  },
  { key: 'Escape', run: escapeKey },
  {
    key: 'Tab',
    run: v => {
      if (completionStatus(v.state) === 'active') { return acceptTopCompletion(v); }
      const head = v.state.selection.main.head;
      const line = v.state.doc.lineAt(head);
      const before = line.text.slice(0, head - line.from);
      const cp = completionPrefix(before);
      if ((canQuery() && cp?.prefix) || ((canQuery() || mode === 'busy') && pathArgument(before))) { return startCompletion(v); }
      return indentMore(v);
    },
  },
  { key: 'Ctrl-c', run: v => (v.state.selection.main.empty && (mode === 'busy' || mode === 'input') ? stop() : false) },
  { key: 'Ctrl-l', run: () => { post({ type: 'clear' }); return true; } },
  { key: 'Alt-ArrowDown', run: () => signatureBox.flip(1) },
  { key: 'Alt-ArrowUp', run: () => signatureBox.flip(-1) },
]));

const theme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'inherit', fontSize: 'inherit' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'var(--cw-line-height)' },
  '.cm-content': { padding: '0', caretColor: 'var(--vscode-editorCursor-foreground)' },
  '.cm-line': { padding: '0' },
  // CodeMirror's 1.2 px cursor can vanish when scaled, and the theme variable may be missing: 2 px, with a fallback.
  '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--vscode-editorCursor-foreground, var(--vscode-foreground))', marginLeft: '-1px' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--vscode-editor-selectionBackground) !important' },
  '.cm-placeholder': { color: 'var(--vscode-input-placeholderForeground)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--vscode-editorBracketMatch-background)', outline: '1px solid var(--vscode-editorBracketMatch-border)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--vscode-editorHoverWidget-background)', color: 'var(--vscode-editorHoverWidget-foreground)',
    border: '1px solid var(--vscode-editorHoverWidget-border)', borderRadius: '3px',
  },
  '.cm-tooltip.cm-tooltip-autocomplete': {
    backgroundColor: 'var(--vscode-editorSuggestWidget-background)', color: 'var(--vscode-editorSuggestWidget-foreground)',
    border: '1px solid var(--vscode-editorSuggestWidget-border)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit', maxHeight: '14em' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--vscode-editorSuggestWidget-selectedBackground)',
    color: 'var(--vscode-editorSuggestWidget-selectedForeground, inherit)',
  },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: 'bold', color: 'var(--vscode-editorSuggestWidget-highlightForeground)' },
}, { dark: document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast') });

const placeholderSlot = new Compartment();

const editor = new EditorView({
  parent: document.getElementById('editor')!,
  state: EditorState.create({
    doc: '',
    extensions: [
      EditorView.cspNonce.of(document.body.dataset.nonce ?? ''),
      historyPopup.extensions,
      inputKeys,
      undoHistory(),
      drawSelection(),
      bracketMatching(),
      octaveLanguage,
      syntaxHighlighting(highlightStyle),
      autocompletion({ override: [completionSource], activateOnTyping: true, icons: true, defaultKeymap: true, maxRenderedOptions: 80,
        selectOnOpen: false, interactionDelay: 0 }),
      helpHover,
      placeholderSlot.of(placeholder('Type an Octave command')),
      keymap.of([...historyKeymap, ...defaultKeymap]),
      EditorView.lineWrapping,
      theme,
      EditorView.contentAttributes.of({ 'aria-label': 'Octave command', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
      EditorView.updateListener.of(u => {
        if (u.docChanged && !u.transactions.some(tr => tr.annotation(fromHistory))) {
          histIndex = -1;
          if (historyPopup.isOpen()) { historyPopup.refilter(u.state.doc.toString()); }
        }
        if (u.docChanged || u.selectionSet) { signatureBox.schedule(); }
      }),
    ],
  }),
});

// ---- signature box while typing a call (usage forms from Octave's help, the argument at the cursor in bold) ----
const signatureBox = createSignatureBox({
  el: sigEl,
  inputRow: inputRowEl,
  editor: () => editor,
  fetchHelp,
  post,
  enabled: () => canQuery() && !historyPopup.isOpen(),
});

// ---------------------------------------------------------------------------------------------------------
// Modes

function setMode(m: InputMode, source?: string): void {
  const wasRunning = mode === 'busy' || mode === 'input';
  mode = m;
  inputSource = source;
  output.modeChanged(m);
  promptEl.textContent = m === 'debug' ? 'K>>' : m === 'more' ? '' : m === 'input' ? '›' : '>>';
  promptEl.className = `mode-${m}`;
  document.body.dataset.mode = m;
  stopEl.hidden = !(m === 'busy' || m === 'input');
  const placeholderText = m === 'busy' ? 'Running… (Enter queues the next command)'
    : m === 'input' ? (source === 'pause' ? 'Paused: press Enter to continue' : 'Octave is waiting for input: type a value and press Enter')
      : m === 'more' ? 'Continue the statement (e.g. end)'
        : m === 'exited' ? 'No Octave session: type a command to start one'
          : m === 'debug' ? 'Paused in the debugger: dbstep, dbcont, dbquit, or any command'
            : 'Type an Octave command';
  editor.dispatch({ effects: placeholderSlot.reconfigure(placeholder(placeholderText)) });
  if (m === 'input' || (wasRunning && m !== 'busy')) {
    if (document.hasFocus()) { editor.focus(); }
  }
  if (!canQuery() && m !== 'busy') { closeCompletion(editor); }
  if (!canQuery()) { signatureBox.hide(); } else { signatureBox.schedule(); }
  if (m === 'input' || m === 'more') { historyPopup.close(); }   // the line now answers input(): no commands
}

stopEl.addEventListener('click', () => { stop(); editor.focus(); });

// ---------------------------------------------------------------------------------------------------------
// Messages from the extension

window.addEventListener('message', (e: MessageEvent<ToWebview>) => {
  const m = e.data;
  switch (m.type) {
    case 'config': settings = m.settings; break;   // applies to output blocks finished from now on
    case 'echo': output.echo(m.text, m.prompt); break;
    case 'queued': showQueued(m.id, m.text); break;
    case 'unqueued': unqueue(m.id); break;
    case 'sendDropBytes': sendDropBytes(m.id); break;
    case 'forgetDrop': droppedFiles.delete(m.id); break;
    case 'output': output.queueOutput(m.text, m.stream); break;
    case 'trimmed': output.trimmed(m.lines); break;
    case 'skipped': output.skipped(m.lines); break;
    case 'info': output.info(m.text); break;
    case 'echoInput': output.stdinEcho(m.text); break;
    case 'mode': setMode(m.mode, m.source); break;
    case 'clear': output.clear(); break;
    case 'history': history = [...m.entries]; break;
    case 'focus': editor.focus(); break;
    case 'completions': case 'help': case 'pathCompletions': {
      const v = m.type === 'completions' ? m.items : m.result;
      waiting.get(m.id)?.(v);
      waiting.delete(m.id);
      break;
    }
    case 'test': if (testHooks) { void runTest(m.id, m.action); } break;
  }
});

// ---------------------------------------------------------------------------------------------------------
// Test hooks (integration tests only)

async function runTest(id: number, a: TestAction): Promise<void> {
  let result: unknown = true;
  switch (a.kind) {
    case 'snapshot': result = snapshot(); break;
    case 'type': {
      if (a.text) { historyPopup.editKey(editor, { key: a.text[0] }); }   // as the real keydown does
      const end = editor.state.doc.length;
      editor.dispatch({ changes: { from: end, insert: a.text }, selection: { anchor: end + a.text.length }, userEvent: 'input.type' });
      break;
    }
    case 'key': {   // through the editor's keymaps (pop-ups, completion, input keys), as a real key press goes
      const parts = a.key.split('-');
      const name = parts.pop()!;
      const key = name === 'Space' ? ' ' : name;
      historyPopup.editKey(editor, { key });
      const ev = new KeyboardEvent('keydown', { key, shiftKey: parts.includes('Shift'), altKey: parts.includes('Alt'),
        ctrlKey: parts.includes('Ctrl'), bubbles: true, cancelable: true });
      result = runScopeHandlers(editor, ev, 'editor');
      break;
    }
    case 'historyClick': historyPopup.click(a.index, !!a.double, !!a.shift); break;
    case 'signatureCount': {
      const b = sigEl.querySelector('.sig-count');
      b?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      result = !!b;
      break;
    }
    case 'clickLink': {
      const links = outputEl.querySelectorAll('a.link');
      (links[a.index] as HTMLElement | undefined)?.click();
      result = !!links[a.index];
      break;
    }
    case 'toggleCollapse': {
      const btns = outputEl.querySelectorAll('button.toggle');
      (btns[a.index] as HTMLElement | undefined)?.click();
      result = !!btns[a.index];
      break;
    }
    case 'hoverShow': {   // move a synthetic mouse over the word so CodeMirror opens its hover tooltip
      const i = editor.state.doc.toString().indexOf(a.word);
      const c = i >= 0 ? editor.coordsAtPos(i + 1) : null;
      if (c) {
        const ev = { clientX: c.left + 3, clientY: (c.top + c.bottom) / 2, bubbles: true };
        editor.contentDOM.dispatchEvent(new MouseEvent('mousemove', ev));
        setTimeout(() => editor.contentDOM.dispatchEvent(new MouseEvent('mousemove', ev)), 50);
      }
      result = !!c;
      break;
    }
    case 'cancelQueued': {
      const btn = queueEl.querySelectorAll<HTMLElement>('button.queued-cancel')[a.index];
      result = !!btn;
      btn?.click();
      break;
    }
    case 'dropFile': {   // like Windows Explorer: a File (no path) over the input line; VS Code's host listens on window
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(a.base64), c => c.charCodeAt(0))], a.name, a.lastModified ? { lastModified: a.lastModified } : undefined));
      let reachedWindow = 0;
      const count = () => { reachedWindow++; };
      const types = ['dragenter', 'dragover', 'drop'];
      for (const type of types) { window.addEventListener(type, count); }
      const before = editor.state.doc.toString();
      for (const type of types) { editor.contentDOM.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })); }
      for (const type of types) { window.removeEventListener(type, count); }
      await new Promise(r => setTimeout(r, 100));
      result = { reachedWindow, inputChanged: editor.state.doc.toString() !== before };
      break;
    }
    case 'clickStop':
      result = !stopEl.hidden;
      stopEl.click();
      break;
    case 'hover': {
      const r = await fetchHelp(a.word);
      result = r ? helpDom(r, post).textContent : null;
      break;
    }
    case 'ping': break;
    case 'tail': result = output.tail(a.chars, mode, editor.state.doc.toString()); break;
    case 'copyText': result = output.copyText(); break;
  }
  post({ type: 'testResult', id, result });
}

function snapshot(): Snapshot {
  const links = [...outputEl.querySelectorAll<HTMLAnchorElement>('a.link')].map(a => ({
    text: a.textContent ?? '', file: a.dataset.file, func: a.dataset.func, line: a.dataset.line ? +a.dataset.line : undefined,
  }));
  const classes = new Set<string>();
  editor.contentDOM.querySelectorAll('.cm-line span').forEach(s => s.classList.forEach(c => classes.add(c)));
  const sig = signatureBox.state();
  return {
    text: output.fullText(),
    errorText: [...outputEl.querySelectorAll('.err')].map(e => e.textContent).join(''),
    mode,
    prompt: promptEl.textContent ?? '',
    input: editor.state.doc.toString(),
    links,
    collapsed: outputEl.querySelectorAll('.block.collapsed').length,
    completions: currentCompletions(editor.state).map(c => c.label),
    completionSelected: selectedCompletionIndex(editor.state) ?? -1,
    queued: [...queueEl.querySelectorAll('.queued .cmd-code')].map(e => e.textContent ?? ''),
    warningText: [...outputEl.querySelectorAll('.warn')].map(e => e.textContent).join(''),
    tooltip: sig.text,
    stopVisible: !stopEl.hidden,
    highlighted: [...classes],
    cursor: editor.state.selection.main.head,
    historyPopup: historyPopup.rowTexts(),
    historySelected: historyPopup.selectedTexts(),
    signature: sig.label,
    signatureActive: sig.active,
    signatureCount: sig.count,
    signatureDocLink: sig.docLink,
  };
}

void inputSource;
post({ type: 'ready' });
editor.focus();
