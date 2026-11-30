// Pure logic of the Workspace view's edit and sort commands (no vscode import: unit-tested).

const KEYWORDS = new Set(['__FILE__', '__LINE__', 'break', 'case', 'catch', 'classdef', 'continue', 'do', 'else', 'elseif',
  'end', 'end_try_catch', 'end_unwind_protect', 'endclassdef', 'endenumeration', 'endevents', 'endfor', 'endfunction',
  'endif', 'endmethods', 'endparfor', 'endproperties', 'endswitch', 'endwhile', 'enumeration', 'events', 'for', 'function',
  'global', 'if', 'methods', 'otherwise', 'parfor', 'persistent', 'properties', 'return', 'switch', 'try', 'until',
  'unwind_protect', 'unwind_protect_cleanup', 'while']);

/** Why `name` cannot be a variable name (isvarname rules: identifier, not a keyword, at most 63 chars), or undefined. */
export function varNameError(name: string): string | undefined {
  if (!name) { return 'Enter a variable name.'; }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { return 'Not a valid name: use letters, digits and _, starting with a letter or _.'; }
  if (KEYWORDS.has(name)) { return `"${name}" is a keyword.`; }
  if (name.length > 63) { return 'The name is longer than 63 characters.'; }
  return undefined;
}

/** Why `name` cannot be the new name of `old` given the existing variables, or undefined. */
export function renameError(old: string, name: string, existing: readonly string[]): string | undefined {
  const bad = varNameError(name);
  if (bad) { return bad; }
  if (name !== old && existing.includes(name)) { return `"${name}" already exists.`; }
  return undefined;
}

const MAX_PREFILL = 200;

/**
 * The input-box text for editing a variable, built from the Workspace view's value string (mat2str for
 * numeric/logical, "text" for char rows, func2str for handles); empty when that is not a plain expression.
 */
export function valueToExpression(v: { value: string; size: string; cls: string }): string {
  const { value, size, cls } = v;
  if (!value || value.length > MAX_PREFILL || /[\r\n]/.test(value)) { return ''; }
  if (cls === 'char') {
    // The view shows "text" unescaped, so only prefill when that is also a valid literal.
    if (!/^"[^"\\]*"$/.test(value) || !/^(0x0|1x\d+)$/.test(size)) { return ''; }
    return value;
  }
  if (cls === 'function_handle') { return value.startsWith('@') ? value : ''; }
  if (!/^(double|single|logical|u?int(8|16|32|64))$/.test(cls)) { return ''; }
  if (/^\[\]\(/.test(value)) { return size === '0x0' && cls === 'double' ? '[]' : ''; }
  if (/^\d+(x\d+)+ /.test(value)) { return ''; }  // "3x3x3 double": too big to be shown as a value
  return value;
}

export type SortKey = 'none' | 'name' | 'class' | 'size';

export interface Sortable { name: string; size: string; cls: string; }

const dimsOf = (size: string): number[] => size.split('x').map(Number);
const cmpStr = (a: string, b: string): number => {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** Sort comparator: Class by class then name; Size by number of elements, then dims, then name. */
export function compareVars(key: Exclude<SortKey, 'none'>, a: Sortable, b: Sortable): number {
  if (key === 'class') { return cmpStr(a.cls, b.cls) || cmpStr(a.name, b.name); }
  if (key === 'size') {
    const da = dimsOf(a.size), db = dimsOf(b.size);
    const na = da.reduce((p, x) => p * x, 1), nb = db.reduce((p, x) => p * x, 1);
    if (na !== nb) { return na - nb; }
    for (let i = 0; i < Math.max(da.length, db.length); i++) {
      const d = (da[i] ?? 1) - (db[i] ?? 1);
      if (d) { return d; }
    }
  }
  return cmpStr(a.name, b.name);
}

/** A sorted copy; 'none' keeps Octave's order (the descending flag is ignored then). */
export function sortVars<T extends Sortable>(vars: readonly T[], key: SortKey, descending = false): T[] {
  const out = [...vars];
  if (key === 'none') { return out; }
  out.sort((a, b) => (descending ? -1 : 1) * compareVars(key, a, b));
  return out;
}
