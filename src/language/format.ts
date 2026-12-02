import { Block, parse } from './parser';

/**
 * Document formatting for Octave/MATLAB files (pure: no vscode import, so it can be unit tested).
 *
 * Conservative by design:
 * - each line's indentation comes from the block structure (parser.ts), so the line count never changes;
 * - continuation lines (after `...` or inside open brackets) keep their indent relative to the statement's first
 *   line when it is positive (hand-aligned matrices and arguments stay aligned), otherwise they get one level more;
 * - trailing whitespace is removed (not inside %{ ... %} block comments, whose content is left untouched);
 * - optionally a space is put on both sides of `=` in plain assignments (`x=1` -> `x = 1`), never inside brackets,
 *   strings or comments, and never on lines that may be command syntax (`hold on`, `format long`).
 */

export interface FormatOptions {
  tabSize: number;
  insertSpaces: boolean;
  /** "auto": top-level function bodies are indented when the file's functions end with `end`; nested always. */
  functionIndent?: 'auto' | 'always' | 'never';
  /** Put spaces around `=` in assignments at bracket depth 0. */
  spaceAroundAssignment?: boolean;
}

const KEYWORDS = new Set([
  'if', 'elseif', 'else', 'end', 'endif', 'while', 'endwhile', 'for', 'endfor', 'parfor', 'endparfor', 'do', 'until',
  'switch', 'case', 'otherwise', 'endswitch', 'try', 'catch', 'end_try_catch', 'unwind_protect',
  'unwind_protect_cleanup', 'end_unwind_protect', 'function', 'endfunction', 'return', 'break', 'continue',
  'global', 'persistent', 'classdef', 'endclassdef', 'properties', 'endproperties', 'methods', 'endmethods',
  'events', 'endevents', 'enumeration', 'endenumeration', 'spmd', 'endspmd',
]);

const BLOCK_COMMENT_OPEN = /^\s*[%#]\{\s*$/;
const BLOCK_COMMENT_CLOSE = /^\s*[%#]\}\s*$/;

const CLOSERS = 'end|endif|endfor|endparfor|endwhile|endswitch|end_try_catch|end_unwind_protect|endfunction|endspmd|'
  + 'endclassdef|endproperties|endmethods|endevents|endenumeration|until';
const CLOSER_LINE = new RegExp(`^\\s*(${CLOSERS})\\b`);
const FIRST_KEYWORD = new RegExp('^\\s*(function|classdef|if|elseif|else|while|for|parfor|switch|case|otherwise|try|catch|'
  + `unwind_protect|unwind_protect_cleanup|do|${CLOSERS})\\b`);
const MID_LINE = /^\s*(else|elseif|case|otherwise|catch|unwind_protect_cleanup)\b/;

/** Character classes of a scanned line. */
const CODE = 0, STR = 1, REST = 2;   // REST: comment or `...` continuation text

interface LineScan {
  /** Per character: CODE, STR or REST. */
  kind: Uint8Array;
  /** Bracket depth at the start of the line (open [ { ( carried over from earlier lines). */
  depthStart: number;
  /** The line ends with a `...` continuation. */
  dots: boolean;
  /** A string is still open at the end of the line (a syntax error): leave the line's end alone. */
  openString: boolean;
  /** Only a comment (or blank): no code. */
  noCode: boolean;
  /** Line of a %{ ... %} block comment: content (not touched) or marker. */
  blockComment: 'content' | 'marker' | undefined;
}

/** Scan all lines for strings, comments, continuation and bracket depth (same rules as parser.ts). */
function scan(lines: readonly string[]): LineScan[] {
  const out: LineScan[] = [];
  let stack: string[] = [];
  let blockDepth = 0;
  for (const s of lines) {
    const kind = new Uint8Array(s.length);
    if (blockDepth > 0) {
      let marker = false;
      if (BLOCK_COMMENT_OPEN.test(s)) { blockDepth++; }
      else if (BLOCK_COMMENT_CLOSE.test(s)) { blockDepth--; marker = blockDepth === 0; }
      kind.fill(REST);
      out.push({ kind, depthStart: stack.length, dots: false, openString: false, noCode: true,
                 blockComment: marker ? 'marker' : 'content' });
      continue;
    }
    if (BLOCK_COMMENT_OPEN.test(s)) {
      blockDepth = 1;
      kind.fill(REST);
      out.push({ kind, depthStart: stack.length, dots: false, openString: false, noCode: true, blockComment: 'marker' });
      continue;
    }
    // Block keywords cannot be inside brackets: recover from unbalanced ones (a syntax error) at such lines.
    if (FIRST_KEYWORD.test(s)) { stack = []; }
    const depthStart = stack.length;
    let dots = false, openString = false, noCode = true;
    const n = s.length;
    let i = 0;
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
      if (c === '%' || c === '#') { kind.fill(REST, i); break; }
      if (c === '.' && s.startsWith('...', i)) { dots = true; kind.fill(REST, i); break; }
      noCode = false;
      const prev = i > 0 ? s[i - 1] : '';
      if (c === "'" && !/[\w)\]}'.]/.test(prev) || c === '"') {
        const start = i;
        let closed = false;
        i++;
        while (i < n) {
          if (c === '"' && s[i] === '\\') { i += 2; continue; }
          if (s[i] === c) { if (s[i + 1] === c) { i += 2; continue; } i++; closed = true; break; }
          i++;
        }
        kind.fill(STR, start, Math.min(i, n));
        if (!closed) { openString = true; }
        continue;
      }
      if (c === '(' || c === '[' || c === '{') { stack.push(c); }
      else if (c === ')' || c === ']' || c === '}') { stack.pop(); }
      i++;
    }
    // Unlike MATLAB, Octave continues ( ) over line breaks without `...` (`if (a<newline> || b)`), like [ ] and { }.
    out.push({ kind, depthStart, dots, openString, noCode, blockComment: undefined });
  }
  return out;
}

