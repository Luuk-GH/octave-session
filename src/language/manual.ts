/**
 * "Documentation" links for Octave's own functions (editor hover and the Command Window's help tooltip).
 *
 * Octave installs its HTML manual (share/doc/octave/octave.html/); Function-Index.html lists every documented
 * function as `<a href="Page.html#index-name"><code>name</code></a>`. The online manual at
 * https://docs.octave.org/v<version>/ uses the same file names and anchors, so the local index (read lazily, once)
 * tells which page to link without any network access; the link opens the page for the running version in the
 * browser (a local file:// page would lose its #anchor when handed to the system browser, and the online
 * manual looks the same everywhere). Functions without a manual entry (your own, packages) get no link.
 * No VS Code dependency (unit-tested).
 */
import * as fs from 'fs';
import * as path from 'path';

export const DOC_BASE = 'https://docs.octave.org/';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };

/** Name -> "Page.html#anchor" from a Function-Index page. The first entry without a "-N" suffix wins. */
export function parseFunctionIndex(html: string, into = new Map<string, string>()): Map<string, string> {
  const re = /<a href="([\w.-]+\.html)#([\w.-]+)"><code>([^<]+)<\/code><\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const name = m[3].replace(/&(\w+|#\d+);/g, (e, n: string) => ENTITIES[n] ?? e).trim();
    if (!/^[A-Za-z_]\w*$/.test(name)) { continue; }   // operators and dotted names: not hoverable
    const old = into.get(name);
    // "index-strsplit" is the definition; "index-strsplit-1".. are its further usage forms or other mentions.
    if (!old || (/-\d+$/.test(old) && !/-\d+$/.test(m[2]))) { into.set(name, `${m[1]}#${m[2]}`); }
  }
  return into;
}

/** Online address of a manual entry for an Octave version ("11.1.0"); `latest` for unknown or development versions. */
export function docUrl(entry: string, version?: string): string {
  const v = version && /^\d+\.\d+\.\d+$/.test(version) ? `v${version}` : 'latest';
  return `${DOC_BASE}${v}/${entry}`;
}

/** Installation root of an Octave executable (…/mingw64 for …/mingw64/bin/octave-gui.exe). */
export function installRoot(exe: string): string {
  return path.resolve(path.dirname(exe), '..');
}

/** Folders where the HTML manual of an Octave installation may be. */
export function manualDirs(exe: string): string[] {
  const root = installRoot(exe);
  return [
    path.join(root, 'share', 'doc', 'octave', 'octave.html'),
    path.join(root, 'mingw64', 'share', 'doc', 'octave', 'octave.html'),
    path.join(root, 'share', 'doc', 'octave-doc', 'octave.html'),
  ];
}

/** Whether `file` (a function's defining m-file) belongs to Octave itself rather than to you or a package. */
export function isOctaveFile(file: string, exe: string): boolean {
  const rel = path.relative(installRoot(exe), file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !/(^|[\\/])packages[\\/]/i.test(rel);
}

/** Reads the manual index lazily (once per installation) and turns function names into documentation links. */
export class OctaveManual {
  private readonly indexes = new Map<string, Promise<Map<string, string> | undefined>>();

  /** Documentation link for `name`, or undefined (no manual, no entry, or defined outside Octave). */
  async urlFor(name: string, exe: string | undefined, version: string | undefined, file?: string): Promise<string | undefined> {
    if (!exe || !/^[A-Za-z_]\w*$/.test(name)) { return undefined; }
    if (file && !isOctaveFile(file, exe)) { return undefined; }   // your own function shadowing a documented name
    const entry = (await this.index(exe))?.get(name);
    return entry ? docUrl(entry, version) : undefined;
  }

  private index(exe: string): Promise<Map<string, string> | undefined> {
    const root = installRoot(exe).toLowerCase();
    let p = this.indexes.get(root);
    if (!p) {
      p = loadIndex(manualDirs(exe));
      this.indexes.set(root, p);
    }
    return p;
  }
}

async function loadIndex(dirs: string[]): Promise<Map<string, string> | undefined> {
  for (const dir of dirs) {
    let files: string[];
    try { files = await fs.promises.readdir(dir); } catch { continue; }
    // One page in Octave 11; older texinfo versions split large indexes (Function-Index_fn_letter-a.html ...).
    const pages = files.filter(f => /^Function-Index.*\.html$/i.test(f));
    if (!pages.length) { continue; }
    const map = new Map<string, string>();
    for (const p of pages) {
      try { parseFunctionIndex(await fs.promises.readFile(path.join(dir, p), 'utf8'), map); } catch { /* unreadable */ }
    }
    if (map.size) { return map; }
  }
  return undefined;
}
