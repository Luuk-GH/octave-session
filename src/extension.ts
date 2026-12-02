import * as path from 'path';
import * as vscode from 'vscode';
import { CommandWindowProvider, registerCommandWindow } from './commandWindow/provider';
import { registerDebugger } from './debug';
import { registerCompletion } from './language/completion';
import { registerDiagnostics } from './language/diagnostics';
import { registerEditorHover } from './language/editorHover';
import { registerFormatting } from './language/formatProvider';
import { registerLanguageFeatures } from './language/providers';
import { registerNavigation } from './language/navigation';
import { McpHandle, registerMcp } from './mcp';
import { nextSectionLine, previousSectionLine, sectionAt } from './sections';
import { registerVariableViewer, VariableViewers } from './variableViewer/viewer';
import { registerWorkspaceView, WorkspaceProvider } from './workspaceView';
import { ReportedError, SessionManager } from './session';

let session: SessionManager | undefined;

export interface OctaveExtensionApi {
  session: SessionManager; mcp: McpHandle; workspace: WorkspaceProvider; commandWindow: CommandWindowProvider;
  viewers: VariableViewers;
}

export function activate(context: vscode.ExtensionContext): OctaveExtensionApi {
  const log = vscode.window.createOutputChannel('Octave Session', { log: true });
  session = new SessionManager(context, log);
  const s = session;

  const reg = (id: string, fn: (...args: any[]) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: any[]) => {
      try { await fn(...args); } catch (err) {
        log.error(`${id}: ${(err as Error).stack ?? err}`);
        if (!(err as ReportedError).reported) { void vscode.window.showErrorMessage(`Octave: ${(err as Error).message}`); }
      }
    }));

  reg('octave.runFile', (uri?: vscode.Uri) => runFile(s, uri));
  reg('octave.runSelection', () => runSelection(s));
  reg('octave.runSection', () => runSection(s));
  reg('octave.runSectionAndAdvance', () => runSection(s, true));
  reg('octave.nextSection', () => gotoSection(nextSectionLine));
  reg('octave.previousSection', () => gotoSection(previousSectionLine));
  reg('octave.addFolderToPath', (uri?: vscode.Uri) => folderCommand(s, uri, d => `addpath(${q(d)})`));
  reg('octave.addFolderAndSubfoldersToPath', (uri?: vscode.Uri) => folderCommand(s, uri, d => `addpath(genpath(${q(d)}))`));
  reg('octave.cdToFolder', (uri?: vscode.Uri) => folderCommand(s, uri, d => `cd(${q(d)})`));
  reg('octave.interrupt', () => s.interrupt());
  reg('octave.restart', () => s.restart());
  reg('octave.showTerminal', () => s.show());
  reg('octave.showRawTerminal', () => s.showTerminal());

  context.subscriptions.push(s, log);
  const commandWindow = registerCommandWindow(context, s, log);
  registerDebugger(context, s, log);
  registerLanguageFeatures(context);
  registerCompletion(context, s);
  registerEditorHover(context, s);
  registerNavigation(context, s);
  registerDiagnostics(context, s);
  registerFormatting(context);
  const workspace = registerWorkspaceView(context, s);
  const viewers = registerVariableViewer(context, s, log, workspace);
  checkMatlabAssociation(context);
  const mcp = registerMcp(context, s, log);
  return { session: s, mcp, workspace, commandWindow, viewers };
}

/**
 * The MathWorks MATLAB extension also claims .m files; then they open as "matlab" and none of this
 * extension's features apply. Offer (once) to open .m files as Octave.
 */
function checkMatlabAssociation(context: vscode.ExtensionContext): void {
  const KEY = 'octave.matlabAssociationAsked';
  const check = (doc: vscode.TextDocument) => {
    if (doc.languageId !== 'matlab' || !/\.m$/i.test(doc.fileName) || context.globalState.get(KEY)) { return; }
    void context.globalState.update(KEY, true);
    void vscode.window.showInformationMessage(
      'This .m file opened as MATLAB (another extension claims .m files). Open .m files as Octave to use Run, the debugger and completion?',
      'Use Octave for .m files', 'Not now').then(async choice => {
      if (choice !== 'Use Octave for .m files') { return; }
      const cfg = vscode.workspace.getConfiguration('files');
      const assoc = { ...(cfg.inspect<Record<string, string>>('associations')?.globalValue ?? {}), '*.m': 'octave' };
      await cfg.update('associations', assoc, vscode.ConfigurationTarget.Global);
      for (const d of vscode.workspace.textDocuments) {
        if (d.languageId === 'matlab' && /\.m$/i.test(d.fileName)) { await vscode.languages.setTextDocumentLanguage(d, 'octave'); }
      }
    });
  };
  vscode.workspace.textDocuments.forEach(check);
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(check));
}

export function deactivate(): void {
  session?.dispose();
  session = undefined;
}