/** Visual width of a line's leading whitespace. */
function indentWidth(s: string, tabSize: number): number {
  let w = 0;
  for (const c of s) {
    if (c === ' ') { w++; } else if (c === '\t') { w += tabSize - (w % tabSize); } else { break; }
  }
  return w;
}

function makeIndent(width: number, o: FormatOptions): string {
  if (o.insertSpaces) { return ' '.repeat(width); }
  return '\t'.repeat(Math.floor(width / o.tabSize)) + ' '.repeat(width % o.tabSize);
}

/**
 * Why the file's block structure can't be trusted for re-indenting (a block without its `end`, an `end` or `else`
 * that closes nothing, often a syntax error), or undefined when it balances. Formatting leaves such files alone.
 */
export function structureProblem(lines: readonly string[]): string | undefined {
  const p = parse(lines);
  const open = p.blocks.find(b => !b.closed && !(b.kind === 'function' && !p.functionsUseEnd));
  if (open) { return `the '${open.kind}' block on line ${open.start + 1} has no end`; }
  const scans = scan(lines);
  const ends = new Set(p.blocks.filter(b => b.closed).map(b => b.end));
  const mids = new Set(p.blocks.flatMap(b => b.mids));
  for (let i = 0; i < lines.length; i++) {
    if (scans[i].blockComment || scans[i].depthStart > 0 || (i > 0 && scans[i - 1].dots)) { continue; }
    const closer = CLOSER_LINE.exec(lines[i]);
    if (closer && !ends.has(i)) { return `'${closer[1]}' on line ${i + 1} closes no block`; }
    const mid = MID_LINE.exec(lines[i]);
    if (mid && !mids.has(i)) { return `'${mid[1]}' on line ${i + 1} is outside its block`; }
  }
  return undefined;
}

/** Indentation level of every line from the block structure. */
export function structuralLevels(lines: readonly string[], functionIndent: FormatOptions['functionIndent'] = 'auto'): number[] {
  const p = parse(lines);
  const diff = new Array<number>(lines.length + 1).fill(0);
  const add = (from: number, to: number, d: number) => {
    if (d === 0 || to < from) { return; }
    diff[from] += d;
    diff[to + 1] -= d;
  };
  const indentsBody = (b: Block): boolean => {
    if (b.kind !== 'function') { return true; }
    if (functionIndent === 'always') { return true; }
    if (functionIndent === 'never') { return false; }
    return p.functionsUseEnd || (b.parent >= 0 && p.blocks[b.parent].kind === 'function');
  };
  for (const b of p.blocks) {
    const bodyStart = b.start + 1;
    const bodyEnd = Math.min(b.closed ? b.end - 1 : b.end, lines.length - 1);
    if (bodyEnd < bodyStart) { continue; }
    const d = indentsBody(b) ? 1 : 0;
    add(bodyStart, bodyEnd, d);
    const mids = [...new Set(b.mids)].filter(m => m >= bodyStart && m <= bodyEnd).sort((x, y) => x - y);
    if (b.kind === 'switch') {
      // case/otherwise one level in (the switch body), their bodies one level deeper.
      mids.forEach((m, k) => add(m + 1, k + 1 < mids.length ? mids[k + 1] - 1 : bodyEnd, 1));
    } else {
      for (const m of mids) { add(m, m, -d); }   // else/elseif/catch/... at the block's own level
    }
  }
  const levels: number[] = [];
  let cur = 0;
  for (let i = 0; i < lines.length; i++) { cur += diff[i]; levels.push(Math.max(0, cur)); }
  return levels;
}

