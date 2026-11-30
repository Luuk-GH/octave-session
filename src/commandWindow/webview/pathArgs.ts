// Where file and folder names can be completed in the Command Window: a string argument of a function that takes a
// path (load('da, cd "src/) or an argument in command syntax (cd da, load data). Pure (no DOM); unit-tested.
import { callContext } from '../../language/signatures';

/** Functions whose arguments are (or may be) file or folder names. */
export const PATH_FUNCTIONS = new Set([
  // folders and the path
  'cd', 'chdir', 'addpath', 'rmpath', 'genpath', 'dir', 'ls', 'mkdir', 'rmdir', 'what', 'isfolder', 'isdir', 'is_folder',
  // running and editing
  'run', 'source', 'edit', 'open', 'type', 'publish',
  // files in general
  'exist', 'isfile', 'is_valid_file_id', 'delete', 'unlink', 'copyfile', 'movefile', 'rename', 'fileparts', 'stat', 'lstat',
  'fopen', 'fileread', 'importdata', 'textread', 'tar', 'untar', 'zip', 'unzip', 'gzip', 'gunzip', 'bzip2', 'bunzip2',
  // data
  'load', 'save', 'dlmread', 'dlmwrite', 'csvread', 'csvwrite', 'xlsread', 'xlswrite', 'readmatrix', 'writematrix',
  'readtable', 'writetable', 'jsondecode_file', 'audioread', 'audiowrite', 'audioinfo',
  // images and figures
  'imread', 'imwrite', 'imfinfo', 'print', 'saveas', 'hgload', 'hgsave', 'savefig', 'openfig',
]);

/** A path being typed: `start` is the column where it starts (after the quote, if any); `typed` runs to the cursor. */
export interface PathArg { func: string; start: number; typed: string; quote: '' | "'" | '"'; }

/** The path argument the cursor (end of `linePrefix`) is in, or undefined when it is not in one. */
export function pathArgument(linePrefix: string): PathArg | undefined {
  // Command syntax: "cd da", "load -ascii da", "edit 'my file": the line starts with the function name and a blank.
  const cmd = /^(\s*)([A-Za-z]\w*)(\s+)(.*)$/s.exec(linePrefix);
  if (cmd && PATH_FUNCTIONS.has(cmd[2]) && !/^[=(]/.test(cmd[4]) && !/^[-+*/^<>&|~]=?\s/.test(cmd[4])) {
    const restStart = cmd[1].length + cmd[2].length + cmd[3].length;
    const arg = commandArgument(cmd[4]);
    if (arg) {
      const typed = cmd[4].slice(arg.start);
      if (arg.quote || !typed.startsWith('-')) { return { func: cmd[2], start: restStart + arg.start, typed, quote: arg.quote }; }
    }
    return undefined;
  }
  // Function syntax: an unterminated string that starts an argument of a path function.
  const q = openStringStart(linePrefix);
  if (q < 0) { return undefined; }
  const before = linePrefix.slice(0, q);
  if (!/[(,]\s*$/.test(before)) { return undefined; }
  const call = callContext(before);
  if (!call || !PATH_FUNCTIONS.has(call.name)) { return undefined; }
  return { func: call.name, start: q + 1, typed: linePrefix.slice(q + 1), quote: linePrefix[q] as "'" | '"' };
}

/** The last argument of command syntax (`rest`: what follows the name), or undefined after a comment, `,` or `;`. */
function commandArgument(rest: string): { start: number; quote: '' | "'" | '"' } | undefined {
  let i = 0;
  let start = 0;
  while (i < rest.length) {
    const c = rest[i];
    if (c === ' ' || c === '\t') { i++; start = i; continue; }
    if (i === start && (c === "'" || c === '"')) {
      const end = rest.indexOf(c, i + 1);
      if (end < 0) { return { start: i + 1, quote: c }; }
      i = end + 1;
      continue;
    }
    if (c === ',' || c === ';' || c === '%' || c === '#') { return undefined; }   // a next statement or a comment
    i++;
  }
  return { start, quote: '' };
}

/** Where an unterminated string starts in `s` (the cursor is inside it), or -1 (also -1 in a comment). */
function openStringStart(s: string): number {
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const prev = i > 0 ? s[i - 1] : '';
    if (c === '%' || c === '#' || s.startsWith('...', i)) { return -1; }
    if ((c === "'" && !/[\w)\]}'.]/.test(prev)) || c === '"') {
      let j = i + 1;
      for (; j < s.length; j++) {
        if (c === '"' && s[j] === '\\') { j++; continue; }
        if (s[j] === c) { if (s[j + 1] === c) { j++; continue; } break; }
      }
      if (j >= s.length) { return i; }
      i = j + 1;
      continue;
    }
    i++;
  }
  return -1;
}

/** Split what is typed into the folder part (up to and including the last separator) and the name being typed. */
export function splitTypedPath(typed: string): { dir: string; base: string } {
  const cut = Math.max(typed.lastIndexOf('/'), typed.lastIndexOf('\\'));
  return { dir: typed.slice(0, cut + 1), base: typed.slice(cut + 1) };
}

/**
 * The separator to put after a folder name: "/" in a double-quoted string (there "\" starts an escape sequence)
 * or when the typed path already uses "/", otherwise "\" like Windows.
 */
export function folderSeparator(typed: string, quote: PathArg['quote']): '/' | '\\' {
  if (quote === '"' || typed.includes('/')) { return '/'; }
  return '\\';
}
