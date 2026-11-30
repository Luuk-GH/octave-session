import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { parseRecords } from '../helpers';
import { SessionManager } from '../session';
import { varsFromRecords, WorkspaceProvider, WorkspaceVar } from '../workspaceView';
import { blockQuery, metaQuery, parseBlock, parseMeta } from './model';
import { CELL_BLOCK, FromViewer, NUM_BLOCK, ToViewer, ViewerTestAction, ViewState } from './protocol';

const REFRESH_DELAY_MS = 100;
const QUERY_TIMEOUT_MS = 10000;

/**
 * Variable viewers ("Open Variable", like MATLAB's Variables editor): one editor tab per expression, showing the
 * value in the current workspace (the debugger's current frame while stopped, as the Workspace view does).
 * Octave is only asked through background queries, i.e. when it is idle at a prompt; it is never started for
 * this. Viewers refresh after each command and debugger stop, while visible (hidden ones when shown again).
 */
export class VariableViewers implements vscode.Disposable {
  private readonly panels = new Map<string, ViewerPanel>();
  private timer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext, readonly session: SessionManager,
              readonly log: vscode.LogOutputChannel) {
    this.disposables.push(
      session.onDidPrompt(p => { if (!p.hidden && p.kind !== 'more') { this.invalidateAll(); } }),
      session.onDidExit(() => this.panels.forEach(p => p.noSession())),
      session.onDidChangeState(() => this.panels.forEach(p => p.postBusy())),
      // `openvar NAME` in the Command Window (the command is still running: the viewer loads at its prompt).
      session.onDidRequestOpenVariable(expr => this.open(expr, true)),
      // Stepping, Debug Console input and Set Value go through hidden queries: follow the debugger too.
      vscode.debug.registerDebugAdapterTrackerFactory('octave', {
        createDebugAdapterTracker: () => ({
          onDidSendMessage: (m: { type?: string; event?: string; command?: string }) => {
            if ((m.type === 'event' && m.event === 'stopped')
              || (m.type === 'response' && (m.command === 'evaluate' || m.command === 'setVariable'))) {
              this.invalidateAll();
            }
          },
        }),
      }));
  }

  /** Open (or reveal) the viewer of an expression. */
  open(expr: string, preserveFocus = false): ViewerPanel {
    expr = expr.trim();
    const existing = this.panels.get(expr);
    if (existing) { existing.panel.reveal(undefined, preserveFocus); existing.invalidate(); return existing; }
    const p = new ViewerPanel(this, this.context, expr, preserveFocus);
    this.panels.set(expr, p);
    p.panel.onDidDispose(() => { if (this.panels.get(expr) === p) { this.panels.delete(expr); } });
    return p;
  }

  /** The open viewer of an expression (for tests). */
  get(expr: string): ViewerPanel | undefined { return this.panels.get(expr); }

  private invalidateAll(): void {
    if (this.timer) { clearTimeout(this.timer); }
    this.timer = setTimeout(() => { this.timer = undefined; this.panels.forEach(p => p.invalidate()); }, REFRESH_DELAY_MS);
  }

  dispose(): void {
    if (this.timer) { clearTimeout(this.timer); }
    this.panels.forEach(p => p.panel.dispose());
    this.disposables.forEach(d => d.dispose());
  }
}

export class ViewerPanel {
  readonly panel: vscode.WebviewPanel;
  private ready = false;
  private gen = 0;
  private dirty = true;
  private loading: Promise<void> | undefined;
  private testId = 0;
  private readonly testWaiters = new Map<number, (r: unknown) => void>();

