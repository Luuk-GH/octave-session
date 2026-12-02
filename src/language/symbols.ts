import { Block, FunctionInfo, parse, ParseResult } from './parser';

/**
 * Identifier scanner for Octave source, shared by Go to Definition, Find References and Rename.
 * It tokenizes a file (skipping comments, telling strings from the transpose operator, recognising command syntax
 * and struct fields), splits it into variable scopes (the script, each function, each anonymous function) and
 * decides for every identifier whether it is a variable of its scope or a function call candidate.
 * No vscode import: unit-tested on its own. Lines and columns are 0-based.
 */

/** Octave's keywords (iskeyword), plus the classdef/arguments block words: none of these can be a variable name. */
export const KEYWORDS: ReadonlySet<string> = new Set([
  '__FILE__', '__LINE__', 'break', 'case', 'catch', 'classdef', 'continue', 'do', 'else', 'elseif', 'end',
  'end_try_catch', 'end_unwind_protect', 'endclassdef', 'endenumeration', 'endevents', 'endfor', 'endfunction',
  'endif', 'endmethods', 'endparfor', 'endproperties', 'endspmd', 'endswitch', 'endwhile', 'enumeration', 'events',
  'for', 'function', 'global', 'if', 'methods', 'otherwise', 'parfor', 'persistent', 'properties', 'return', 'spmd',
  'switch', 'try', 'until', 'unwind_protect', 'unwind_protect_cleanup', 'while', 'arguments', 'endarguments',
]);

/** Block words that are keywords only inside classdef files (`methods(obj)` is an ordinary call elsewhere). */
const CONTEXTUAL = new Set(['properties', 'methods', 'events', 'enumeration', 'arguments', 'endarguments']);

/** After these keywords a new statement starts (`else x = 1`, `try y = f(), catch ...`). */
const STATEMENT_BEFORE = new Set([
  'else', 'otherwise', 'try', 'do', 'unwind_protect', 'unwind_protect_cleanup', 'end', 'endfunction', 'endif',
  'endfor', 'endparfor', 'endwhile', 'endswitch', 'end_try_catch', 'end_unwind_protect', 'endspmd', 'return',
  'break', 'continue',
]);

/** Functions whose first argument may name a function in a string: feval('name', ...). */
const NAME_TAKERS = new Set(['feval', 'str2func', 'cellfun', 'arrayfun']);

