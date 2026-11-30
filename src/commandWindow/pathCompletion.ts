// File and folder names for the Command Window's completion pop-up, listed in Node (not by Octave), so they are
// quick and also work while Octave is busy. No VS Code dependency; unit-tested.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { PathChoice } from './protocol';
import { folderSeparator, PathArg, splitTypedPath } from './webview/pathArgs';

const MAX_CHOICES = 500;

/** The folder that `dir` (the folder part of what is typed: "", "data\", "..\", "~/", "C:\x\") means. */
export function resolveTypedDir(cwd: string, dir: string, home = os.homedir()): string {
  if (dir === '~' || /^~[\\/]/.test(dir)) { return path.join(home, dir.slice(1)); }
  if (!dir) { return cwd; }
  if (/^[A-Za-z]:$/.test(dir)) { return dir + path.sep; }
  return path.resolve(cwd, dir);
}

/**
 * The names in the folder typed so far (relative to Octave's current folder `cwd`) that start with the name being
 * typed (ignoring case, as Windows does): folders first, with a separator, then files. Hidden names (".git") only
 * when a "." is typed.
 */
export async function listPathChoices(cwd: string, typed: string, quote: PathArg['quote'], home?: string): Promise<PathChoice[]> {
  const { dir, base } = splitTypedPath(typed);
  const sep = folderSeparator(typed, quote);
  const folderPath = resolveTypedDir(cwd, dir, home);
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(folderPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const lower = base.toLowerCase();
  const folders: string[] = [];
  const files: string[] = [];
  for (const e of entries) {
    if (!e.name.toLowerCase().startsWith(lower) || (e.name.startsWith('.') && !base.startsWith('.'))) { continue; }
    let folder = e.isDirectory();
    if (e.isSymbolicLink()) { try { folder = fs.statSync(path.join(folderPath, e.name)).isDirectory(); } catch { /* broken link */ } }
    (folder ? folders : files).push(e.name);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  folders.sort(byName);
  files.sort(byName);
  if (base === '.' || base === '..') { folders.unshift('..'); }   // readdir leaves out "..": offer it to go up
  return [
    ...folders.map(n => ({ label: n + sep, insert: n + sep, folder: true })),
    ...files.map(n => ({ label: n, insert: n, folder: false })),
  ].slice(0, MAX_CHOICES);
}