/** Run File (F5 / ▶): save, then run the script in the base workspace. Untitled buffers run as a block. */
async function runFile(s: SessionManager, uri?: vscode.Uri): Promise<void> {
  let doc: vscode.TextDocument | undefined;
  if (uri) {
    doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString())
      ?? await vscode.workspace.openTextDocument(uri);
  } else {
    doc = vscode.window.activeTextEditor?.document;
  }
  if (!doc) { void vscode.window.showWarningMessage('Octave: no file to run.'); return; }

  if (doc.isUntitled || doc.uri.scheme !== 'file') {
    // Not a file on this disk (untitled, diff view, remote...): run the editor's text instead.
    await s.executeBlock(doc.getText(), `% run ${path.basename(doc.fileName)}`);
    return;
  }
  if (doc.isDirty && !(await doc.save())) { return; }
  // The script's name joins the command history, as in MATLAB (↑ runs it again from its folder or the path).
  // A file name Octave cannot call goes in as run('<path>').
  const file = doc.uri.fsPath, name = path.basename(file, path.extname(file));
  s.addHistory(/^[A-Za-z][A-Za-z0-9_]*$/.test(name) && /\.m$/i.test(file) ? name : `run('${file.replace(/'/g, "''")}')`);
  // Called by name from the script's folder, so breakpoints apply (a stop opens the debugger).
  await s.runScript(doc.uri.fsPath);
}

/** Run Selection (F9): the selection, or the current line when nothing is selected. */
async function runSelection(s: SessionManager): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) { return; }
  const doc = editor.document;
  const parts = editor.selections
    .slice()
    .sort((a, b) => a.start.compareTo(b.start))
    .map(sel => sel.isEmpty ? doc.lineAt(sel.active.line).text : doc.getText(sel));
  const code = parts.join('\n');
  if (!code.trim()) { return; }
  await s.executeBlock(code, abbreviate(code));
}

/** Run Section (Ctrl+Enter): the `%%` cell around the cursor. */
async function runSection(s: SessionManager, advance = false): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) { return; }
  const doc = editor.document;
  const lines: string[] = [];
  for (let i = 0; i < doc.lineCount; i++) { lines.push(doc.lineAt(i).text); }
  const sec = sectionAt(lines, editor.selection.active.line);
  const code = lines.slice(sec.start, sec.end + 1).join('\n');
  const label = sec.title ? `"${sec.title}"` : `#${sec.index}`;
  flashRange(editor, sec.start, sec.end);
  // Move first: the run may wait for Octave (or stop in the debugger), the cursor should not.
  if (advance) { moveCursor(editor, nextSectionLine(lines, sec.start)); }
  await s.executeBlock(code, `% section ${label} of ${path.basename(doc.fileName)} (lines ${sec.start + 1}-${sec.end + 1})`);
}

function moveCursor(editor: vscode.TextEditor, line: number | undefined): void {
  if (line === undefined) { return; }
  const pos = new vscode.Position(line, 0);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

/** Go to Next / Previous Section: move the cursor to the marker line of that section. */
function gotoSection(target: (lines: string[], line: number) => number | undefined): void {
  const editor = vscode.window.activeTextEditor;
  if (!editor) { return; }
  const lines: string[] = [];
  for (let i = 0; i < editor.document.lineCount; i++) { lines.push(editor.document.lineAt(i).text); }
  moveCursor(editor, target(lines, editor.selection.active.line));
}

/** Single-quoted Octave string (quotes doubled); forward slashes work for Windows paths too. */
function q(p: string): string {
  return `'${p.replace(/[\\]/g, '/').replace(/'/g, "''")}'`;
}

/** Explorer folder commands run visibly in the Command Window. Hidden from the palette (they need a folder). */
async function folderCommand(s: SessionManager, uri: vscode.Uri | undefined, code: (dir: string) => string): Promise<void> {
  if (!uri || uri.scheme !== 'file') { void vscode.window.showWarningMessage('Octave: right-click a folder in the Explorer.'); return; }
  await s.execute(code(uri.fsPath));
}

/** Echo text for the Command Window: short code is shown in full, long code is truncated. */
function abbreviate(code: string, maxLines = 8): string {
  const lines = code.replace(/\s+$/, '').split(/\r?\n/);
  if (lines.length <= maxLines) { return lines.join('\n'); }
  return [...lines.slice(0, maxLines - 1), `% … ${lines.length - maxLines + 1} more lines`].join('\n');
}

const flashDecoration = vscode.window.createTextEditorDecorationType({
  backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
  isWholeLine: true,
});

function flashRange(editor: vscode.TextEditor, start: number, end: number): void {
  editor.setDecorations(flashDecoration, [new vscode.Range(start, 0, end, 0)]);
  setTimeout(() => editor.setDecorations(flashDecoration, []), 400);
}