/** Index of the bracket matching the opener at `i` (code characters only), or -1. */
function matchBracket(s: string, kind: Uint8Array, i: number, end: number): number {
  let depth = 0;
  for (let j = i; j < end; j++) {
    if (kind[j] !== CODE) { continue; }
    const c = s[j];
    if (c === '(' || c === '[' || c === '{') { depth++; }
    else if (c === ')' || c === ']' || c === '}') { if (--depth === 0) { return j; } }
  }
  return -1;
}

/** End of an assignment target (`x`, `s.a(2).b{k}`, `s.(name)`) starting at `i`, or -1. */
function targetEnd(s: string, kind: Uint8Array, i: number, end: number): number {
  const id = /^[A-Za-z_]\w*/.exec(s.slice(i, end));
  if (!id) { return -1; }
  let j = i + id[0].length;
  for (;;) {
    if (s[j] === '.' && kind[j] === CODE) {
      const field = /^[A-Za-z_]\w*/.exec(s.slice(j + 1, end));
      if (field) { j += 1 + field[0].length; continue; }
      if (s[j + 1] === '(') { const k = matchBracket(s, kind, j + 1, end); if (k < 0) { return -1; } j = k + 1; continue; }
      return -1;
    }
    if ((s[j] === '(' || s[j] === '{') && kind[j] === CODE) {
      const k = matchBracket(s, kind, j, end);
      if (k < 0) { return -1; }
      j = k + 1;
      continue;
    }
    return j;
  }
}

/** Position of the assignment `=` of the statement s[a, b), or -1. */
function assignmentAt(s: string, kind: Uint8Array, a: number, b: number): number {
  let i = a;
  while (i < b && /\s/.test(s[i])) { i++; }
  const word = /^[A-Za-z_]\w*/.exec(s.slice(i, b))?.[0];
  let t: number;
  if (word && KEYWORDS.has(word)) {
    if (word === 'for' || word === 'parfor') {
      i += word.length;
      if (!/\s/.test(s[i] ?? '')) { return -1; }
      while (i < b && /\s/.test(s[i])) { i++; }
      const id = /^[A-Za-z_]\w*/.exec(s.slice(i, b));
      if (!id) { return -1; }
      t = i + id[0].length;
    } else if (word === 'function') {
      i += word.length;
      while (i < b && /\s/.test(s[i])) { i++; }
      if (s[i] === '[') { const k = matchBracket(s, kind, i, b); if (k < 0) { return -1; } t = k + 1; }
      else { const id = /^[A-Za-z_]\w*/.exec(s.slice(i, b)); if (!id) { return -1; } t = i + id[0].length; }
    } else {
      return -1;
    }
  } else if (s[i] === '[') {
    const k = matchBracket(s, kind, i, b);
    if (k < 0) { return -1; }
    t = k + 1;
  } else {
    t = targetEnd(s, kind, i, b);
    if (t < 0) { return -1; }
  }
  while (t < b && (s[t] === ' ' || s[t] === '\t')) { t++; }
  return s[t] === '=' && s[t + 1] !== '=' && kind[t] === CODE ? t : -1;
}

