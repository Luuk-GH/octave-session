/**
 * Parse Octave's parse-error messages (pure: no vscode import, unit tested in scripts/diagnostics.test.ts).
 *
 * Octave 7 and later:  "syntax error near line 5, column 4 in file C:\dir\f.m"   (column: 1-based, end of the token;
 *                      0 when unknown)
 * Octave 6 and older:  "parse error near line 5 of file C:\dir\f.m\n\n  syntax error\n\n>>>   y = [1 2\n        ^"
 *                      (the caret sits under the offending token, after the 4-character ">>> " prefix)
 * Other messages Octave's parser raises use the same "near line N" form (e.g. "parse error near line 3 of file ...
 * \n\n  'end': nonconformant arguments"), so anything with "near line N" counts.
 */
export interface SyntaxError {
  /** 0-based line. */
  line: number;
  /** 0-based column of the offending token's last character, when known. */
  column?: number;
  /** Short message for the Problems panel ("syntax error", "parse error: ..."). */
  message: string;
}

export function parseSyntaxError(text: string): SyntaxError | undefined {
  const msg = text.replace(/\r/g, '');
  const m = /^(.*?)\bnear line (\d+)(?:,\s*column (\d+))?(?: (?:of|in) file .*)?$/m.exec(msg);
  if (!m) { return undefined; }
  const line = Math.max(0, Number(m[2]) - 1);
  let column = m[3] !== undefined && Number(m[3]) > 0 ? Number(m[3]) - 1 : undefined;
  if (column === undefined) {
    // Old format: ">>> code" followed by a line with the caret.
    const lines = msg.split('\n');
    const at = lines.findIndex(l => l.startsWith('>>> '));
    if (at >= 0 && at + 1 < lines.length) {
      const caret = lines[at + 1].indexOf('^');
      if (caret >= 4) { column = caret - 4; }
    }
  }
  const head = m[1].trim() || 'syntax error';
  // Detail lines between the location and the ">>>" code line (old format), e.g. "  syntax error".
  const rest = msg.slice(m.index + m[0].length).split('\n').map(l => l.trim());
  const detail = rest.filter(l => l && !l.startsWith('>>>') && !/^\^$/.test(l)).join(' ');
  const message = detail && detail !== head ? `${head}: ${detail}` : head;
  return { line, column, message };
}

/**
 * The range to underline (0-based, end exclusive): the word or token at the error column, or the line's code
 * when the column is unknown. A line past the end of the file (an unclosed block) maps to the last non-blank line.
 */
export function syntaxErrorRange(lines: readonly string[], e: SyntaxError): { line: number; start: number; end: number } {
  let line = Math.min(e.line, Math.max(0, lines.length - 1));
  if (e.line >= lines.length) {
    while (line > 0 && !lines[line].trim()) { line--; }
  }
  const s = lines[line] ?? '';
  const first = s.search(/\S/);
  const lineRange = { line, start: Math.max(0, first), end: first < 0 ? 0 : s.trimEnd().length };
  if (e.column === undefined || e.line >= lines.length || first < 0) { return lineRange; }
  let c = Math.min(e.column, s.trimEnd().length - 1);
  while (c > 0 && /\s/.test(s[c])) { c--; }   // Octave may point just past the token
  if (/\w/.test(s[c])) {
    let a = c, b = c + 1;
    while (a > 0 && /\w/.test(s[a - 1])) { a--; }
    while (b < s.length && /\w/.test(s[b])) { b++; }
    return { line, start: a, end: b };
  }
  return { line, start: c, end: c + 1 };
}
