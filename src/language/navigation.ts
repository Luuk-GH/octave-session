// Go to Definition, Find References and Rename Symbol for Octave files, on top of the scanner in symbols.ts.
// Variables are resolved per scope (script, function, anonymous function). Functions defined in the file are found
// there; others through the live session's `which` (a background query: never starts Octave, never waits behind a
// running command) or, when Octave is busy or not running, a NAME.m file in the workspace.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { SessionManager } from '../session';
import { parse } from './parser';
import { analyze, Analysis, functionOccurrences, isValidName, Occurrence, symbolAt, SymbolAt, variableOccurrences } from './symbols';

const EXCLUDE = '**/node_modules/**';
const NAME = /^[A-Za-z]\w*$/;

export function registerNavigation(context: vscode.ExtensionContext, session: SessionManager): void {
  const selector: vscode.DocumentSelector = { language: 'octave' };
  context.subscriptions.push(
    vscode.languages.registerDefinitionProvider(selector, {
      provideDefinition: (doc, pos, token) => provideDefinition(session, doc, pos, token),
    }),
    vscode.languages.registerReferenceProvider(selector, {
      provideReferences: (doc, pos, ctx) => provideReferences(doc, pos, ctx.includeDeclaration),
    }),
    vscode.languages.registerRenameProvider(selector, {
      prepareRename: (doc, pos) => prepareRename(doc, pos),
      provideRenameEdits: (doc, pos, newName) => provideRenameEdits(doc, pos, newName),
    }),
  );
}

// ---------- documents ----------

const cache = new WeakMap<vscode.TextDocument, { version: number; a: Analysis }>();

function docLines(doc: vscode.TextDocument): string[] {
  const lines: string[] = [];
  for (let i = 0; i < doc.lineCount; i++) { lines.push(doc.lineAt(i).text); }
  return lines;
}

function analysisOf(doc: vscode.TextDocument): Analysis {
  const hit = cache.get(doc);
  if (hit && hit.version === doc.version) { return hit.a; }
  const a = analyze(docLines(doc));
  cache.set(doc, { version: doc.version, a });
  return a;
}

