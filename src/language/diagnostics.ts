// Syntax-error diagnostics for Octave files: when a file is opened or saved, the running session parses it without
// running it (__vsc_parse__ -> Octave's __parse_file__: nothing is executed, defined or cached) and a parse error is
// shown in the editor and the Problems panel. Like the hover, this never starts Octave and only asks while it is idle
// with nothing queued; files that could not be checked yet are checked once Octave is idle again (or has started).
import * as fs from 'fs';
import * as vscode from 'vscode';
import { octaveLiteral, parseRecords } from '../helpers';
import type { SessionManager } from '../session';
import { parseSyntaxError, syntaxErrorRange } from './syntaxError';

/** How long Octave must have been idle before a deferred check runs. */
const RETRY_QUIET_MS = 1500;

function tabUri(tab: vscode.Tab): string | undefined {
  return tab.input instanceof vscode.TabInputText ? tab.input.uri.toString() : undefined;
}

export function registerDiagnostics(context: vscode.ExtensionContext, session: SessionManager): void {
  const collection = vscode.languages.createDiagnosticCollection('octave');
  /** Files waiting for a check, by URI; the number tells a newer request (a save during a check) from the old one. */
  const pending = new Map<string, { doc: vscode.TextDocument; gen: number }>();
  let gen = 0;
  let flushing = false;

  const enabled = () => vscode.workspace.getConfiguration('octave.diagnostics').get<boolean>('syntaxCheck', true);
  const eligible = (doc: vscode.TextDocument) => doc.languageId === 'octave' && doc.uri.scheme === 'file';
  const idle = () => session.state === 'idle' || session.state === 'debug';

  const request = (doc: vscode.TextDocument) => {
    if (!eligible(doc)) { return; }
    if (!enabled()) { collection.delete(doc.uri); return; }
    pending.set(doc.uri.toString(), { doc, gen: ++gen });
    void flush();
  };

  const apply = (doc: vscode.TextDocument, out: string) => {
    const records = parseRecords(out);
    if (!records.length) { return; }   // no answer (no __parse_file__ in this Octave): leave as is
    const err = records.find(r => r[0] === 'ERR');
    const parsed = err ? parseSyntaxError(err[1] ?? '') : undefined;
    if (!parsed) { collection.delete(doc.uri); return; }
    // Columns refer to the file Octave read (the saved text), which may differ from an edited buffer.
    let lines: string[];
    try { lines = fs.readFileSync(doc.uri.fsPath, 'utf8').split(/\r?\n/); } catch { lines = doc.getText().split(/\r?\n/); }
    const r = syntaxErrorRange(lines, parsed);
    const d = new vscode.Diagnostic(new vscode.Range(r.line, r.start, r.line, r.end), parsed.message, vscode.DiagnosticSeverity.Error);
    d.source = 'octave';
    collection.set(doc.uri, [d]);
  };

  async function flush(): Promise<void> {
    if (flushing) { return; }
    flushing = true;
    try {
      while (pending.size && idle()) {
        const [key, item] = pending.entries().next().value as [string, { doc: vscode.TextDocument; gen: number }];
        if (item.doc.isClosed) { pending.delete(key); continue; }
        const r = await session.backgroundQuery(`__vsc_parse__(${octaveLiteral(item.doc.uri.fsPath)});`, 5000);
        if (!r) { break; }   // busy after all: tried again when Octave is idle
        if (pending.get(key)?.gen === item.gen) { pending.delete(key); }
        if (!item.doc.isClosed && enabled()) { apply(item.doc, r.out); }
      }
    } finally {
      flushing = false;
    }
  }

  // Files that could not be checked are retried once Octave has been idle for a moment after a command: not at the
  // prompt itself, which comes just before the finished command leaves Octave's queue (a query would still be
  // skipped) and is when the user starts typing in the Command Window (a check then would make completion's own
  // background queries skip). A command restarts the wait; hidden queries (completion, figure events) only start it
  // when none is running, so their steady stream while figures are open cannot postpone it forever.
  let retryTimer: NodeJS.Timeout | undefined;
  const schedule = (restart: boolean) => {
    if (retryTimer && !restart) { return; }
    clearTimeout(retryTimer);
    retryTimer = undefined;
    if (!pending.size) { return; }
    retryTimer = setTimeout(() => { retryTimer = undefined; if (idle()) { void flush(); } }, RETRY_QUIET_MS);
  };

  context.subscriptions.push(
    collection,
    { dispose: () => clearTimeout(retryTimer) },
    vscode.workspace.onDidOpenTextDocument(request),
    vscode.workspace.onDidSaveTextDocument(request),
    vscode.workspace.onDidCloseTextDocument(doc => { pending.delete(doc.uri.toString()); collection.delete(doc.uri); }),
    // A closed editor's document stays loaded for a while (no close event yet): clear when its last tab closes, and
    // check it again when a tab shows it again (no open event then).
    vscode.window.tabGroups.onDidChangeTabs(e => {
      const shown = new Set(vscode.window.tabGroups.all.flatMap(g => g.tabs).map(tabUri).filter(u => u));
      for (const u of e.closed.map(tabUri)) {
        if (u && !shown.has(u)) { pending.delete(u); collection.delete(vscode.Uri.parse(u)); }
      }
      for (const u of e.opened.map(tabUri)) {
        const doc = u && vscode.workspace.textDocuments.find(d => d.uri.toString() === u);
        if (doc && !pending.has(u) && !collection.has(doc.uri)) { request(doc); }
      }
    }),
    // (Also idle without a prompt event: the session's first prompt after starting.)
    session.onDidChangeState(s => {
      if (s === 'idle' || s === 'debug') { schedule(false); } else { clearTimeout(retryTimer); retryTimer = undefined; }
    }),
    session.onDidPrompt(p => schedule(!p.hidden)),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('octave.diagnostics.syntaxCheck')) { return; }
      if (enabled()) { vscode.workspace.textDocuments.forEach(request); } else { pending.clear(); collection.clear(); }
    }),
  );
  vscode.workspace.textDocuments.forEach(request);
}
