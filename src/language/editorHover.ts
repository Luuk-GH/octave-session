// Hover help in Octave editors: a name shows its usage and description from the session's own help (the same
// cached __vsc_sig__ answers as completion and the Command Window tooltip), a link to the defining file and, for
// Octave's own functions, a Documentation link. Octave is only asked while it is idle with nothing queued
// (background queries), and never started for a hover; later hovers reuse the cached answers while it is busy.
import * as path from 'path';
import * as vscode from 'vscode';
import type { SessionManager } from '../session';
import { HelpInfo } from './help';
import { DOC_BASE } from './manual';
import { parseDocument } from './providers';
import { escapeMarkdown, hoverWord, shortenMarkdown } from './signatures';

export const OPEN_DOC_COMMAND = 'octave.openDocumentation';

/** Open a page of Octave's online manual in the browser (only docs.octave.org addresses). */
export async function openDocumentation(url: unknown): Promise<void> {
  if (typeof url === 'string' && url.startsWith(DOC_BASE)) { await vscode.env.openExternal(vscode.Uri.parse(url)); }
}

/** The hover's Markdown: usage forms as code, the description, links to the documentation and the file. */
export function hoverMarkdown(info: HelpInfo): vscode.MarkdownString | undefined {
  if (!info.signatures.length && !info.docMd) { return undefined; }
  const md = new vscode.MarkdownString();
  md.isTrusted = { enabledCommands: [OPEN_DOC_COMMAND] };   // only the Documentation link's command
  if (info.signatures.length) {
    const sigs = info.signatures.slice(0, 8).map(s => s.label);
    if (info.signatures.length > 8) { sigs.push(`% … ${info.signatures.length - 8} more forms`); }
    md.appendCodeblock(sigs.join('\n'), 'octave');
  }
  if (info.docMd) { md.appendMarkdown(shortenMarkdown(info.docMd)); }
  const links: string[] = [];
  if (info.docUrl) {
    const args = encodeURIComponent(JSON.stringify([info.docUrl]));
    links.push(`[Documentation](command:${OPEN_DOC_COMMAND}?${args} "${info.docUrl}")`);
  }
  if (info.file) { links.push(`[${escapeMarkdown(path.basename(info.file))}](${vscode.Uri.file(info.file).toString()} "${info.file}")`); }
  if (links.length) { md.appendMarkdown(`\n\n${links.join(' · ')}`); }
  return md;
}

export function registerEditorHover(context: vscode.ExtensionContext, session: SessionManager): void {
  // Variables change with every command: their answers are kept only until the next prompt or debugger step.
  const vars = new Map<string, string | null>();
  context.subscriptions.push(
    session.onDidPrompt(p => { if (!p.hidden) { vars.clear(); } }),
    session.onDidExit(() => vars.clear()),
    vscode.debug.onDidChangeActiveStackItem(() => vars.clear()),
    vscode.commands.registerCommand(OPEN_DOC_COMMAND, openDocumentation),
    vscode.languages.registerHoverProvider({ language: 'octave' }, {
      provideHover: (doc, pos, token) => provideHover(session, vars, doc, pos, token),
    }),
  );
}

async function provideHover(session: SessionManager, vars: Map<string, string | null>, doc: vscode.TextDocument,
                            pos: vscode.Position, token: vscode.CancellationToken): Promise<vscode.Hover | undefined> {
  if (!vscode.workspace.getConfiguration('octave').get<boolean>('editorHover', true)) { return undefined; }
  const at = hoverWord(doc.lineAt(pos.line).text, pos.character);
  if (!at) { return undefined; }
  const parsed = parseDocument(doc);
  if (parsed.blockComments.some(b => pos.line >= b.start && pos.line <= b.end)) { return undefined; }
  const range = new vscode.Range(pos.line, at.start, pos.line, at.end);

  // A local function of this file (not its main function, which Octave's help describes): its declaration.
  const base = path.basename(doc.fileName, path.extname(doc.fileName));
  const local = parsed.functions.find(f => f.name === at.name);
  if (local && (local.name !== base || doc.isUntitled)) {
    const md = new vscode.MarkdownString().appendCodeblock(local.signature, 'octave').appendMarkdown('Function in this file');
    return new vscode.Hover(md, range);
  }

  // A workspace variable (of the current debug frame while stopped): its size and class.
  let v = vars.get(at.name);
  if (v === undefined) {
    const answer = await session.variableInfo(at.name);
    if (answer !== undefined) { vars.set(at.name, answer); v = answer; }
  }
  if (token.isCancellationRequested) { return undefined; }
  if (v) { return new vscode.Hover(new vscode.MarkdownString(`\`${at.name}\`: ${escapeMarkdown(v)} variable`), range); }

  const info = await session.helpFor(at.name);
  if (!info || token.isCancellationRequested) { return undefined; }
  const md = hoverMarkdown(info);
  return md && new vscode.Hover(md, range);
}