/** `x=1; y=2` -> `x = 1; y = 2` (statement starts only; see the module comment). */
function spaceAssignments(s: string, kind: Uint8Array): string {
  // Possibly command syntax (`hold on`, `pkg load x`, `a -1`): leave the whole line alone.
  const first = /^\s*([A-Za-z_]\w*)(\s+)(\S)/.exec(s);
  if (first && !KEYWORDS.has(first[1]) && first[3] !== '=' && first[3] !== '(') { return s; }
  if (first && (first[1] === 'global' || first[1] === 'persistent')) { return s; }
  let codeEnd = s.length;
  while (codeEnd > 0 && kind[codeEnd - 1] !== CODE) { codeEnd--; }
  // Statements: split at , and ; at bracket depth 0 (this is a statement's first line, so depth starts at 0).
  const bounds: [number, number][] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < codeEnd; i++) {
    if (kind[i] !== CODE) { continue; }
    const c = s[i];
    if (c === '(' || c === '[' || c === '{') { depth++; }
    else if (c === ')' || c === ']' || c === '}') { depth = Math.max(0, depth - 1); }
    else if ((c === ',' || c === ';') && depth === 0) { bounds.push([start, i]); start = i + 1; }
  }
  bounds.push([start, codeEnd]);
  const inserts: number[] = [];
  for (const [a, b] of bounds) {
    const e = assignmentAt(s, kind, a, b);
    if (e < 0) { continue; }
    if (!/\s/.test(s[e - 1])) { inserts.push(e); }
    // After it, unless the line ends there (a following `...` gets a space too).
    if (e + 1 < s.length && !/\s/.test(s[e + 1]) && (kind[e + 1] !== REST || s[e + 1] === '.')) { inserts.push(e + 1); }
  }
  let r = s;
  for (const at of inserts.sort((x, y) => y - x)) { r = r.slice(0, at) + ' ' + r.slice(at); }
  return r;
}

/**
 * Format `lines` and return the new lines (always as many as given). With `range` (inclusive, 0-based lines), only
 * those lines change; levels are still computed from the whole document.
 */
export function formatLines(lines: readonly string[], options: FormatOptions, range?: { start: number; end: number }): string[] {
  const o: FormatOptions = { functionIndent: 'auto', spaceAroundAssignment: true, ...options,
                             tabSize: Math.max(1, options.tabSize | 0) };
  if (structureProblem(lines)) { return lines.slice(); }
  const unit = o.tabSize;   // one level, in columns
  const levels = structuralLevels(lines, o.functionIndent);
  const scans = scan(lines);
  // Whole-line comments right above else/elseif/case/... describe that branch: they get its level.
  for (let i = lines.length - 2, aboveMid = false; i >= 0; i--) {
    const next = scans[i + 1];
    if (!next.blockComment && next.depthStart === 0 && MID_LINE.test(lines[i + 1])) { aboveMid = true; }
    const sc = scans[i];
    if (aboveMid && sc.noCode && !sc.blockComment && sc.depthStart === 0 && lines[i].trim() && !(i > 0 && scans[i - 1].dots)) {
      levels[i] = levels[i + 1];
    } else {
      aboveMid = false;
    }
  }
  const out = lines.slice();
  // New indent width of each line (needed for continuation lines, whose statement may start before the range).
  const newWidth: number[] = [];
  let stmtStart = 0;
  const from = range ? Math.max(0, range.start) : 0;
  const to = range ? Math.min(lines.length - 1, range.end) : lines.length - 1;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    const sc = scans[i];
    const continuation = !sc.blockComment && i > 0 && (scans[i - 1].dots || sc.depthStart > 0) && !scans[i - 1].blockComment;
    if (sc.blockComment === 'content') {
      newWidth.push(indentWidth(s, o.tabSize));
      continue;   // left untouched
    }
    let width: number;
    if (continuation) {
      const rel = indentWidth(s, o.tabSize) - indentWidth(lines[stmtStart], o.tabSize);
      width = newWidth[stmtStart] + (rel > 0 ? rel : unit);
    } else {
      stmtStart = i;
      width = levels[i] * unit;
    }
    if (i < from || i > to) { newWidth.push(indentWidth(s, o.tabSize)); continue; }   // not reformatted: as it is
    newWidth.push(width);
    let body = s.replace(/^[ \t]+/, '');
    const lead = s.length - body.length;
    if (!sc.openString) { body = body.replace(/[ \t\r]+$/, ''); }
    if (!body) { out[i] = ''; continue; }
    if (!continuation && !sc.noCode && !sc.blockComment && o.spaceAroundAssignment) {
      body = spaceAssignments(body, sc.kind.subarray(lead, lead + body.length));
    }
    out[i] = makeIndent(width, o) + body;
  }
  return out;
}