const MULTI_OPS = ['==', '~=', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '^=', '.*', './', '.\\', '.^', ".'"];
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '^=']);
const BLOCK_COMMENT_OPEN = /^\s*[%#]\{\s*$/;
const BLOCK_COMMENT_CLOSE = /^\s*[%#]\}\s*$/;

export type TokenKind = 'ident' | 'field' | 'keyword' | 'number' | 'string' | 'command' | 'punct';

export interface Token {
  kind: TokenKind;
  /** Source text (strings with their quotes). */
  text: string;
  line: number;
  col: number;
  /** Bracket depth: before an opening bracket, after a closing one (so a pair has the same depth). */
  depth: number;
  /** Statement number (statements are split at newlines outside brackets and at `,` / `;` at depth 0). */
  stmt: number;
  /** First token of its statement. */
  stmtStart: boolean;
  /** An identifier right after `@`: a function handle. */
  handle?: boolean;
  /** Contents of a string. */
  value?: string;
  /** Scope index (set by analyze). */
  scope: number;
  /** The name in a `function` line (set by analyze). */
  fnDef?: FunctionInfo;
}

/** Tokenize identifiers, keywords, numbers, strings, operators and command-syntax words; comments are dropped. */
export function tokenize(lines: readonly string[]): Token[] {
  const toks: Token[] = [];
  let blockDepth = 0;
  let brackets: string[] = [];
  let stmt = 0;
  let startNext = true;
  let continued = false;
  const push = (kind: TokenKind, text: string, line: number, col: number, depth = brackets.length): Token => {
    const tok: Token = { kind, text, line, col, depth, stmt, stmtStart: false, scope: 0 };
    if (startNext) { tok.stmt = ++stmt; tok.stmtStart = true; startNext = false; }
    toks.push(tok);
    return tok;
  };

  for (let ln = 0; ln < lines.length; ln++) {
    const s = lines[ln];
    if (blockDepth > 0) {
      if (BLOCK_COMMENT_OPEN.test(s)) { blockDepth++; } else if (BLOCK_COMMENT_CLOSE.test(s)) { blockDepth--; }
      continue;
    }
    if (BLOCK_COMMENT_OPEN.test(s)) { blockDepth = 1; continue; }
    if (!continued && brackets.length === 0) { startNext = true; }
    continued = false;

    const n = s.length;
    let i = 0;
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
      if (c === '%' || c === '#') { break; }
      if (s.startsWith('...', i)) { continued = true; break; }
      const prev = i > 0 ? s[i - 1] : '';
      if (c === "'") {
        if (/[\w)\]}'.]/.test(prev)) { push('punct', "'", ln, i); i++; continue; }   // transpose
        let j = i + 1, val = '';
        while (j < n) {
          if (s[j] === "'") { if (s[j + 1] === "'") { val += "'"; j += 2; continue; } j++; break; }
          val += s[j++];
        }
        push('string', s.slice(i, j), ln, i).value = val;
        i = j;
        continue;
      }
      if (c === '"') {
        let j = i + 1, val = '';
        while (j < n) {
          if (s[j] === '\\') { val += s.slice(j, j + 2); j += 2; continue; }
          if (s[j] === '"') { if (s[j + 1] === '"') { val += '"'; j += 2; continue; } j++; break; }
          val += s[j++];
        }
        push('string', s.slice(i, Math.min(j, n)), ln, i).value = val;
        i = j;
        continue;
      }
      if (c === '(' || c === '[' || c === '{') { push('punct', c, ln, i); brackets.push(c); i++; continue; }
      if (c === ')' || c === ']' || c === '}') { brackets.pop(); push('punct', c, ln, i); i++; continue; }
      if (/[A-Za-z_]/.test(c)) {
        let j = i + 1;
        while (j < n && /\w/.test(s[j])) { j++; }
        const text = s.slice(i, j);
        const last = startNext ? undefined : toks[toks.length - 1];
        let kind: TokenKind = KEYWORDS.has(text) && !CONTEXTUAL.has(text) ? 'keyword' : 'ident';
        if (last?.kind === 'punct' && last.text === '.') { kind = 'field'; }
        const tok = push(kind, text, ln, i);
        if (kind === 'ident' && last?.kind === 'punct' && last.text === '@') { tok.handle = true; }
        i = j;
        if (kind === 'ident' && tok.stmtStart && isCommandSyntax(s, j)) { i = commandWords(s, j, ln, push); continue; }
        if (kind === 'keyword' && tok.depth === 0 && STATEMENT_BEFORE.has(text)) { startNext = true; }
        continue;
      }
      if (/\d/.test(c) || (c === '.' && /\d/.test(s[i + 1] ?? ''))) {
        const m = /^(0[xX][0-9a-fA-F]+|0[bB][01]+|\d*\.?\d+(?:[eEdD][+-]?\d+)?)[ij]?/.exec(s.slice(i));
        const len = m ? m[0].length : 1;
        push('number', s.slice(i, i + len), ln, i);
        i += len;
        continue;
      }
      const op = MULTI_OPS.find(o => s.startsWith(o, i)) ?? c;
      push('punct', op, ln, i);
      i += op.length;
      if ((op === ';' || op === ',') && brackets.length === 0) { startNext = true; }
    }
    // Parentheses don't continue over a line break without "..."; [] and {} do (matrix rows).
    if (!continued) { brackets = brackets.filter(b => b !== '('); }
  }
  return toks;
}

/**
 * Command syntax (`hold on`, `format long`, `warning off all`, `pkg load -forge x`): a statement's first identifier,
 * whitespace, then a word that does not start with an operator, `=` or `(`.
 */
function isCommandSyntax(s: string, j: number): boolean {
  if (s[j] !== ' ' && s[j] !== '\t') { return false; }
  let k = j;
  while (k < s.length && (s[k] === ' ' || s[k] === '\t')) { k++; }
  const c = s[k];
  if (c === undefined) { return false; }
  if (/\w/.test(c)) { return true; }
  return c === '-' && /[A-Za-z]/.test(s[k + 1] ?? '');
}

/** The words of a command-syntax statement, up to `;`, `,` or a comment; returns where the main scan continues. */
function commandWords(s: string, i: number, ln: number,
                      push: (kind: TokenKind, text: string, line: number, col: number) => Token): number {
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === ';' || c === ',' || c === '%' || c === '#') { return i; }
    let j = i;
    while (j < n && !/[ \t\r;,]/.test(s[j])) {
      if (s[j] === "'") { j++; while (j < n && s[j] !== "'") { j++; } }
      j++;
    }
    push('command', s.slice(i, Math.min(j, n)), ln, i);
    i = j;
  }
  return n;
}