  constructor(private readonly owner: VariableViewers, context: vscode.ExtensionContext, readonly expr: string,
              preserveFocus: boolean) {
    const root = context.extensionUri;
    this.panel = vscode.window.createWebviewPanel('octave.variableViewer', expr,
      { viewColumn: vscode.ViewColumn.Active, preserveFocus }, {
        enableScripts: true,
        enableFindWidget: true,
        // Keeps the fetched blocks and the scroll position when the tab is in the background.
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(root, 'dist'), vscode.Uri.joinPath(root, 'media')],
      });
    this.panel.iconPath = vscode.Uri.joinPath(root, 'media', 'workspace.svg');
    this.panel.webview.html = this.html(context.extensionUri);
    this.panel.webview.onDidReceiveMessage((m: FromViewer) => { void this.onMessage(m); });
    this.panel.onDidChangeViewState(() => { if (this.panel.visible && this.dirty) { void this.refresh(); } });
  }

  private get session(): SessionManager { return this.owner.session; }

  /** The value may have changed: reload now if visible, otherwise when shown. */
  invalidate(): void {
    this.dirty = true;
    if (this.panel.visible) { void this.refresh(); }
  }

  noSession(): void {
    this.dirty = true;
    this.post({ type: 'meta', gen: ++this.gen, expr: this.expr, state: 'noSession' });
  }

  postBusy(): void { this.post({ type: 'busy', busy: this.session.running }); }

  /** Whether the webview has loaded (for tests). */
  get isReady(): boolean { return this.ready; }

  /** Run a test action inside the webview and return its result (integration tests only). */
  async test(action: ViewerTestAction, timeoutMs = 5000): Promise<any> {
    if (!this.ready) { return undefined; }
    const id = ++this.testId;
    const result = new Promise(res => this.testWaiters.set(id, res));
    this.post({ type: 'test', id, action });
    return Promise.race([result, new Promise(r => setTimeout(() => r(undefined), timeoutMs))]);
  }

  private async refresh(): Promise<void> {
    if (!this.ready) { return; }
    if (this.loading) { await this.loading; }
    if (!this.dirty) { return; }
    const s = this.session.state;
    if (s === 'exited') { this.noSession(); return; }
    if (s !== 'idle' && s !== 'debug') { this.postBusy(); return; }  // the next prompt invalidates again
    this.dirty = false;
    this.loading = (async () => {
      const r = await this.session.backgroundQuery(metaQuery(this.expr, NUM_BLOCK, CELL_BLOCK), QUERY_TIMEOUT_MS);
      if (!r) { this.dirty = true; return; }
      const m = parseMeta(parseRecords(r.out), this.expr);
      this.post({ type: 'meta', gen: ++this.gen, expr: this.expr, state: m.state, meta: m.meta, message: m.message, blocks: m.blocks });
      this.postBusy();
    })().catch(err => { this.dirty = true; this.owner.log.warn(`variable viewer ${this.expr}: ${(err as Error).message}`); })
      .finally(() => { this.loading = undefined; });
    await this.loading;
  }

  private async fetch(m: Extract<FromViewer, { type: 'fetch' }>): Promise<void> {
    const fail = () => this.post({ type: 'blocks', gen: m.gen, page: m.page, blocks: [], failed: m.blocks });
    if (m.gen !== this.gen || !m.blocks.length) { fail(); return; }
    const r = await this.session.backgroundQuery(blockQuery(this.expr, m.page, m.blocks), QUERY_TIMEOUT_MS);
    if (!r) { fail(); this.dirty = true; return; }
    const recs = parseRecords(r.out);
    if (recs.some(x => x[0] === 'MISSING' || x[0] === 'ERR')) { fail(); this.invalidate(); return; }
    const blocks = recs.map(parseBlock).filter(b => !!b);
    const got = new Set(blocks.map(b => `${b!.r0}:${b!.c0}`));
    this.post({ type: 'blocks', gen: m.gen, page: m.page, blocks: blocks as any, failed: m.blocks.filter(b => !got.has(`${b.r0}:${b.c0}`)) });
  }

  private async onMessage(m: FromViewer): Promise<void> {
    try {
      switch (m.type) {
        case 'ready':
          this.ready = true;
          this.dirty = true;
          if (this.session.state === 'exited') { this.noSession(); } else {
            this.post({ type: 'meta', gen: ++this.gen, expr: this.expr, state: 'loading' as ViewState });
            await this.refresh();
          }
          break;
        case 'fetch': await this.fetch(m); break;
        case 'open': this.owner.open(m.expr); break;
        case 'copy': await vscode.env.clipboard.writeText(m.text); break;
        case 'testResult':
          this.testWaiters.get(m.id)?.(m.result);
          this.testWaiters.delete(m.id);
          break;
      }
    } catch (err) {
      this.owner.log.error(`variable viewer: ${(err as Error).stack ?? err}`);
    }
  }

  private post(msg: ToViewer): void {
    if (this.ready) { void this.panel.webview.postMessage(msg); }
  }

  private html(root: vscode.Uri): string {
    const webview = this.panel.webview;
    const nonce = crypto.randomBytes(16).toString('base64');
    const js = webview.asWebviewUri(vscode.Uri.joinPath(root, 'dist', 'variableViewer.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(root, 'media', 'variableViewer.css'));
    const testHooks = process.env.OCTAVE_IT_RESULT ? 'true' : 'false';
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<title>Octave variable</title>
</head>
<body data-test-hooks="${testHooks}">
<div id="bar"><span id="title"></span><span id="info"></span><span id="pager" hidden></span></div>
<div id="banner" role="status" hidden></div>
<div id="main">
  <div id="scroller" tabindex="0" role="grid" aria-label="Variable values" hidden><div id="content"><div id="layer"></div></div></div>
  <pre id="text" hidden></pre>
  <div id="struct" hidden></div>
  <div id="overlay" hidden></div>
</div>
<div id="status" aria-live="polite"></div>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}

/** Register the viewer and the Open Variable command (Workspace view item, Ctrl+D/Enter there, or Command Palette). */
export function registerVariableViewer(context: vscode.ExtensionContext, session: SessionManager,
                                       log: vscode.LogOutputChannel, workspace: WorkspaceProvider): VariableViewers {
  const viewers = new VariableViewers(context, session, log);
  context.subscriptions.push(viewers,
    vscode.commands.registerCommand('octave.workspace.open', async (v?: WorkspaceVar | string) => {
      const expr = typeof v === 'string' ? v : v?.expr ?? workspace.selected?.expr ?? await pickVariable(session);
      if (expr) { viewers.open(expr); }
    }));
  return viewers;
}

/** Quick pick of the workspace variables (only while Octave is idle: never starts or waits for it). */
async function pickVariable(session: SessionManager): Promise<string | undefined> {
  if (session.state === 'exited') {
    void vscode.window.showInformationMessage('Octave: no session is running, so there are no variables to open.');
    return undefined;
  }
  const r = await session.backgroundQuery('__vsc_vars__();', QUERY_TIMEOUT_MS);
  if (!r) {
    void vscode.window.showInformationMessage('Octave: wait for the running command to finish (or press Ctrl+C).');
    return undefined;
  }
  const vars = varsFromRecords(parseRecords(r.out), true);
  if (!vars.length) { void vscode.window.showInformationMessage('Octave: the workspace is empty.'); return undefined; }
  const pick = await vscode.window.showQuickPick(vars.map(v => ({ label: v.name, description: `${v.size} ${v.cls}`, detail: v.value })),
    { placeHolder: 'Variable to open', matchOnDescription: true });
  return pick?.label;
}
