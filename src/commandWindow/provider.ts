import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { shortFolder } from '../changeFolder';
import { ConsoleView } from '../consoleView';
import { findDroppedFile, loadMatBytes, loadMatFiles } from '../loadMat';
import { CommandWindowReveal, SessionManager } from '../session';
import { openDocumentation } from '../language/editorHover';
import { listPathChoices } from './pathCompletion';
import { OutputBatcher, ReplayLog } from './outputBatcher';
import { FromWebview, HelpResult, InputMode, TestAction, ToWebview, WebviewSettings } from './protocol';

const HISTORY_KEY = 'octave.commandWindow.history';
const HISTORY_MAX = 1000;
/** Rendered messages kept for replay when the webview is (re)created: about this many characters. */
const REPLAY_CHARS = 2_000_000;
/** Output chunks are collected and posted together at most this often. */
const OUTPUT_BATCH_MS = 16;

/**
 * The HTML Command Window: a webview in the bottom panel that shows the shared session (same process and
 * workspace as Run, the debugger, the terminal view and the MCP server). It is one of the session's console
 * views; everything it shows is also kept here, so a webview that is created later (or re-created) can replay it.
 */
export class CommandWindowProvider implements vscode.WebviewViewProvider, ConsoleView, CommandWindowReveal {
  static readonly viewId = 'octave.commandWindow';

