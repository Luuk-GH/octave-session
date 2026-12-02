// Format Document / Format Selection for Octave files: re-indentation from the block structure and light whitespace
// clean-up (see format.ts). One TextEdit per changed line, so the line count and cursor positions are kept.
import * as vscode from 'vscode';
import { FormatOptions, formatLines, structureProblem } from './format';

function formatEdits(doc: vscode.TextDocument, options: vscode.FormattingOptions, range?: vscode.Range): vscode.TextEdit[] {
  const lines: string[] = [];
  for (let i = 0; i < doc.lineCount; i++) { lines.push(doc.lineAt(i).text); }
  const problem = structureProblem(lines);
  if (problem) {
    vscode.window.setStatusBarMessage(`Octave: not formatted: ${problem}`, 5000);
    return [];
  }
  const cfg = vscode.workspace.getConfiguration('octave.format', doc.uri);
  const o: FormatOptions = {
    tabSize: options.tabSize,
    insertSpaces: options.insertSpaces,
    functionIndent: cfg.get<FormatOptions['functionIndent']>('functionIndent', 'auto'),
    spaceAroundAssignment: cfg.get<boolean>('spaceAroundAssignment', true),
  };
  const sel = range && { start: range.start.line, end: range.end.line };
  const out = formatLines(lines, o, sel);
  const edits: vscode.TextEdit[] = [];
  out.forEach((text, i) => {
    if (text !== lines[i]) { edits.push(vscode.TextEdit.replace(doc.lineAt(i).range, text)); }
  });
  return edits;
}

export function registerFormatting(context: vscode.ExtensionContext): void {
  const selector: vscode.DocumentSelector = { language: 'octave' };
  context.subscriptions.push(
    vscode.languages.registerDocumentFormattingEditProvider(selector, {
      provideDocumentFormattingEdits: (doc, options) => formatEdits(doc, options),
    }),
    vscode.languages.registerDocumentRangeFormattingEditProvider(selector, {
      provideDocumentRangeFormattingEdits: (doc, range, options) => formatEdits(doc, options, range),
    }),
  );
}
