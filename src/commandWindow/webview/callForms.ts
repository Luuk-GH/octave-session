// The call the cursor is in and which usage form and argument the signature box shows. Pure (no DOM); unit-tested.
import { signatureFromDeclaration } from '../../language/signatures';

export interface ActiveCall {
  /** Function name before the call's "(". */
  name: string;
  /** Offset of the name in the text (where the box is anchored; also identifies the call). */
  nameStart: number;
  /** 0-based argument at the cursor: top-level commas of the call before it. */
  param: number;
}

const NOT_CALLS = new Set(['if', 'elseif', 'while', 'for', 'parfor', 'switch', 'case', 'until', 'return', 'function', 'end']);

/**
 * The innermost function call around the cursor (`text` is everything before it). Commas inside strings, brackets
 * and nested calls do not count; the cursor may be inside a string or a [..] / {..} of an argument. Grouping
 * parentheses ("(1 + ") are looked through to the call outside them. Undefined in a comment or outside any call.
 */
export function activeCall(text: string): ActiveCall | undefined {
  const stack: { ch: string; pos: number; commas: number }[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const prev = i > 0 ? text[i - 1] : '';
    if (c === '%' || c === '#' || text.startsWith('...', i)) {
      const nl = text.indexOf('\n', i);
      if (nl < 0) { return undefined; }   // the cursor is in a comment
      i = nl + 1;
      continue;
    }
    if ((c === "'" && !/[\w)\]}'.]/.test(prev)) || c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '\n'; j++) {
        if (c === '"' && text[j] === '\\') { j++; continue; }
        if (text[j] === c) { if (text[j + 1] === c) { j++; continue; } break; }
      }
      if (j >= text.length) { break; }   // the cursor is in this string: it belongs to the current argument
      i = j + 1;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') { stack.push({ ch: c, pos: i, commas: 0 }); }
    else if (c === ')' || c === ']' || c === '}') { stack.pop(); }
    else if (c === ',' && stack.length) { stack[stack.length - 1].commas++; }
    i++;
  }
  for (let k = stack.length - 1; k >= 0; k--) {
    const o = stack[k];
    if (o.ch !== '(') { continue; }   // inside [..] or {..} of an argument: the call around it
    const m = /(?:^|[^\w.])([A-Za-z_]\w*)\s*$/.exec(text.slice(0, o.pos));
    if (m && !NOT_CALLS.has(m[1])) { return { name: m[1], nameStart: o.pos - m[0].length + m[0].indexOf(m[1]), param: o.commas }; }
    if (m) { return undefined; }   // if (, while (: not a call
  }
  return undefined;
}

export interface Form {
  label: string;
  /** [start, end) of each parameter in the label. */
  params: [number, number][];
  /** Index of a "..." parameter (any number of arguments), or -1. */
  rest: number;
}

/** A usage form ("y = linspace (start, end, n)") with its parameters located. */
export function parseForm(label: string): Form {
  const sig = signatureFromDeclaration(label);
  const rest = sig.params.findIndex(([a, b]) => /\.\.\.|…/.test(label.slice(a, b)));
  return { label, params: sig.params, rest };
}

/** The form to show first: the first one that takes at least as many arguments as typed (else the longest). */
export function pickForm(forms: readonly Form[], param: number): number {
  const fits = forms.findIndex(f => f.rest >= 0 || f.params.length > param);
  if (fits >= 0) { return fits; }
  let best = 0;
  forms.forEach((f, i) => { if (f.params.length > forms[best].params.length) { best = i; } });
  return best;
}

/** The parameter of `form` to show in bold for argument `param`, or -1 (more arguments than the form takes). */
export function activeParam(form: Form, param: number): number {
  if (param < form.params.length && (form.rest < 0 || param <= form.rest)) { return param; }
  return form.rest;
}