  private view: vscode.WebviewView | undefined;
  private ready = false;
  private readonly replay = new ReplayLog(REPLAY_CHARS);
  private readonly batcher = new OutputBatcher(p => this.record({ type: 'output', text: p.text, stream: p.stream }), OUTPUT_BATCH_MS);
  private mode: InputMode = 'exited';
  private source: string | undefined;
  private folder: string | undefined;   // Octave's current folder, beside the view's title
  private basePrompt = '>>';   // 'K>>' while stopped in the debugger
  private history: string[];
  private readonly queued = new Map<number, string>();   // commands waiting behind the running one
  private testId = 0;
  private readonly testWaiters = new Map<number, (r: unknown) => void>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext, private readonly session: SessionManager,
              private readonly log: vscode.LogOutputChannel) {
    this.history = context.globalState.get<string[]>(HISTORY_KEY, []);
    this.disposables.push(session.addView(this));
    this.disposables.push(session.onDidChangeFolder(f => { this.folder = f; if (this.view) { this.view.description = shortFolder(f); } }));
    this.disposables.push(session.onDidSubmit.event(line => this.addHistory(line)));
    this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('octave.commandWindow')) { this.post({ type: 'config', settings: webviewSettings() }); }
    }));
    session.registerCommandWindow(this);
  }

  dispose(): void { this.batcher.dispose(); this.disposables.forEach(d => d.dispose()); }

  // ---------- vscode.WebviewViewProvider ----------

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.description = shortFolder(this.folder);
    const root = this.context.extensionUri;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(root, 'dist'), vscode.Uri.joinPath(root, 'media')],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m: FromWebview) => { void this.onMessage(m); }, undefined, this.disposables);
    view.onDidDispose(() => { if (this.view === view) { this.view = undefined; this.ready = false; } });
    view.onDidChangeVisibility(() => { if (view.visible) { this.post({ type: 'focus' }); } });
  }

  // ---------- CommandWindowReveal ----------

  reveal(preserveFocus: boolean): void {
    if (this.view) {
      if (!this.view.visible || !preserveFocus) { this.view.show(preserveFocus); }
      if (!preserveFocus) { this.post({ type: 'focus' }); }
      return;
    }
    // Not created yet: opening the view focuses it; give focus back to the editor if asked.
    const editor = vscode.window.activeTextEditor;
    void vscode.commands.executeCommand(`${CommandWindowProvider.viewId}.focus`).then(() => {
      if (preserveFocus && editor) { void vscode.window.showTextDocument(editor.document, editor.viewColumn, false); }
    });
  }

  // ---------- ConsoleView ----------

  echoCommand(display: string): void {
    const prompt = this.mode === 'more' ? '' : this.basePrompt;
    this.record({ type: 'echo', text: display, prompt });
  }

  queueCommand(id: number, display: string): void { this.queued.set(id, display); this.post({ type: 'queued', id, text: display }); }

  unqueueCommand(id: number): void { this.queued.delete(id); this.post({ type: 'unqueued', id }); }

  writeOutput(text: string, stream: 'out' | 'err'): void { this.batcher.push(text, stream); }

  showPrompt(kind: 'ready' | 'more' | 'debug'): void {
    if (kind !== 'more') { this.basePrompt = kind === 'debug' ? 'K>>' : '>>'; }
    this.setMode(kind);
  }

  setBusy(): void { this.setMode('busy'); }

  requestInput(source: string): void { this.setMode('input', source); }

  echoInput(text: string): void { this.record({ type: 'echoInput', text }); }

  info(text: string): void { this.record({ type: 'info', text }); }

  clearScreen(): void { this.clear(); }

  resetInput(): void { this.basePrompt = '>>'; this.setMode('exited'); }

  // ---------- commands ----------

  /** Clear the output area (the session and its workspace are not touched). */
  clear(): void {
    this.batcher.clear();
    this.replay.reset();
    this.post({ type: 'clear' });
  }

  /** Current input mode (for tests). */
  get inputMode(): InputMode { return this.mode; }

  /** Run a test action inside the webview and return its result (integration tests only). */
  async test(action: TestAction, timeoutMs = 5000): Promise<any> {
    if (!this.ready) { return undefined; }
    const id = ++this.testId;
    const result = new Promise(res => this.testWaiters.set(id, res));
    this.post({ type: 'test', id, action });
    return Promise.race([result, new Promise(r => setTimeout(() => r(undefined), timeoutMs))]);
  }

  /** Whether the webview has loaded and replayed. */
  get isReady(): boolean { return this.ready; }

  // ---------- internals ----------

  private setMode(mode: InputMode, source?: string): void {
    // After Stop: the prompt is back, say how much output was skipped (the webview adds what it dropped itself).
    if (mode !== 'busy' && this.batcher.isSkipping) { this.record({ type: 'skipped', lines: this.batcher.endSkip() }); }
    this.mode = mode;
    this.source = source;
    this.post({ type: 'mode', mode, source });
  }

  private record(msg: ToWebview): void {
    if (msg.type !== 'output') { this.batcher.flush(); }   // output collected so far comes first
    this.replay.push(msg);
    this.post(msg);
  }

  private post(msg: ToWebview): void {
    if (msg.type !== 'output' && msg.type !== 'test') { this.batcher.flush(); }
    if (this.view && this.ready) { void this.view.webview.postMessage(msg); }
  }

  addHistory(line: string): void {
    // Repeats are kept: the history pop-up shows a command repeated right after itself once, as "2x".
    if (!line.trim()) { return; }
    this.history.push(line);
    if (this.history.length > HISTORY_MAX) { this.history.splice(0, this.history.length - HISTORY_MAX); }
    void this.context.globalState.update(HISTORY_KEY, this.history);
    this.post({ type: 'history', entries: this.history });
  }

  private async onMessage(m: FromWebview): Promise<void> {
    try {
      switch (m.type) {
        case 'ready':
          this.ready = true;
          this.post({ type: 'config', settings: webviewSettings() });
          this.post({ type: 'history', entries: this.history });
          this.batcher.flush();   // into the replay first; posting below must not add to the list it walks
          for (const r of [...this.replay.messages]) { this.post(r); }
          for (const [id, text] of this.queued) { this.post({ type: 'queued', id, text }); }
          this.post({ type: 'mode', mode: this.mode, source: this.source });
          break;
        case 'submit':
          if (this.mode !== 'input') { this.addHistory(m.code); }
          await this.session.submitFromWindow(m.code, this);
          break;
        case 'stop':
          // A flood ends on screen at once: drop what was not sent yet, and what still arrives until the prompt.
          if (this.mode === 'busy') { this.batcher.skipUntilPrompt(); }
          await this.session.interrupt();
          break;
        case 'cancelQueued':
          this.session.cancelQueued(m.id);
          break;
        case 'dropFiles':
          this.loadDropped(m.uris);
          break;
        case 'dropFileInfo':
          await this.loadDroppedFromOutside(m.id, m.name, m.size, m.lastModified);
          break;
        case 'dropFileData':
          if (!(await loadMatBytes(this.session, m.name, bytesOf(m.data)))) { dropHint(); }
          break;
        case 'completePaths': {
          // Listed here in Node, so it also works while Octave is busy (with the folder it was last in).
          const cwd = this.mode === 'exited' ? undefined : await this.session.currentFolder();
          this.post({ type: 'pathCompletions', id: m.id, result: cwd ? await listPathChoices(cwd, m.typed, m.quote) : null });
          break;
        }
        case 'complete': {
          const ok = this.mode === 'ready' || this.mode === 'debug';
          const r = ok ? await this.session.completeNames(m.prefix) : undefined;
          this.post({ type: 'completions', id: m.id, items: r ? r.map(([label, kind]) => ({ label, kind })) : null });
          break;
        }
        case 'help':
          this.post({ type: 'help', id: m.id, result: await this.help(m.name) });
          break;
        case 'openFile':
          await this.open(vscode.Uri.file(m.file), m.line);
          break;
        case 'openFunction': {
          const section = this.session.sections.original(m.name);   // code run with Run Section
          const file = section ? undefined : await this.session.whichFile(m.name.split('>')[0]);
          if (section) { await this.open(section, m.line); }
          else if (file) { await this.open(vscode.Uri.file(file), m.line); }
          else { void vscode.window.setStatusBarMessage(`Octave: no file found for ${m.name} (Octave must be idle to look it up)`, 4000); }
          break;
        }
        case 'openDoc':
          await openDocumentation(m.url);
          break;
        case 'clear':
          this.clear();
          break;
        case 'testResult':
          this.testWaiters.get(m.id)?.(m.result);
          this.testWaiters.delete(m.id);
          break;
      }
    } catch (err) {
      this.log.error(`Command Window: ${(err as Error).stack ?? err}`);
      if (m.type === 'submit') { void vscode.window.showErrorMessage(`Octave: ${(err as Error).message}`); }
    }
  }

  /** .mat files dropped on the Command Window: load each one, as typed (other files are ignored). */
  private loadDropped(uris: string[]): void {
    // URIs (uri-list, resourceurls) or plain paths (VS Code's codefiles).
    const files = uris.map(u => { try { return /^[a-z][\w+.-]+:\/\//i.test(u) ? vscode.Uri.parse(u, true) : vscode.Uri.file(u); } catch { return undefined; } })
      .filter((u): u is vscode.Uri => !!u);
    if (!loadMatFiles(this.session, files)) { dropHint(); }
  }

  /** A .mat file dragged from outside VS Code (no path): load the file itself when it can be found, else offer a copy. */
  private async loadDroppedFromOutside(id: number, name: string, size: number, lastModified: number): Promise<void> {
    const found = await findDroppedFile(this.session, name, size, lastModified);
    if (found) { this.post({ type: 'forgetDrop', id }); loadMatFiles(this.session, [vscode.Uri.file(found)]); return; }
    const choice = await vscode.window.showInformationMessage(`${name} was not found in the workspace or Octave's current folder.`, 'Load a Copy');
    this.post(choice ? { type: 'sendDropBytes', id } : { type: 'forgetDrop', id });
  }

  private async help(name: string): Promise<HelpResult | null> {
    if (this.mode !== 'ready' && this.mode !== 'debug') { return null; }
    const info = await this.session.helpFor(name);
    if (!info || (!info.signatures.length && !info.doc)) { return null; }
    return { name, signatures: info.signatures.map(s => s.label), doc: info.doc, docMd: info.docMd, file: info.file, docUrl: info.docUrl };
  }

  private async open(uri: vscode.Uri, line?: number): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(uri);
    const pos = line && line > 0 ? new vscode.Position(Math.min(line - 1, doc.lineCount - 1), 0) : undefined;
    await vscode.window.showTextDocument(doc, {
      preview: false, selection: pos ? new vscode.Range(pos, pos) : undefined,
    });
  }

  private html(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const js = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'commandWindow.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'commandWindow.css'));
    const testHooks = process.env.OCTAVE_IT_RESULT ? 'true' : 'false';
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<title>Octave Command Window</title>
</head>
<body data-test-hooks="${testHooks}" data-nonce="${nonce}">
<div id="output" role="log" aria-live="polite" tabindex="-1"></div>
<div id="queue" hidden></div>
<div id="sigbox" role="tooltip" hidden></div>
<div id="inputRow">
  <span id="prompt">&gt;&gt;</span>
  <div id="editor"></div>
  <button id="stop" title="Stop the running command (Ctrl+C)" hidden><span class="stop-icon"></span>Stop</button>
</div>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}

function webviewSettings(): WebviewSettings {
  const c = vscode.workspace.getConfiguration('octave.commandWindow');
  return { collapseLongOutput: c.get<boolean>('collapseLongOutput', true), historyPopup: c.get<boolean>('historyPopup', true) };
}

/** Register the Command Window view and its commands. */
export function registerCommandWindow(context: vscode.ExtensionContext, session: SessionManager,
                                      log: vscode.LogOutputChannel): CommandWindowProvider {
  const provider = new CommandWindowProvider(context, session, log);
  context.subscriptions.push(
    provider,
    vscode.window.registerWebviewViewProvider(CommandWindowProvider.viewId, provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('octave.commandWindow.clear', () => provider.clear()),
    // Explorer: right-click .mat files (several when selected together) -> load them.
    vscode.commands.registerCommand('octave.loadMatFile', (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
      if (!loadMatFiles(session, uris?.length ? uris : uri ? [uri] : [])) { dropHint(); }
    }),
  );
  return provider;
}

function dropHint(): void {
  void vscode.window.setStatusBarMessage('Octave: only .mat files can be loaded this way', 4000);
}

/** The bytes of a dropped file as posted by the webview (a Uint8Array, or its ArrayBuffer). */
function bytesOf(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) { return data; }
  if (data instanceof ArrayBuffer) { return new Uint8Array(data); }
  if (ArrayBuffer.isView(data)) { return new Uint8Array(data.buffer, data.byteOffset, data.byteLength); }
  return new Uint8Array(0);
}