// ---------- scopes ----------

export interface Scope {
  kind: 'script' | 'function' | 'anonymous';
  fn?: FunctionInfo;
  parent: number;
  /** Variables of the scope and their first assignment (or parameter). */
  vars: Map<string, Token>;
}

export interface Analysis {
  lines: readonly string[];
  tokens: Token[];
  /** scopes[0] is the script (code outside functions). */
  scopes: Scope[];
  parsed: ParseResult;
}

export type Role = 'variable' | 'function' | 'field' | 'command' | 'keyword' | 'number' | 'string' | 'punct';

/** Tokenize and resolve scopes. */
export function analyze(lines: readonly string[]): Analysis {
  const parsed = parse(lines);
  const tokens = tokenize(lines);
  const scopes: Scope[] = [{ kind: 'script', parent: -1, vars: new Map() }];

  // Function scopes by line; parse() lists blocks parents first, so inner functions overwrite their lines.
  const lineScope = new Array<number>(lines.length).fill(0);
  const blockScope = new Map<Block, number>();
  for (const f of parsed.functions) {
    let parent = 0;
    for (let b = f.block.parent; b >= 0; b = parsed.blocks[b].parent) {
      const sc = blockScope.get(parsed.blocks[b]);
      if (sc !== undefined) { parent = sc; break; }
    }
    const id = scopes.push({ kind: 'function', fn: f, parent, vars: new Map() }) - 1;
    blockScope.set(f.block, id);
    for (let l = f.block.start; l <= f.block.end && l < lines.length; l++) { lineScope[l] = id; }
  }
  for (const t of tokens) { t.scope = lineScope[t.line]; }

  const stmts: Token[][] = [];
  for (const t of tokens) { (stmts[t.stmt] ??= []).push(t); }
  const addVar = (t: Token | undefined) => {
    if (t?.kind !== 'ident' || t.handle) { return; }
    const vars = scopes[t.scope].vars;
    if (!vars.has(t.text)) { vars.set(t.text, t); }
  };

  // Function lines: the name, output and input parameters.
  const sigStmts = new Set<number>();
  for (const f of parsed.functions) {
    const kw = tokens.find(t => t.kind === 'keyword' && t.text === 'function' && t.line === f.block.start && t.col === f.block.startCol);
    if (!kw) { continue; }
    sigStmts.add(kw.stmt);
    const sig = stmts[kw.stmt].filter(t => t !== kw && (t.line > kw.line || t.col > kw.col));
    const eq = sig.findIndex(t => t.kind === 'punct' && t.text === '=' && t.depth === kw.depth);
    const rest = eq >= 0 ? sig.slice(eq + 1) : sig;
    const nameTok = rest[0]?.kind === 'ident' ? rest[0] : undefined;
    if (nameTok) { nameTok.fnDef = f; }
    if (eq >= 0) { sig.slice(0, eq).forEach(addVar); }
    if (nameTok) { rest.filter(t => t.depth > nameTok.depth).forEach(addVar); }
  }

  anonymousScopes(tokens, scopes);

  // Assignments, loops, global/persistent and catch identifiers.
  for (const st of stmts) {
    if (!st?.length || sigStmts.has(st[0].stmt)) { continue; }
    const first = st[0];
    if (first.kind === 'keyword') {
      if (first.text === 'for' || first.text === 'parfor') { addVar(st.find(t => t.kind === 'ident')); }
      else if (first.text === 'global' || first.text === 'persistent') {
        for (const t of st) { if (t.kind === 'punct' && t.text === '=') { break; } if (t.depth === first.depth) { addVar(t); } }
      } else if (first.text === 'catch' && st.length === 2 && st[1].line === first.line) { addVar(st[1]); }
      continue;
    }
    const eq = st.findIndex(t => t.kind === 'punct' && ASSIGN_OPS.has(t.text) && t.depth === first.depth);
    if (eq <= 0) { continue; }
    if (first.kind === 'punct' && (first.text === '[' || first.text === '{')) {
      for (let k = 1; k < eq; k++) { if (st[k].depth === first.depth + 1) { addVar(st[k]); } }
    } else { addVar(first); }
  }
  return { lines, tokens, scopes, parsed };
}

