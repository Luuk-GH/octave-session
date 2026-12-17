import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CodePart, LineRange, sectionCode, scriptStem, TEMP_SCRIPT, TEMP_SCRIPT_PATH } from './sectionCode';

/** A temporary script and the lines of its document that it holds. */
export interface TempScript { name: string; file: string; uri: vscode.Uri; ranges: LineRange[]; }
export interface SectionRun { code: TempScript; functions?: TempScript; }

/**
 * The temporary scripts behind Run Section and Run Selection. They are called by name, not with source(), so the
 * breakpoints of the document apply in them; for that they are in the helpers folder, which is on Octave's path
 * (adding and removing a folder takes Octave 0.25 s). Each run has a new name: Octave never runs an older version.
 */
export class SectionFiles {
  private count = 0;
  private readonly originals = new Map<string, vscode.Uri>();
  private readonly active = new Set<TempScript>();       // scripts whose breakpoints follow the document's
  private readonly lastFunctions = new Map<string, TempScript>();   // per document: their functions stay defined
  private finished: string[] = [];

  /** `onRetire`: a script is no longer used, so its breakpoints need no more updates. */
  constructor(private readonly dir: string, private readonly onRetire: (file: string) => void) {}

  /** Write the scripts for code of `doc`; undefined: run it as text (see sectionCode). */
  prepare(doc: vscode.TextDocument, parts: CodePart[]): SectionRun | undefined {
    const c = sectionCode(doc.getText().split(/\r?\n/), parts);
    if (!c) { return undefined; }
    // Deleted now and not when their run ended: a changed folder makes Octave scan it again, so once per run.
    for (const f of this.finished.splice(0)) { fs.rmSync(f, { force: true }); }
    fs.mkdirSync(this.dir, { recursive: true });
    const n = ++this.count;
    const stem = scriptStem(doc.fileName);
    const write = (kind: 'section' | 'functions', text: string, ranges: LineRange[]): TempScript => {
      const name = `${stem}_${kind}_${n}`;
      const s = { name, file: path.join(this.dir, `${name}.m`), uri: doc.uri, ranges };
      fs.writeFileSync(s.file, text, 'utf8');
      this.originals.set(name.toLowerCase(), doc.uri);
      this.active.add(s);
      return s;
    };
    const run: SectionRun = { code: write('section', c.code, c.codeRanges) };
    if (c.functions) { run.functions = write('functions', c.functions, c.functionRanges); }
    return run;
  }

  /**
   * The section has finished, or was dropped from the queue (`ran` false). The functions it defined stay defined in
   * Octave, so their script stays in use until a later section of the document has defined them again.
   */
  done(run: SectionRun, ran: boolean): void {
    this.retire(run.code);
    if (!run.functions) { return; }
    if (!ran) { this.retire(run.functions); return; }
    const key = run.functions.uri.toString(), old = this.lastFunctions.get(key);
    if (old) { this.retire(old); }
    this.lastFunctions.set(key, run.functions);
  }

  private retire(s: TempScript): void {
    if (this.active.delete(s)) { this.finished.push(s.file); this.onRetire(s.file); }
  }

  /** The editor's breakpoints (1-based lines) in each script in use. */
  breakpoints(): { file: string; lines: number[] }[] {
    return [...this.active].map(s => ({ file: s.file, lines: this.linesIn(s) }));
  }

  private linesIn(s: TempScript): number[] {
    const lines: number[] = [];
    for (const b of vscode.debug.breakpoints) {
      if (!(b instanceof vscode.SourceBreakpoint) || !b.enabled || b.location.uri.toString() !== s.uri.toString()) { continue; }
      const line = b.location.range.start.line;
      if (s.ranges.some(r => line >= r.start && line <= r.end)) { lines.push(line + 1); }
    }
    return lines;
  }

  /** The document a temporary script was made from, by its path or just its name. */
  original(fileOrName: string): vscode.Uri | undefined {
    const name = fileOrName.replace(/^.*[\\/]/, '').replace(/\.m$/i, '');
    return TEMP_SCRIPT.test(name) ? this.originals.get(name.toLowerCase()) : undefined;
  }

  /** The path (or the name, when it is not a file on this disk) of the document behind a temporary script. */
  originalPath(fileOrName: string): string | undefined {
    const uri = this.original(fileOrName);
    return uri && (uri.scheme === 'file' ? uri.fsPath : uri.path);
  }

  /** Octave's messages with the paths of temporary scripts replaced by those of their documents. */
  rewrite(text: string): string {
    if (!text.includes('octave-vscode-')) { return text; }
    return text.replace(TEMP_SCRIPT_PATH, (all, name: string) => this.originalPath(name) ?? all);
  }
}
