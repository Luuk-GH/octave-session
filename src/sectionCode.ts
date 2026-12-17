import { parse } from './language/parser';

/**
 * The temporary scripts that Run Section / Run Selection run (see sectionFiles.ts). No VS Code dependency: unit-tested.
 *
 * They keep the line numbers of the editor: blank lines stand for the code that is not run, so errors, the debugger and
 * breakpoints name the right line. Octave defines the functions of a script only when it reaches them, so the document's
 * functions that the code calls go in a second script that runs first, also on their own lines.
 */

export interface CodePart { /** First line (0-based) in the document. */ line: number; text: string; }

/** Not a function definition: makes Octave read the file as a script. Unlike `1;` it does not set `ans`. */
const SCRIPT_GUARD = 'if false, end';

/** Lines (0-based, inclusive) that a temporary script holds. */
export interface LineRange { start: number; end: number; }

export interface SectionCode {
  code: string;
  codeRanges: LineRange[];
  /** The script with the functions the code needs, when it needs any. */
  functions?: string;
  functionRanges: LineRange[];
}

const splitLines = (s: string) => s.split(/\r?\n/);
const names = (code: string) => new Set(code.match(/[A-Za-z_]\w*/g) ?? []);

/** Index of the first line with code (not blank, not a comment), or -1. */
function firstCodeLine(lines: readonly string[]): number {
  let comment = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*[%#]\{\s*$/.test(lines[i])) { comment++; continue; }
    if (comment) { if (/^\s*[%#]\}\s*$/.test(lines[i])) { comment--; } continue; }
    if (lines[i].trim() && !/^\s*[%#]/.test(lines[i])) { return i; }
  }
  return -1;
}

const startsWithDefinition = (lines: readonly string[]) => {
  const i = firstCodeLine(lines);
  return i >= 0 && /^\s*(function|classdef)\b/.test(lines[i]);
};

/** A script with each part on its own lines, or undefined when that is not possible (parts share a line, no room). */
function place(parts: readonly CodePart[]): { text: string; ranges: LineRange[] } | undefined {
  const out: string[] = [];
  const ranges: LineRange[] = [];
  for (const p of [...parts].sort((a, b) => a.line - b.line)) {
    if (out.length > p.line) { return undefined; }
    while (out.length < p.line) { out.push(''); }
    const lines = splitLines(p.text);
    out.push(...lines);
    ranges.push({ start: p.line, end: p.line + lines.length - 1 });
  }
  if (startsWithDefinition(out)) {
    if (!ranges[0]?.start) { return undefined; }
    out[ranges[0].start - 1] = SCRIPT_GUARD;
  }
  return { text: out.join('\n') + '\n', ranges };
}

export interface ScriptFunction { name: string; start: number; end: number; }

/** The functions of a script file. None for a function file or class, whose functions Octave finds by itself or not at all. */
export function scriptFunctions(lines: readonly string[]): ScriptFunction[] {
  if (startsWithDefinition(lines)) { return []; }
  return parse(lines).functions
    .filter(f => f.block.closed && f.block.parent === -1 && /^\s*$/.test(lines[f.block.start].slice(0, f.block.startCol)))
    .map(f => ({ name: f.name, start: f.block.start, end: f.block.end }));
}

/** The script functions that `parts` use, directly or through each other; not the function the code itself is in. */
export function functionsFor(document: readonly string[], parts: readonly CodePart[]): ScriptFunction[] {
  const inside = (f: ScriptFunction) => parts.some(p => f.start < p.line && f.end >= p.line);
  const all = scriptFunctions(document).filter(f => !inside(f));
  const needed = new Set<ScriptFunction>();
  const todo = parts.map(p => p.text);
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const used = names(next);
    for (const f of all) {
      if (!used.has(f.name) || needed.has(f)) { continue; }
      needed.add(f);
      todo.push(document.slice(f.start, f.end + 1).join('\n'));
    }
  }
  return all.filter(f => needed.has(f));
}

/**
 * The temporary scripts for code of a document. Undefined when it can run as one line of text instead (a single line
 * that calls none of the document's functions), or when the line numbers cannot be kept.
 */
export function sectionCode(document: readonly string[], parts: readonly CodePart[]): SectionCode | undefined {
  const fns = functionsFor(document, parts);
  const single = parts.length === 1 && !/\n/.test(parts[0].text.trim()) && !/\.\.\.\s*$/.test(parts[0].text);
  if (single && !fns.length) { return undefined; }
  const code = place(parts);
  if (!code) { return undefined; }
  const functions = fns.length
    ? place(fns.map(f => ({ line: f.start, text: document.slice(f.start, f.end + 1).join('\n') }))) : undefined;
  return { code: code.text, codeRanges: code.ranges, functions: functions?.text, functionRanges: functions?.ranges ?? [] };
}

/** Start of the temporary scripts' names for a document: my-script.m -> my_script. */
export function scriptStem(fileName: string): string {
  const stem = fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').replace(/\W/g, '_').replace(/^[^A-Za-z]+/, '').slice(0, 40);
  return stem || 'untitled';
}

/** Names of the temporary scripts (sectionFiles.ts). */
export const TEMP_SCRIPT = /^[A-Za-z]\w*_(?:section|functions)_\d+$/;
/** Their full paths in Octave's messages; the group is the name. */
export const TEMP_SCRIPT_PATH = /(?:[A-Za-z]:|\/)[^\n"'<>|*?[\]]*?octave-vscode-\d+[\\/]+helpers[\\/]+([A-Za-z]\w*_(?:section|functions)_\d+)\.m/g;

/**
 * When a script failed because it calls one of its own functions before Octave has defined it: what to tell the user.
 * `errors` is what the run printed on stderr.
 */
export function lateFunctionHint(document: readonly string[], errors: string, fileName: string): string | undefined {
  for (const m of errors.matchAll(/^error: '([A-Za-z_]\w*)' undefined/gm)) {
    const f = scriptFunctions(document).find(x => x.name === m[1]);
    if (f) {
      return `${f.name} is defined further down in ${fileName} (line ${f.start + 1}). Octave defines the functions of a script `
        + 'when it reaches them: move it above the code that calls it, or run the code as a section (Ctrl+Enter).';
    }
  }
  return undefined;
}