/** `@(x, y) body`: the parameters, and their uses in the body, get a scope of their own. */
function anonymousScopes(tokens: Token[], scopes: Scope[]): void {
  for (let i = 0; i < tokens.length; i++) {
    const at = tokens[i];
    const open = tokens[i + 1];
    if (at.kind !== 'punct' || at.text !== '@' || open?.text !== '(' || open.stmt !== at.stmt) { continue; }
    const id = scopes.push({ kind: 'anonymous', parent: at.scope, vars: new Map() }) - 1;
    const names = new Set<string>();
    let j = i + 2;
    for (; j < tokens.length && !(tokens[j].kind === 'punct' && tokens[j].text === ')' && tokens[j].depth === open.depth); j++) {
      const p = tokens[j];
      if (p.kind !== 'ident') { continue; }
      p.scope = id;
      names.add(p.text);
      if (!scopes[id].vars.has(p.text)) { scopes[id].vars.set(p.text, p); }
    }
    for (let k = j + 1; k < tokens.length; k++) {
      const t = tokens[k];
      if (t.stmt !== at.stmt || t.depth < at.depth) { break; }
      if (t.kind === 'punct' && (t.text === ',' || t.text === ';') && t.depth === at.depth) { break; }
      if (t.kind === 'ident' && !t.handle && names.has(t.text)) { t.scope = id; }
    }
  }
}

/** What an identifier token is: a variable of its scope or a function (call, handle or definition). */
export function roleOf(a: Analysis, t: Token): Role {
  if (t.kind === 'ident') {
    if (t.fnDef || t.handle) { return 'function'; }
    return a.scopes[t.scope].vars.has(t.text) ? 'variable' : 'function';
  }
  return t.kind === 'field' ? 'field' : t.kind;
}

export interface SymbolAt { token: Token; role: Role; }

/** The token at (line, col); a cursor right after an identifier counts as on it. */
export function symbolAt(a: Analysis, line: number, col: number): SymbolAt | undefined {
  const cands = a.tokens.filter(t => t.line === line && col >= t.col && col <= t.col + t.text.length);
  // At a boundary (`a+b` with the cursor after `a`), prefer the word.
  const rank = (t: Token) => (t.kind === 'punct' ? 2 : 0) + (col === t.col + t.text.length ? 1 : 0);
  const hit = cands.sort((x, y) => rank(x) - rank(y))[0];
  return hit && { token: hit, role: roleOf(a, hit) };
}

/** An occurrence of a name: an identifier, a function definition, or the inside of a string naming a function. */
export interface Occurrence { line: number; col: number; length: number; kind: 'ident' | 'definition' | 'string'; token: Token; }

const occ = (t: Token, kind: Occurrence['kind']): Occurrence =>
  kind === 'string' ? { line: t.line, col: t.col + 1, length: t.value!.length, kind, token: t }
                    : { line: t.line, col: t.col, length: t.text.length, kind, token: t };

/** Every use of variable `name` of scope `scope` (not fields, handles, strings, comments or other scopes). */
export function variableOccurrences(a: Analysis, scope: number, name: string): Occurrence[] {
  return a.tokens.filter(t => t.kind === 'ident' && t.text === name && t.scope === scope && !t.fnDef && !t.handle)
    .map(t => occ(t, a.scopes[scope].vars.get(name) === t ? 'definition' : 'ident'));
}

/**
 * Probable uses of function `name` in a file: identifiers where it is not a variable of the scope, `@name` handles,
 * `function` lines (when includeDeclaration) and strings that are exactly the name as feval/str2func's first argument.
 */
export function functionOccurrences(a: Analysis, name: string, includeDeclaration = true): Occurrence[] {
  const out: Occurrence[] = [];
  const toks = a.tokens;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.kind === 'ident' && t.text === name) {
      if (t.fnDef) { if (includeDeclaration) { out.push(occ(t, 'definition')); } }
      else if (t.handle || !a.scopes[t.scope].vars.has(name)) { out.push(occ(t, 'ident')); }
    } else if (t.kind === 'string' && t.value === name && toks[i - 1]?.text === '(' && toks[i - 2]?.kind === 'ident'
               && NAME_TAKERS.has(toks[i - 2].text) && toks[i - 1].line === t.line) {
      out.push(occ(t, 'string'));
    }
  }
  return out;
}

/** isvarname: a letter, then letters, digits and underscores (at most 63 characters); not a keyword. */
export function isValidName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(name) && !KEYWORDS.has(name);
}