/** A file's lines: from the editor when it is open (unsaved changes included), else from disk. */
async function readLines(uri: vscode.Uri): Promise<string[] | undefined> {
  const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
  if (open) { return docLines(open); }
  try { return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8').split(/\r?\n/); } catch { return undefined; }
}

async function analysisOfUri(uri: vscode.Uri): Promise<Analysis | undefined> {
  const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
  if (open) { return analysisOf(open); }
  const lines = await readLines(uri);
  return lines && analyze(lines);
}

const baseName = (p: string) => path.basename(p, path.extname(p));
const range = (o: { line: number; col: number; length: number }) => new vscode.Range(o.line, o.col, o.line, o.col + o.length);

function symbolAtPos(doc: vscode.TextDocument, pos: vscode.Position): { a: Analysis; sym?: SymbolAt } {
  const a = analysisOf(doc);
  return { a, sym: symbolAt(a, pos.line, pos.character) };
}

/** A function defined in this file that is not its main function: only this file can call it. */
function isLocalFunction(doc: vscode.TextDocument, a: Analysis, name: string): boolean {
  return a.parsed.functions.some(f => f.name === name) && (doc.isUntitled || baseName(doc.fileName) !== name);
}

// ---------- Go to Definition ----------

async function provideDefinition(session: SessionManager, doc: vscode.TextDocument, pos: vscode.Position,
                                 token: vscode.CancellationToken): Promise<vscode.Location[] | undefined> {
  const { a, sym } = symbolAtPos(doc, pos);
  if (!sym || (sym.role !== 'variable' && sym.role !== 'function')) { return undefined; }
  const t = sym.token;
  if (sym.role === 'variable') {
    const def = a.scopes[t.scope].vars.get(t.text)!;
    return [new vscode.Location(doc.uri, range({ line: def.line, col: def.col, length: def.text.length }))];
  }
  const name = t.text;
  const local = t.fnDef ?? a.parsed.functions.find(f => f.name === name);
  if (local) { return [new vscode.Location(doc.uri, new vscode.Range(local.nameLine, local.nameCol, local.nameLine, local.nameCol + name.length))]; }
  if (!NAME.test(name)) { return undefined; }

  // Ask the session (only when idle; undefined while busy or when no session runs).
  const r = await session.backgroundQuery(`printf("%d|%s", exist("${name}", "builtin"), which("${name}"));`, 2000);
  if (token.isCancellationRequested) { return undefined; }
  if (r) {
    const m = /(\d+)\|(.*)$/s.exec(r.out.trim());
    const file = m?.[2].trim() ?? '';
    if (/\.m$/i.test(file) && fs.existsSync(file)) { return [await fileLocation(vscode.Uri.file(file), name)]; }
    if (m?.[1] === '5' || file) { return undefined; }   // built-in or compiled (.oct / .mex)
  }
  const uris = await vscode.workspace.findFiles(`**/${name}.m`, EXCLUDE, 10);
  return Promise.all(uris.map(u => fileLocation(u, name)));
}

/** The `function name` line of a file, or its start. */
async function fileLocation(uri: vscode.Uri, name: string): Promise<vscode.Location> {
  const lines = await readLines(uri);
  const f = lines && parse(lines).functions.find(x => x.name === name);
  return new vscode.Location(uri, f ? new vscode.Range(f.nameLine, f.nameCol, f.nameLine, f.nameCol + name.length) : new vscode.Range(0, 0, 0, 0));
}

// ---------- Find References ----------

async function provideReferences(doc: vscode.TextDocument, pos: vscode.Position, includeDeclaration: boolean): Promise<vscode.Location[] | undefined> {
  const { a, sym } = symbolAtPos(doc, pos);
  if (!sym || (sym.role !== 'variable' && sym.role !== 'function')) { return undefined; }
  const name = sym.token.text;
  if (sym.role === 'variable') {
    return variableOccurrences(a, sym.token.scope, name).filter(o => includeDeclaration || o.kind !== 'definition')
      .map(o => new vscode.Location(doc.uri, range(o)));
  }
  if (isLocalFunction(doc, a, name)) {
    return functionOccurrences(a, name, includeDeclaration).map(o => new vscode.Location(doc.uri, range(o)));
  }
  const found = await workspaceFunctionOccurrences(doc, name, includeDeclaration);
  return found.flatMap(f => f.occs.map(o => new vscode.Location(f.uri, range(o))));
}

/**
 * Uses of function `name` in all .m files of the workspace (and this document), skipping files that define a local
 * function of that name (their uses mean their own function).
 */
async function workspaceFunctionOccurrences(doc: vscode.TextDocument, name: string, includeDeclaration: boolean)
  : Promise<{ uri: vscode.Uri; occs: Occurrence[] }[]> {
  const uris = await vscode.workspace.findFiles('**/*.m', EXCLUDE);
  if (!uris.some(u => u.toString() === doc.uri.toString())) { uris.unshift(doc.uri); }
  const word = new RegExp(`\\b${name}\\b`);
  const out: { uri: vscode.Uri; occs: Occurrence[] }[] = [];
  for (const uri of uris) {
    const lines = uri.toString() === doc.uri.toString() ? docLines(doc) : await readLines(uri);
    if (!lines?.some(l => word.test(l))) { continue; }
    const a = uri.toString() === doc.uri.toString() ? analysisOf(doc) : await analysisOfUri(uri);
    if (!a) { continue; }
    const isMain = uri.scheme !== 'untitled' && baseName(uri.path) === name;
    if (!isMain && a.parsed.functions.some(f => f.name === name)) { continue; }
    const occs = functionOccurrences(a, name, includeDeclaration);
    if (occs.length) { out.push({ uri, occs }); }
  }
  return out;
}

// ---------- Rename ----------

interface RenameTarget { sym: SymbolAt; a: Analysis; scope: 'variable' | 'local' | 'workspace'; file?: vscode.Uri; }

async function renameTarget(doc: vscode.TextDocument, pos: vscode.Position): Promise<RenameTarget> {
  const { a, sym } = symbolAtPos(doc, pos);
  if (!sym) { throw new Error('Only variables and functions can be renamed.'); }
  const t = sym.token;
  switch (sym.role) {
    case 'variable': return { sym, a, scope: 'variable' };
    case 'keyword': throw new Error(`'${t.text}' is a keyword and cannot be renamed.`);
    case 'field': throw new Error('Struct fields cannot be renamed.');
    case 'command': throw new Error(`'${t.text}' is a command-syntax argument (a word, not a name) and cannot be renamed.`);
    case 'function': break;
    default: throw new Error('Only variables and functions can be renamed.');
  }
  const name = t.text;
  if (isLocalFunction(doc, a, name)) { return { sym, a, scope: 'local' }; }
  let file: vscode.Uri | undefined;
  if (!doc.isUntitled && baseName(doc.fileName) === name && a.parsed.functions.some(f => f.name === name)) { file = doc.uri; }
  else { file = (await vscode.workspace.findFiles(`**/${name}.m`, EXCLUDE, 1))[0]; }
  if (!file) {
    throw new Error(`'${name}' is not defined in this workspace (a built-in or Octave function?) and cannot be renamed.`);
  }
  return { sym, a, scope: 'workspace', file };
}

async function prepareRename(doc: vscode.TextDocument, pos: vscode.Position): Promise<{ range: vscode.Range; placeholder: string }> {
  const { sym } = await renameTarget(doc, pos);
  const t = sym.token;
  return { range: new vscode.Range(t.line, t.col, t.line, t.col + t.text.length), placeholder: t.text };
}

async function provideRenameEdits(doc: vscode.TextDocument, pos: vscode.Position, newName: string): Promise<vscode.WorkspaceEdit> {
  const target = await renameTarget(doc, pos);
  const name = target.sym.token.text;
  if (!isValidName(newName)) {
    throw new Error(`'${newName}' is not a valid Octave name: use letters, digits and underscores, start with a letter, and avoid keywords.`);
  }
  const edit = new vscode.WorkspaceEdit();
  if (newName === name) { return edit; }
  if (target.scope === 'variable') {
    for (const o of variableOccurrences(target.a, target.sym.token.scope, name)) { edit.replace(doc.uri, range(o), newName); }
    return edit;
  }
  if (target.scope === 'local') {
    for (const o of functionOccurrences(target.a, name, true)) { edit.replace(doc.uri, range(o), newName); }
    return edit;
  }
  const file = target.file!;
  const newFile = vscode.Uri.joinPath(file, '..', newName + path.extname(file.path));
  if (fs.existsSync(newFile.fsPath)) { throw new Error(`${path.basename(newFile.fsPath)} already exists.`); }
  for (const f of await workspaceFunctionOccurrences(doc, name, true)) {
    for (const o of f.occs) { edit.replace(f.uri, range(o), newName); }
  }
  edit.renameFile(file, newFile, { overwrite: false });
  return edit;
}
