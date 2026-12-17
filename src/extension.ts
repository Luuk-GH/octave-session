import * as path from 'path';
import * as vscode from 'vscode';
import { changeFolder } from './changeFolder';
import { CommandWindowProvider, registerCommandWindow } from './commandWindow/provider';
import { registerDebugger } from './debug';
import { registerCompletion } from './language/completion';
import { registerDiagnostics } from './language/diagnostics';
import { registerEditorHover } from './language/editorHover';
import { registerFormatting } from './language/formatProvider';
import { registerLanguageFeatures } from './language/providers';
import { registerNavigation } from './language/navigation';
import { registerMatFileEditor } from './matFileEditor';
import { McpHandle, registerMcp } from './mcp';
import { octaveLiteral } from './helpers';
import { CodePart, lateFunctionHint } from './sectionCode';
import { nextSectionLine, previousSectionLine, sectionAt } from './sections';
import { registerVariableViewer, VariableViewers } from './variableViewer/viewer';
import { registerWorkspaceView, WorkspaceProvider } from './workspaceView';
import { ReportedError, SessionManager } from './session';

let session: SessionManager | undefined;

export interface OctaveExtensionApi {
  session: SessionManager; mcp: McpHandle; workspace: WorkspaceProvider; commandWindow: CommandWindowProvider;
  viewers: VariableViewers; dialogs: typeof dialogs;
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
  reg('octave.changeFolder', () => changeFolder(s));
  reg('octave.interrupt', () => s.interrupt());
  reg('octave.restart', () => s.restart());
  reg('octave.showTerminal', () => s.show());
  reg('octave.showRawTerminal', () => s.showTerminal());

  context.subscriptions.push(s, log);
  const commandWindow = registerCommandWindow(context, s, log);
  context.subscriptions.push(registerMatFileEditor(s));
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
  return { session: s, mcp, workspace, commandWindow, viewers, dialogs };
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
    await s.runCode(doc, [{ line: 0, text: doc.getText() }], `% run ${path.basename(doc.fileName)}`);
    return;
  }
  if (doc.isDirty && !(await doc.save())) { return; }
  const file = doc.uri.fsPath, name = path.basename(file, path.extname(file));
  // A file name Octave cannot call runs as run('<path>'); files of a package, class or private folder from there.
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || !/\.m$/i.test(file) || /[\\/]([+@][^\\/]*|private)$/i.test(path.dirname(file))) {
    s.addHistory(`run('${file.replace(/'/g, "''")}')`);
    await s.runScript(file);
    return;
  }
  if (!(await findable(s, file))) { return; }
  // The name runs it, and joins the command history, as in MATLAB: ↑ and Enter run it again.
  s.addHistory(name);
  let errors = '';
  const sub = s.onDidOutput(e => { if (e.stream === 'err' && errors.length < 10000) { errors += e.text; } });
  try { await s.runByName(file); } finally { sub.dispose(); }
  const hint = lateFunctionHint(doc.getText().split(/\r?\n/), errors, path.basename(file));
  if (hint) { s.note(hint); }
}

/** The question of F5; the tests answer it here. */
export const dialogs = {
  warning: (text: string, ...buttons: string[]): Thenable<string | undefined> => vscode.window.showWarningMessage(text, ...buttons),
};

/**
 * Whether Octave finds the file by its name. When it does not, the user chooses to add its folder to the path or to
 * make it the current folder, as in MATLAB: then the name also works in the Command Window, and for code that calls it.
 */
async function findable(s: SessionManager, file: string): Promise<boolean> {
  const wait = s.running ? vscode.window.setStatusBarMessage(`$(clock) ${path.basename(file)} runs when Octave is ready`) : undefined;
  let check: Awaited<ReturnType<SessionManager['runCheck']>>;
  try { check = await s.runCheck(file); } finally { wait?.dispose(); }
  if (!check) { return false; }   // Stop, or Octave is gone
  if (check === 'run') { return true; }
  const base = path.basename(file), add = 'Add to Path', change = 'Change Folder';
  if (check === 'variable') {
    void vscode.window.showErrorMessage(`Octave: ${base} cannot run by its name, as the workspace has a variable ${base.slice(0, -2)}. Clear the variable first.`);
    return false;
  }
  const choice = check === 'path'
    ? await dialogs.warning(`${base} is not in Octave's current folder or on its path.`, add, change)
    : await dialogs.warning(`Octave's current folder has another ${base}, which would run instead.`, change);
  if (!choice) { return false; }
  const r = await s.query(`${choice === add ? 'addpath' : 'cd'}(${octaveLiteral(path.dirname(file).replace(/\\/g, '/'))});`);
  const error = /^error: (.*)/m.exec(r.err)?.[1];
  if (error) { void vscode.window.showErrorMessage(`Octave: ${error}`); }
  return !error && r.kind !== 'cancelled';
}

/** Run Selection (F9): the selection, or the current line when nothing is selected. */
async function runSelection(s: SessionManager): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) { return; }
  const doc = editor.document;
  const parts: CodePart[] = editor.selections
    .slice()
    .sort((a, b) => a.start.compareTo(b.start))
    .map(sel => ({ line: sel.start.line, text: sel.isEmpty ? doc.lineAt(sel.active.line).text : doc.getText(sel) }));
  const code = parts.map(p => p.text).join('\n');
  if (!code.trim()) { return; }
  s.addHistory(code.replace(/\s+$/, ''));   // as MATLAB's Evaluate Selection: ↑ finds it
  await s.runCode(doc, parts, abbreviate(code));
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
  await s.runCode(doc, [{ line: sec.start, text: code }], `% section ${label} of ${path.basename(doc.fileName)} (lines ${sec.start + 1}-${sec.end + 1})`);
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
